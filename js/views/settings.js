// 設定: 表示、ダッシュボード項目、入力、バックアップ・復元・エクスポート、データ削除、アプリ情報・セキュリティ方針。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, field, select, toggle, toast, confirmDialog, promptDialog, segmented, iconButton, openSheet } from '../ui/components.js';
import { app, accountOptions, exportBackup, exportTransactionsCsv, backupStatus } from '../services.js';
import { pickFile } from '../ui/dom.js';
import { parseJsonFile, isEncrypted, decryptBackup, validateBackup, buildBackup, backupFileName } from '../core/backup.js';
import { DASHBOARD_WIDGETS, STORES } from '../core/schema.js';
import { APP_VERSION, APP_BUILD_DATE } from '../version.js';
import { isAndroidApp } from '../platform.js';
import { download } from '../ui/dom.js';
import { normalizeStartDay, setPeriodStartDay, periodRangeJa } from '../core/dates.js';

const LABEL = Object.fromEntries(DASHBOARD_WIDGETS);
const STORE_LABEL = { accounts: '口座', categories: 'カテゴリ', transactions: '取引', recurring: '定期取引', templates: 'テンプレート', budgets: '予算', valuations: '評価額', holdings: '保有銘柄', dividends: '配当金', bonuses: 'ボーナス', rules: '分類ルール', attachments: '添付', payslips: '給与明細', insurances: '保険' };

function render(params) {
  const s = app.store.settings;
  const root = h('div', { class: 'page' }, pageHeader('設定', { back: '#/more' }));

  // 表示
  root.append(card('表示', h('div', null,
    field('テーマ', segmented([{ value: 'system', label: '端末に合わせる' }, { value: 'light', label: 'ライト' }, { value: 'dark', label: 'ダーク' }], s.theme, async (v) => { await app.store.updateSettings({ theme: v }); app.applyTheme(); }, { name: 'テーマ' })))));

  // ダッシュボード
  const widgets = [...s.dashboardWidgets];
  const wl = h('ul', { class: 'manage-list' });
  const drawW = () => wl.replaceChildren(...widgets.map((w, i) => h('li', null,
    toggle(LABEL[w.id] ?? w.id, w.on, async (v) => { widgets[i] = { ...w, on: v }; await app.store.updateSettings({ dashboardWidgets: widgets }); }),
    h('span', { class: 'spacer' }),
    iconButton('arrowUp', '上へ', async () => { if (!i) return; [widgets[i - 1], widgets[i]] = [widgets[i], widgets[i - 1]]; await app.store.updateSettings({ dashboardWidgets: widgets }); }),
    iconButton('arrowDown', '下へ', async () => { if (i === widgets.length - 1) return; [widgets[i + 1], widgets[i]] = [widgets[i], widgets[i + 1]]; await app.store.updateSettings({ dashboardWidgets: widgets }); }))));
  drawW();
  root.append(card('ホームに表示する項目', wl));

  // 入力
  const defAcc = select([{ value: '', label: '（前回使った口座）' }, ...accountOptions()], s.defaultAccountId ?? '', { onchange: async () => { await app.store.updateSettings({ defaultAccountId: defAcc.value || null }); toast('保存しました'); } });
  const remind = select([7, 14, 30, 60, 90].map((d) => ({ value: String(d), label: `${d}日` })), String(s.backupRemindDays ?? 30), { onchange: async () => { await app.store.updateSettings({ backupRemindDays: Number(remind.value) }); } });
  root.append(card('入力・通知', h('div', null, field('入力時の既定の口座', defAcc, { hint: '未設定の場合は種別ごとに前回使った口座' }), field('バックアップを促すまでの日数', remind))));

  // 集計期間（月の開始日）
  const startDay = normalizeStartDay(s.monthStartDay);
  const periodHint = h('p', { class: 'small muted', id: 'period-example' });
  const showExample = (d) => periodHint.replaceChildren(d === 1
    ? '1日〜月末を1か月として集計します。'
    : `例: ${periodRangeJa('2026-12', d)} を「12月」として集計します。開始日が土日祝でも前後にずらしません。`);
  const startSel = select(Array.from({ length: 28 }, (_, i) => ({ value: String(i + 1), label: i ? `毎月${i + 1}日から` : '毎月1日から（暦どおり）' })), String(startDay), { id: 'month-start-day', onchange: async () => {
    const d = normalizeStartDay(startSel.value);
    setPeriodStartDay(d);
    showExample(d);
    await app.store.updateSettings({ monthStartDay: d });
    toast('集計期間を変更しました');
  } });
  showExample(startDay);
  root.append(card('集計期間', h('div', null,
    field('月の開始日', startSel),
    periodHint,
    h('p', { class: 'small muted' }, '収支・予算・レポート・取引一覧・資産推移の「月」に使います。給与明細の対象月・カードの締め日・配当の年間集計は暦どおりです。'))));

  // バックアップ
  const bs = backupStatus();
  root.append(card('バックアップと復元', h('div', null,
    h('p', { class: ['small', bs.needed ? 'tone-warn' : 'muted'] }, bs.last ? `最終バックアップ: ${new Date(bs.last).toLocaleString('ja-JP')}（${bs.days}日前）` : 'まだバックアップしていません'),
    h('p', { class: 'small muted' }, isAndroidApp
      ? 'データはこのアプリの中（端末内）にのみ保存されています。アプリのアンインストール・「ストレージを消去」・端末の故障・機種変更で失われるため、定期的にバックアップファイルを保存してください。ブラウザ版とはデータが別なので、移すときはバックアップファイルで復元します。'
      : 'データはこの端末のブラウザ内（IndexedDB）にのみ保存されています。ブラウザのデータ削除・端末の故障・機種変更で失われるため、定期的にバックアップファイルを保存してください。別の端末へ移すときも、バックアップファイルを受け渡して復元します。'),
    h('div', { class: 'form-actions' },
      h('button', { type: 'button', class: 'btn btn-primary', id: 'btn-backup', onclick: () => exportBackup() }, icon('download', { size: 18 }), 'バックアップ（JSON）'),
      h('button', { type: 'button', class: 'btn', onclick: encryptedBackup }, icon('lock', { size: 18 }), '暗号化バックアップ'),
      h('button', { type: 'button', class: 'btn', id: 'btn-restore', onclick: restore }, icon('upload', { size: 18 }), '復元')),
    h('p', { class: 'small muted' }, '暗号化バックアップは AES-256-GCM（パスワードから PBKDF2-SHA256 60万回で鍵を生成）で暗号化します。パスワードを忘れると復元できません。通常の JSON バックアップは暗号化されていないため、クラウドやメールで受け渡す場合は暗号化バックアップを使ってください。')), { id: 'backup' }));

  root.append(card('エクスポート・インポート', h('div', { class: 'form-actions' },
    h('button', { type: 'button', class: 'btn', onclick: () => exportTransactionsCsv() }, icon('download', { size: 18 }), '取引を CSV で出力'),
    h('a', { class: 'btn', href: '#/import' }, icon('upload', { size: 18 }), 'CSV 取り込み'))));

  // ストレージ
  const storageInfo = h('p', { class: 'small muted' }, '確認中…');
  (async () => {
    try {
      const persisted = await navigator.storage?.persisted?.();
      const est = await navigator.storage?.estimate?.();
      storageInfo.textContent = `${persisted ? '永続ストレージ: 許可済み（自動削除されにくい状態）' : '永続ストレージ: 未許可（ブラウザが容量不足時に削除する可能性があります。ホーム画面に追加すると許可されやすくなります）'}${est ? ` ・ 使用量 約 ${(est.usage / 1024 / 1024).toFixed(1)} MB` : ''}`;
    } catch { storageInfo.textContent = 'ストレージ情報を取得できませんでした'; }
  })();
  const counts = STORES.filter((k) => k !== 'attachments').map((k) => `${STORE_LABEL[k]} ${app.store.data[k].size}`).join(' / ');
  // この端末に保存しているもの（MoneyPilot 自身の保存場所だけを表示・削除する）
  const total = STORES.reduce((n, k) => n + app.store.data[k].size, 0);
  const cacheItem = h('li', { id: 'stored-cache' }, isAndroidApp ? 'アプリ本体: APK に同梱（キャッシュは使いません）' : 'アプリ本体のキャッシュ（オフライン起動用）: 確認中…');
  const cacheBtn = h('button', { type: 'button', class: 'btn', id: 'btn-clear-cache', hidden: true, onclick: () => clearAppCache(cacheItem, cacheBtn) }, icon('trash', { size: 18 }), 'アプリのキャッシュを削除');
  if (!isAndroidApp) refreshCacheInfo(cacheItem, cacheBtn);
  const stored = h('ul', { class: 'bullet small', id: 'stored-data-list' },
    h('li', null, `家計データ・設定・保険の書類: このブラウザの IndexedDB「moneypilot」（${total.toLocaleString('ja-JP')} 件）`),
    cacheItem,
    h('li', null, '使っていない保存場所: localStorage・sessionStorage・Cookie'),
    h('li', null, '一時データ: 読み込んだ PDF・CSV・JSON は画面の中（メモリ）だけで処理し、保存しません。書き出すファイルの一時 URL は 10 秒後に破棄します。'));
  root.append(card('データ', h('div', null, storageInfo, h('p', { class: 'small muted' }, counts),
    h('h3', { class: 'sub-title' }, 'この端末に保存しているもの'), stored,
    h('div', { class: 'form-actions' }, cacheBtn,
      h('button', { type: 'button', class: 'btn', onclick: async () => { const ok = await navigator.storage?.persist?.(); toast(ok ? '永続ストレージが許可されました' : 'ブラウザに許可されませんでした'); app.navigate('#/settings'); } }, '永続ストレージを要求'),
      h('button', { type: 'button', class: 'btn btn-danger', onclick: wipe }, icon('trash', { size: 18 }), 'すべてのデータを削除')))));

  root.append(card('アプリ情報・セキュリティ', h('div', { class: 'small' },
    h('p', null, h('strong', null, `MoneyPilot v${APP_VERSION}`), ` （${APP_BUILD_DATE}${isAndroidApp ? '・Android 版' : ''}）`),
    h('ul', { class: 'bullet' },
      h('li', null, '入力したデータは外部に送信されません。アクセス解析・広告・トラッキングは使用していません。'),
      h('li', null, '外部 CDN・Web フォント・外部 API を使用せず、すべてのファイルをこのサイトから読み込みます（Content Security Policy で外部通信を禁止）。'),
      h('li', null, 'CSP に加えて、JavaScript の層（SecurityGuard）でも外部への通信・別ウィンドウ・外部へのフォーム送信を止めています。'),
      h('li', null, 'データは端末のブラウザ内に保存されます。端末を共有する場合は OS のロック・ブラウザのプロファイル分けで保護してください。'),
      h('li', null, '簡易的な PIN ロック機能は、データそのものを保護しないため搭載していません。')))));

  if (params.section === 'backup') setTimeout(() => document.getElementById('backup')?.scrollIntoView({ block: 'start' }), 50);
  return root;
}

async function encryptedBackup() {
  const p1 = await promptDialog('パスワード（8文字以上）', { title: '暗号化バックアップ', type: 'password' });
  if (p1 == null) return;
  if (p1.length < 8) return toast('パスワードは 8 文字以上にしてください', { type: 'error' });
  const p2 = await promptDialog('確認のためもう一度入力', { title: '暗号化バックアップ', type: 'password' });
  if (p2 == null) return;
  if (p1 !== p2) return toast('パスワードが一致しません', { type: 'error' });
  try { await exportBackup({ password: p1 }); } catch (e) { toast(e.message, { type: 'error' }); }
}

async function restore() {
  const file = await pickFile('.json,.mpbackup,application/json');
  if (!file) return;
  try {
    let obj = parseJsonFile(await file.text());
    if (isEncrypted(obj)) {
      const pw = await promptDialog('バックアップのパスワード', { title: '暗号化バックアップの復元', type: 'password' });
      if (pw == null) return;
      obj = await decryptBackup(obj, pw);
    }
    const { data, summary, exportedAt, appVersion } = validateBackup(obj);
    const detail = Object.entries(summary).filter(([k, v]) => v && k !== 'attachments').map(([k, v]) => `${STORE_LABEL[k]}: ${v}件`).join('\n');
    const ok = await confirmDialog('現在のデータをすべて置き換えて復元しますか？', {
      title: '復元の確認', confirmText: '置き換えて復元', danger: true,
      detail: `バックアップ日時: ${exportedAt ? new Date(exportedAt).toLocaleString('ja-JP') : '不明'}（v${appVersion ?? '?'}）\n${detail}\n\n復元の前に、現在のデータのバックアップを自動でダウンロードします。`,
    });
    if (!ok) return;
    // 念のため現在のデータを退避
    download(backupFileName('moneypilot-before-restore'), JSON.stringify(buildBackup(app.store.dump())));
    await app.store.replaceAll(data);
    toast('復元しました');
    app.navigate('#/home');
  } catch (e) {
    console.error(e);
    openSheet('復元できませんでした', h('p', { class: 'pre small' }, e.message), { actions: [{ label: '閉じる', primary: true }] });
  }
}

/** MoneyPilot のキャッシュ（Cache Storage の moneypilot-*）の状態。他のサイト・アプリの保存領域には触れない */
async function refreshCacheInfo(item, btn) {
  try {
    if (!('caches' in window)) { item.textContent = 'アプリ本体のキャッシュ: なし'; return; }
    const keys = (await caches.keys()).filter((k) => k.startsWith('moneypilot-'));
    let n = 0;
    for (const k of keys) n += (await (await caches.open(k)).keys()).length;
    item.textContent = keys.length ? `アプリ本体のキャッシュ（オフライン起動用）: Cache Storage「${keys.join('、')}」${n} ファイル（家計データは含みません）` : 'アプリ本体のキャッシュ: なし';
    btn.hidden = !keys.length;
  } catch { item.textContent = 'アプリ本体のキャッシュ: 確認できませんでした'; }
}

async function clearAppCache(item, btn) {
  const ok = await confirmDialog('オフライン起動用に保存しているアプリ本体のファイルを削除します。家計データは消えません。', { title: 'アプリのキャッシュを削除', confirmText: '削除', detail: '次にインターネットにつながった状態で開いたときに、もう一度保存されます。オフラインのまま再読み込みすると起動できなくなるため、オンラインのときに行ってください。' });
  if (!ok) return;
  for (const k of await caches.keys()) if (k.startsWith('moneypilot-')) await caches.delete(k);
  toast('アプリのキャッシュを削除しました');
  await refreshCacheInfo(item, btn);
}

async function wipe() {
  const ok = await confirmDialog('この端末の MoneyPilot のデータをすべて削除します。元に戻せません。', { title: 'すべてのデータを削除', danger: true, confirmText: '次へ', detail: '必要であれば先にバックアップを保存してください。' });
  if (!ok) return;
  const word = await promptDialog('確認のため「削除」と入力してください', { title: '最終確認' });
  if (word !== '削除') return toast('削除を中止しました');
  await app.store.clearAll();
  toast('すべてのデータを削除しました');
  app.navigate('#/home');
}

export default { title: '設定', render };
