// 画面から呼ぶ操作（保存・削除・連携・バックアップ等）。データの整合性に関わる処理はここに集約する。

import { newId } from './core/ids.js';
import { today as todayFn, ymOf } from './core/dates.js';
import { ACCOUNT_TYPES, ACCOUNT_GROUP_LABEL, CAT_DIVIDEND, CAT_BONUS, TX_TYPE_LABEL } from './core/schema.js';
import { generateDue } from './core/recurring.js';
import { buildBackup, backupFileName, encryptBackup } from './core/backup.js';
import { toCSV } from './core/csv.js';
import { categoryIndex } from './core/ledger.js';
import { toast } from './ui/components.js';
import { download } from './ui/dom.js';

export const app = {
  store: null,
  /** テストで日付を固定できるよう、今日の取得はここに集約 */
  today: () => todayFn(),
  navigate: (hash) => { location.hash = hash; },
};

export const txs = () => app.store.list('transactions');

export function activeAccounts() {
  return app.store.list('accounts').filter((a) => !a.archived).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ja'));
}

export function accountOptions({ includeArchived = false, filter } = {}) {
  const list = app.store.list('accounts').filter((a) => (includeArchived || !a.archived) && (!filter || filter(a)))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ja'));
  const groups = {};
  for (const a of list) {
    const g = ACCOUNT_GROUP_LABEL[ACCOUNT_TYPES[a.type].group];
    (groups[g] ??= []).push({ value: a.id, label: a.name + (a.archived ? '（非表示）' : '') });
  }
  return Object.entries(groups).map(([group, options]) => ({ group, options }));
}

export function categoryOptions(kind, { includeArchived = false, majorsOnly = false } = {}) {
  const cats = app.store.list('categories').filter((c) => c.kind === kind && (includeArchived || !c.archived));
  const majors = cats.filter((c) => !c.parentId).sort((a, b) => a.order - b.order);
  return majors.map((m) => ({
    group: m.name,
    options: [{ value: m.id, label: `${m.name}（大分類）` }, ...(majorsOnly ? [] : cats.filter((c) => c.parentId === m.id).sort((a, b) => a.order - b.order).map((c) => ({ value: c.id, label: c.name })))],
  }));
}

export function catIndex() {
  return categoryIndex(app.store.list('categories'));
}

export function accountName(id) {
  return app.store.get('accounts', id)?.name ?? '（削除された口座）';
}

/** 取引の保存。新規・編集とも「元に戻す」可能。 */
export async function saveTransaction(tx, { silent = false } = {}) {
  const isNew = !app.store.get('transactions', tx.id);
  const rec = { tags: [], source: { kind: 'manual', ref: null }, ...tx };
  if (rec.type !== 'transfer') rec.toAccountId = null;
  else rec.categoryId = null;
  await app.store.commit([{ store: 'transactions', put: rec }], { label: isNew ? '取引の追加' : '取引の編集' });
  // 最後に使った口座を記憶（次回入力の初期値）
  const last = { ...(app.store.settings.lastAccount ?? {}), [rec.type]: rec.accountId };
  if (rec.type === 'transfer') last.transferTo = rec.toAccountId;
  if (JSON.stringify(last) !== JSON.stringify(app.store.settings.lastAccount)) await app.store.updateSettings({ lastAccount: last });
  if (!silent) toast(isNew ? `${TX_TYPE_LABEL[rec.type]}を登録しました` : '取引を更新しました', { action: undoAction });
  return rec;
}

export async function deleteTransactions(ids) {
  const ops = [];
  for (const id of ids) {
    const t = app.store.get('transactions', id);
    if (!t) continue;
    ops.push({ store: 'transactions', del: id });
    // 配当・賞与と連携した取引を消した場合は連携を解除
    if (t.linkId?.kind === 'dividend') {
      const d = app.store.get('dividends', t.linkId.id);
      if (d) ops.push({ store: 'dividends', put: { ...d, txId: null } });
    }
    if (t.linkId?.kind === 'bonus') {
      const b = app.store.get('bonuses', t.linkId.id);
      if (b) ops.push({ store: 'bonuses', put: { ...b, txId: null } });
    }
  }
  await app.store.commit(ops, { label: '取引の削除' });
  toast(`${ids.length}件の取引を削除しました`, { action: undoAction });
}

export async function undoAction() {
  const label = await app.store.undo();
  if (label) toast(`「${label}」を取り消しました`);
}

export async function runRecurring({ silent = false } = {}) {
  const { ops, count } = generateDue(app.store.list('recurring'), txs(), app.today());
  if (!ops.length) return 0;
  await app.store.commit(ops, { label: '定期取引の自動登録' });
  if (count && !silent) toast(`定期取引を${count}件登録しました`, { action: undoAction });
  return count;
}

// ---- 配当金 ⇔ 収入取引の連携（二重計上防止） --------------------------------
// 配当レコードが「正」。収入取引は配当レコードから生成・更新・削除される派生データで、
// 収支の集計は取引側、配当の集計は配当レコード側だけを見る（どちらか一方でしか数えない）。
export async function saveDividend(d, { linkToCashflow }) {
  const ops = [];
  const prev = app.store.get('dividends', d.id);
  let txId = prev?.txId ?? null;
  if (linkToCashflow) {
    const catId = app.store.get('categories', CAT_DIVIDEND) ? CAT_DIVIDEND : app.store.list('categories').find((c) => c.kind === 'income' && /配当/.test(c.name))?.id ?? null;
    const existing = txId ? app.store.get('transactions', txId) : null;
    txId = txId && existing ? txId : newId('tx');
    ops.push({ store: 'transactions', put: {
      ...(existing ?? {}), id: txId, date: d.date, type: 'income', amount: d.net, categoryId: existing?.categoryId ?? catId,
      accountId: d.accountId, toAccountId: null, payee: d.name, memo: `配当金（税引前 ${d.gross.toLocaleString()}円 / 税 ${d.tax.toLocaleString()}円）`,
      paymentMethod: '振込', excluded: false, tags: [], source: { kind: 'dividend', ref: null }, linkId: { kind: 'dividend', id: d.id },
    } });
  } else if (txId) {
    if (app.store.get('transactions', txId)) ops.push({ store: 'transactions', del: txId });
    txId = null;
  }
  ops.push({ store: 'dividends', put: { ...d, txId } });
  await app.store.commit(ops, { label: prev ? '配当金の編集' : '配当金の登録' });
  toast(prev ? '配当金を更新しました' : '配当金を登録しました', { action: undoAction });
}

export async function deleteDividend(id) {
  const d = app.store.get('dividends', id);
  const ops = [{ store: 'dividends', del: id }];
  if (d?.txId && app.store.get('transactions', d.txId)) ops.push({ store: 'transactions', del: d.txId });
  await app.store.commit(ops, { label: '配当金の削除' });
  toast('配当金を削除しました', { action: undoAction });
}

// ---- ボーナス ⇔ 収入取引の連携 ----------------------------------------------
export async function saveBonus(b, { linkToCashflow }) {
  const ops = [];
  const prev = app.store.get('bonuses', b.id);
  let txId = prev?.txId ?? null;
  const amount = b.actualNet;
  if (linkToCashflow && amount > 0 && b.accountId) {
    const existing = txId ? app.store.get('transactions', txId) : null;
    txId = existing ? txId : newId('tx');
    const catId = app.store.get('categories', CAT_BONUS) ? CAT_BONUS : null;
    ops.push({ store: 'transactions', put: {
      ...(existing ?? {}), id: txId, date: b.payDate, type: 'income', amount, categoryId: existing?.categoryId ?? catId,
      accountId: b.accountId, toAccountId: null, payee: b.title, memo: '賞与（手取り）', paymentMethod: '振込', excluded: false, tags: [],
      source: { kind: 'bonus', ref: null }, linkId: { kind: 'bonus', id: b.id },
    } });
  } else if (txId) {
    if (app.store.get('transactions', txId)) ops.push({ store: 'transactions', del: txId });
    txId = null;
  }
  ops.push({ store: 'bonuses', put: { ...b, txId } });
  await app.store.commit(ops, { label: prev ? 'ボーナスの編集' : 'ボーナスの登録' });
  toast(prev ? 'ボーナスを更新しました' : 'ボーナスを登録しました', { action: undoAction });
}

export async function deleteBonus(id) {
  const b = app.store.get('bonuses', id);
  const ops = [{ store: 'bonuses', del: id }];
  if (b?.txId && app.store.get('transactions', b.txId)) ops.push({ store: 'transactions', del: b.txId });
  await app.store.commit(ops, { label: 'ボーナスの削除' });
  toast('ボーナスを削除しました', { action: undoAction });
}

// ---- バックアップ・エクスポート ---------------------------------------------
export async function exportBackup({ password } = {}) {
  const obj = buildBackup(app.store.dump());
  let text;
  let name;
  if (password) {
    text = JSON.stringify(await encryptBackup(obj, password));
    name = backupFileName('moneypilot-backup', 'mpbackup');
  } else {
    text = JSON.stringify(obj);
    name = backupFileName();
  }
  download(name, text, 'application/json');
  await app.store.setMeta('lastBackupAt', obj.exportedAt);
  toast('バックアップを保存しました。安全な場所に保管してください。');
}

export function exportTransactionsCsv(list = txs()) {
  const idx = catIndex();
  const rows = [['日付', '種別', '金額', '大分類', '小分類', '口座（支払元・入金先）', '振替先口座', '支払方法', '店舗・取引先', 'メモ', '集計対象', 'ID']];
  for (const t of [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const c = idx.byId.get(t.categoryId);
    const major = idx.majorOf(t.categoryId);
    rows.push([t.date, TX_TYPE_LABEL[t.type], t.amount, major?.name ?? '', c && c.parentId ? c.name : '', accountName(t.accountId), t.toAccountId ? accountName(t.toAccountId) : '', t.paymentMethod ?? '', t.payee ?? '', t.memo ?? '', t.excluded ? '対象外' : '対象', t.id]);
  }
  download(backupFileName('moneypilot-transactions', 'csv'), `﻿${toCSV(rows)}`, 'text/csv');
}

export function backupStatus() {
  const last = app.store.getMeta('lastBackupAt');
  const days = last ? Math.floor((Date.now() - Date.parse(last)) / 86400000) : null;
  const hasData = app.store.data.transactions.size > 0;
  const remind = app.store.settings.backupRemindDays ?? 30;
  return { last, days, needed: hasData && (days == null || days >= remind) };
}

export function currentYm() {
  return ymOf(app.today());
}
