// 画面から呼ぶ操作（保存・削除・連携・バックアップ等）。データの整合性に関わる処理はここに集約する。

import { newId } from './core/ids.js';
import { today as todayFn, periodOf, diffDays } from './core/dates.js';
import { ACCOUNT_TYPES, ACCOUNT_GROUP_LABEL, CAT_DIVIDEND, CAT_BONUS, CAT_SALARY, TX_TYPE_LABEL } from './core/schema.js';
import { PAYSLIP_KINDS, sumDeductions } from './core/payslip.js';
import { generateDue } from './core/recurring.js';
import { buildBackup, backupFileName, encryptBackup } from './core/backup.js';
import { toCSV } from './core/csv.js';
import { categoryIndex } from './core/ledger.js';
import { bookView, bookOf } from './core/books.js';
import { pairPartner } from './core/split.js';
import { toast } from './ui/components.js';
import { download } from './ui/dom.js';

export const app = {
  store: null,
  /** テストで日付を固定できるよう、今日の取得はここに集約 */
  today: () => todayFn(),
  navigate: (hash) => { location.hash = hash; },
};

export const txs = () => app.store.list('transactions');

// ---- 帳簿（家計／おこづかい）。集計用の取引は帳簿ごとに分ける（js/core/books.js）
const catIf = (id) => (id && app.store.get('categories', id) ? id : null);
/** 家計から見た取引（おこづかいへ渡した額は支出、おこづかいの中の使い道は含めない）。集計専用 */
export const householdTxs = memoByRev(() => bookView(txs(), app.store.list('accounts'), 'household', {
  outCategoryId: catIf(app.store.settings.allowance?.categoryId), inCategoryId: catIf('cat_i_inother_2'),
}));
/** おこづかいから見た取引（受け取りは収入、使い道は支出、家計へ戻した額は支出）。集計専用 */
export const allowanceTxs = memoByRev(() => bookView(txs(), app.store.list('accounts'), 'allowance', { inCategoryId: catIf('cat_i_inother_1') }));
/** 家計の予算の着地予測に使う定期取引（おこづかいの口座の定期支出は除く） */
export const householdRecurring = () => {
  const of = new Map(app.store.list('accounts').map((a) => [a.id, a]));
  return app.store.list('recurring').filter((r) => bookOf(of.get(r.template?.accountId)) === 'household');
};
export const allowanceAccounts = () => app.store.list('accounts').filter((a) => bookOf(a) === 'allowance');

function memoByRev(fn) {
  let rev = -1;
  let store = null;
  let val;
  return () => {
    if (store !== app.store || rev !== app.store.rev) { val = fn(); rev = app.store.rev; store = app.store; }
    return val;
  };
}

export function activeAccounts() {
  return app.store.list('accounts').filter((a) => !a.archived).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ja'));
}

export function accountOptions({ includeArchived = false, filter } = {}) {
  const list = app.store.list('accounts').filter((a) => (includeArchived || !a.archived) && (!filter || filter(a)))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ja'));
  const groups = {};
  for (const a of list) {
    const g = bookOf(a) === 'allowance' ? 'おこづかい' : ACCOUNT_GROUP_LABEL[ACCOUNT_TYPES[a.type].group];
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
/**
 * 取引を保存。extra: 同じ操作（1 回の「元に戻す」）で保存・削除する取引（ポイント併用の 2 件目など）
 *   { puts: [取引], dels: [ID] }
 */
export async function saveTransaction(tx, { silent = false, extra = null } = {}) {
  const isNew = !app.store.get('transactions', tx.id);
  const norm = (x) => {
    const r = { tags: [], source: { kind: 'manual', ref: null }, ...x };
    if (r.type !== 'transfer') r.toAccountId = null;
    else r.categoryId = null;
    return r;
  };
  const rec = norm(tx);
  const ops = [{ store: 'transactions', put: rec }];
  for (const x of extra?.puts ?? []) ops.push({ store: 'transactions', put: norm(x) });
  for (const id of extra?.dels ?? []) if (app.store.get('transactions', id)) ops.push({ store: 'transactions', del: id });
  await app.store.commit(ops, { label: isNew ? '取引の追加' : '取引の編集' });
  // 最後に使った口座を記憶（次回入力の初期値）。おこづかいの口座は家計の入力の既定にしない
  const last = { ...(app.store.settings.lastAccount ?? {}) };
  if (bookOf(app.store.get('accounts', rec.accountId)) === 'household') last[rec.type] = rec.accountId;
  if (rec.type === 'transfer' && bookOf(app.store.get('accounts', rec.toAccountId)) === 'household') last.transferTo = rec.toAccountId;
  if (JSON.stringify(last) !== JSON.stringify(app.store.settings.lastAccount)) await app.store.updateSettings({ lastAccount: last });
  if (!silent) toast(isNew ? `${TX_TYPE_LABEL[rec.type]}を登録しました` : '取引を更新しました', { action: undoAction });
  return rec;
}

export async function deleteTransactions(ids0) {
  // ポイント併用の取引は 2 件まとめて削除する（js/core/split.js）
  const ids = [...new Set(ids0)];
  for (const id of [...ids]) {
    const p = pairPartner(app.store.get('transactions', id), txs());
    if (p && !ids.includes(p.id)) ids.push(p.id);
  }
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
    if (t.linkId?.kind === 'payslip') {
      const p = app.store.get('payslips', t.linkId.id);
      if (p) ops.push({ store: 'payslips', put: { ...p, txId: null, txAdopted: false } });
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

// ---- 給与明細 ⇔ 収入取引の連携 ----------------------------------------------
// 明細が正。家計簿（収支）へは差引支給額（振込額）で収入取引を1件だけ連携し、二重計上を防ぐ。
// すでに同じ給与の取引（CSV 取り込み・定期取引・手入力）がある場合は、それを紐付けて使う（txAdopted）。

const payslipCategory = (kind) => {
  const id = kind === 'bonus' ? CAT_BONUS : CAT_SALARY;
  return app.store.get('categories', id) ? id : null;
};

/** 紐付け候補: 連携していない収入取引で、支給日の前後 7 日・給与（賞与）カテゴリ、金額が近いものを優先 */
export function payslipTxCandidates(p) {
  const cat = payslipCategory(p.kind);
  const nameRe = p.kind === 'bonus' ? /賞与|ボーナス/ : /給与|給料/;
  return txs()
    .filter((t) => t.type === 'income' && !t.linkId && Math.abs(diffDays(t.date, p.payDate)) <= 7
      && ((cat && t.categoryId === cat) || nameRe.test(`${t.payee ?? ''}${t.memo ?? ''}`)))
    .sort((a, b) => Math.abs(a.amount - p.net) - Math.abs(b.amount - p.net) || Math.abs(diffDays(a.date, p.payDate)) - Math.abs(diffDays(b.date, p.payDate)));
}

/**
 * @param p 明細
 * @param {{ link: boolean, adoptTxId?: string, bonus?: object }} opts link: 収支に連携する / adoptTxId: 紐付ける既存の取引 /
 *   bonus: 反映するボーナス記録（賞与明細のみ）。実績（額面・手取り・支給日・入金口座）を明細の値にし、収入取引は明細側の 1 件に一本化する
 */
export async function savePayslip(p, { link, adoptTxId = null, bonus = null }) {
  const ops = [];
  const prev = app.store.get('payslips', p.id);
  let txId = prev?.txId ?? null;
  let txAdopted = prev?.txAdopted ?? false;
  // ボーナス記録が自分で収入取引を作っていた場合は、それを明細の取引として引き継ぐ（二重計上を防ぐ）
  const bonusTx = bonus?.txId && app.store.get('transactions', bonus.txId) ? bonus.txId : null;
  if (bonusTx && link && p.accountId && p.net !== 0 && !txId && !adoptTxId) { txId = bonusTx; txAdopted = false; }
  if (link && p.accountId && p.net !== 0) {
    if (adoptTxId && !txId) { txId = adoptTxId; txAdopted = true; }
    const existing = txId ? app.store.get('transactions', txId) : null;
    if (!existing) { txId = newId('tx'); txAdopted = false; }
    const label = PAYSLIP_KINDS[p.kind];
    ops.push({ store: 'transactions', put: {
      ...(existing ?? {}), id: txId, date: p.payDate, type: 'income', amount: p.net, categoryId: existing?.categoryId ?? payslipCategory(p.kind),
      accountId: p.accountId, toAccountId: null, payee: existing?.payee || label, memo: `${label}（総支給 ${p.gross.toLocaleString()}円 / 控除 ${sumDeductions(p.deductions).toLocaleString()}円）`,
      paymentMethod: existing?.paymentMethod ?? '振込', excluded: existing?.excluded ?? false, tags: existing?.tags ?? [],
      source: existing?.source ?? { kind: 'payslip', ref: null }, linkId: { kind: 'payslip', id: p.id },
    } });
  } else if (txId) {
    const t = app.store.get('transactions', txId);
    if (t) {
      // 既存の取引を紐付けていた場合は取引を残して紐付けだけ外す。明細から作った取引は削除する
      if (txAdopted) { const { linkId, ...rest } = t; void linkId; ops.push({ store: 'transactions', put: rest }); } else ops.push({ store: 'transactions', del: txId });
    }
    txId = null;
    txAdopted = false;
  }
  ops.push({ store: 'payslips', put: { ...p, txId, txAdopted } });
  if (bonus) {
    if (bonusTx && bonusTx !== txId) ops.push({ store: 'transactions', del: bonusTx });
    ops.push({ store: 'bonuses', put: { ...bonus, actualGross: p.gross, actualNet: p.net, payDate: p.payDate, accountId: p.accountId ?? bonus.accountId ?? null, payslipId: p.id, txId: null } });
  }
  await app.store.commit(ops, { label: bonus ? '賞与明細の登録（ボーナスに反映）' : prev ? '給与明細の編集' : '給与明細の登録' });
  toast(bonus ? `賞与明細を${prev ? '更新' : '登録'}し、「${bonus.title}」に反映しました` : prev ? '給与明細を更新しました' : '給与明細を登録しました', { action: undoAction });
}

export async function deletePayslip(id) {
  const p = app.store.get('payslips', id);
  const ops = [{ store: 'payslips', del: id }];
  const t = p?.txId ? app.store.get('transactions', p.txId) : null;
  if (t) {
    if (p.txAdopted) { const { linkId, ...rest } = t; void linkId; ops.push({ store: 'transactions', put: rest }); } else ops.push({ store: 'transactions', del: t.id });
  }
  // 反映先のボーナス記録は残し、明細とのひも付けだけ外す（実績の金額は残る）
  for (const b of app.store.list('bonuses')) if (b.payslipId === id) ops.push({ store: 'bonuses', put: { ...b, payslipId: null } });
  await app.store.commit(ops, { label: '給与明細の削除' });
  toast(p?.txAdopted ? '給与明細を削除しました（紐付けていた取引は残しています）' : '給与明細を削除しました', { action: undoAction });
}

/** 給与明細 PDF の項目名の分類を記憶する（次回から自動で分類） */
export async function rememberPayslipLabels(map) {
  const cur = app.store.settings.payslipLabels ?? {};
  await app.store.updateSettings({ payslipLabels: { ...cur, ...map } });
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
  const rows = [['日付', '種別', '金額', '大分類', '小分類', '口座（支払元・入金先）', '振替先口座', '支払方法', '店舗・取引先', 'メモ', '集計対象', 'ID', '購入品名']];
  for (const t of [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const c = idx.byId.get(t.categoryId);
    const major = idx.majorOf(t.categoryId);
    rows.push([t.date, TX_TYPE_LABEL[t.type], t.amount, major?.name ?? '', c && c.parentId ? c.name : '', accountName(t.accountId), t.toAccountId ? accountName(t.toAccountId) : '', t.paymentMethod ?? '', t.payee ?? '', t.memo ?? '', t.excluded ? '対象外' : '対象', t.id, t.item ?? '']);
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

/** 今日が属する集計月（設定の「月の開始日」に従う） */
export function currentYm() {
  return periodOf(app.today());
}
