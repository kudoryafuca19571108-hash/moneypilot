// CSV 取り込み: ファイル選択 → 形式判定（マネーフォワード ME / 汎用）→ 列の対応付け → プレビュー → 取り込み（元に戻す可）。
import { h, pickFile, clear } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, field, select, toast, segmented, table, kpi, toggle } from '../ui/components.js';
import { app, accountOptions, txs, catIndex, accountName, undoAction } from '../services.js';
import { decodeText, parseCSV } from '../core/csv.js';
import { detectFormat, mfRows, genericRows, guessMapping, planImport } from '../core/importer.js';
import { formatYen } from '../core/money.js';
import { formatDateJa } from '../core/dates.js';
import { TX_TYPE_LABEL } from '../core/schema.js';

const st = { file: null, bytes: null, encoding: 'auto', rows: null, format: null, map: null, sign: 'expensePositive', hasHeader: true, accountId: null, createAccounts: true };

function render() {
  const root = h('div', { class: 'page' }, pageHeader('CSV 取り込み', { back: '#/more' }));
  const body = h('div');
  root.append(card('1. ファイルを選ぶ', h('div', null,
    h('p', { class: 'small muted' }, '対応: マネーフォワード ME の入出金 CSV（自動判定）、クレジットカード・銀行の利用明細 CSV（列を指定）。文字コードは UTF-8 / Shift_JIS を自動判定します。ファイルは端末内で処理され、外部には送信されません。'),
    h('div', { class: 'form-actions' },
      h('button', { type: 'button', class: 'btn btn-primary', id: 'btn-pick-csv', onclick: async () => {
        const f = await pickFile('.csv,text/csv,.txt');
        if (!f) return;
        if (f.size > 20 * 1024 * 1024) return toast('ファイルが大きすぎます（20MB まで）', { type: 'error' });
        st.file = f.name;
        st.bytes = new Uint8Array(await f.arrayBuffer());
        load();
        draw();
      } }, icon('file', { size: 18 }), 'CSV ファイルを選択'),
      st.file && h('span', { class: 'small' }, st.file)))));
  root.append(body);

  function load() {
    try {
      st.rows = parseCSV(decodeText(st.bytes, st.encoding));
      st.format = detectFormat(st.rows);
      st.map = st.format === 'generic' ? guessMapping(st.rows[0] ?? []) : null;
    } catch (e) { toast(e.message, { type: 'error' }); st.rows = null; }
  }

  function draw() {
    clear(body);
    if (!st.rows) return;
    const enc = segmented([{ value: 'auto', label: '自動' }, { value: 'utf-8', label: 'UTF-8' }, { value: 'shift_jis', label: 'Shift_JIS' }], st.encoding, (v) => { st.encoding = v; load(); draw(); }, { name: '文字コード' });
    const fmt = segmented([{ value: 'moneyforward', label: 'マネーフォワード ME' }, { value: 'generic', label: '汎用（カード明細など）' }], st.format, (v) => { st.format = v; st.map ??= guessMapping(st.rows[0] ?? []); draw(); }, { name: '形式' });
    body.append(card('2. 形式と列の対応', h('div', null, field('文字コード', enc), field('形式', fmt), st.format === 'generic' ? mappingUI() : mfInfo(), previewRaw())));
    body.append(planUI());
  }

  function mfInfo() {
    return h('div', { class: 'small muted' },
      h('p', null, '列「計算対象・日付・内容・金額（円）・保有金融機関・大項目・中項目・メモ・振替・ID」を読み取ります。'),
      h('ul', { class: 'bullet' },
        h('li', null, '保有金融機関は同名の口座に対応付け、なければ口座を作成します（カード名を含む場合はクレジットカード口座）。'),
        h('li', null, '大項目・中項目は同名のカテゴリに対応付け、なければ作成します。'),
        h('li', null, '振替は、同じ日・同じ金額の入出金ペアを1件の振替にまとめます。相手が見つからない振替は「振替先未設定」口座との振替になります。'),
        h('li', null, '計算対象が 0 の行は「集計対象外」として取り込みます。支出カテゴリのプラス金額は返金（支出の減額）として扱います。'),
        h('li', null, 'ID 列で重複を判定するため、同じ CSV を複数回取り込んでも二重登録されません。')),
      field('金融機関が空欄の行の口座', select(accountOptions(), st.accountId ?? accountOptions()[0]?.options[0]?.value, { onchange: (e) => { st.accountId = e.target.value; refreshPlan(); } })),
      toggle('見つからない口座・カテゴリを自動で作成する', st.createAccounts, (v) => { st.createAccounts = v; refreshPlan(); }));
  }

  function mappingUI() {
    const header = st.rows[0] ?? [];
    const cols = [{ value: '-1', label: '（なし）' }, ...header.map((x, i) => ({ value: String(i), label: st.hasHeader ? `${i + 1}: ${x}` : `${i + 1}列目` }))];
    const sel = (key, label, hint) => field(label, select(cols, String(st.map[key] ?? -1), { onchange: (e) => { st.map[key] = Number(e.target.value); refreshPlan(); } }), { hint });
    return h('div', null,
      toggle('1行目は見出し', st.hasHeader, (v) => { st.hasHeader = v; draw(); }),
      h('div', { class: 'grid-3' }, sel('date', '日付'), sel('payee', '店舗名・内容'), sel('memo', 'メモ')),
      sel('item', '購入品名（任意）'),
      h('div', { class: 'grid-3' }, sel('amount', '金額（1列）', '出金・入金が別列なら「なし」'), sel('outflow', '出金額'), sel('inflow', '入金額')),
      sel('category', 'カテゴリ名（任意）', '大分類名と一致すれば対応付け'),
      field('金額の符号', segmented([{ value: 'expensePositive', label: 'プラス＝支出（カード明細）' }, { value: 'signed', label: 'マイナス＝支出' }], st.sign, (v) => { st.sign = v; refreshPlan(); }, { name: '符号' })),
      field('取り込み先の口座', select(accountOptions(), st.accountId ?? accountOptions()[0]?.options[0]?.value, { onchange: (e) => { st.accountId = e.target.value; refreshPlan(); } })));
  }

  function previewRaw() {
    const head = st.rows[0] ?? [];
    return h('details', null, h('summary', { class: 'small' }, `ファイルの先頭（全 ${st.rows.length} 行）`),
      table(head.map((x, i) => (st.hasHeader ? x : `${i + 1}`)), st.rows.slice(st.hasHeader ? 1 : 0, 6).map((r) => head.map((_, i) => r[i] ?? ''))));
  }

  let planBox = null;
  function planUI() {
    planBox = h('div');
    refreshPlan();
    return planBox;
  }

  function refreshPlan() {
    if (!planBox) return;
    clear(planBox);
    st.accountId ??= accountOptions()[0]?.options[0]?.value ?? null;
    let norm;
    if (st.format === 'moneyforward') norm = mfRows(st.rows);
    else {
      if (st.map.date < 0 || (st.map.amount < 0 && st.map.outflow < 0 && st.map.inflow < 0)) { planBox.append(card('3. プレビュー', h('p', { class: 'tone-warn' }, '日付と金額の列を指定してください'))); return; }
      norm = genericRows(st.rows, st.map, { hasHeader: st.hasHeader, sign: st.sign });
    }
    const plan = planImport(norm.rows, {
      accounts: app.store.list('accounts'), categories: app.store.list('categories'), txs: txs(), rules: app.store.list('rules'),
      defaultAccountId: st.accountId, createAccounts: st.createAccounts, createCategories: st.createAccounts,
    });
    const idx = catIndex();
    const newCat = new Map(plan.newCategories.map((c) => [c.id, c]));
    const newAcc = new Map(plan.newAccounts.map((a) => [a.id, a]));
    const cname = (id) => (newCat.get(id) ? `${newCat.get(id).name}（新規）` : idx.nameOf(id));
    const aname = (id) => (newAcc.get(id) ? `${newAcc.get(id).name}（新規）` : accountName(id));
    planBox.append(card('3. プレビュー', h('div', null,
      h('div', { class: 'kpi-row kpi-4' }, kpi('取り込む取引', `${plan.added.length}件`, { tone: 'pos' }), kpi('重複のためスキップ', `${plan.duplicates.length}件`), kpi('新しい口座', `${plan.newAccounts.length}件`, { sub: plan.newAccounts.map((a) => a.name).join('、').slice(0, 60) }), kpi('新しいカテゴリ', `${plan.newCategories.length}件`)),
      st.format === 'moneyforward' ? h('p', { class: 'small muted' }, `振替: ペア ${plan.transfersPaired}件 / 相手不明 ${plan.transfersUnpaired}件`) : null,
      norm.errors.length ? h('details', { class: 'notice notice-warn' }, h('summary', null, `読み取れなかった行 ${norm.errors.length}件`), h('pre', { class: 'small' }, norm.errors.slice(0, 50).join('\n'))) : null,
      plan.added.length ? table(['日付', '種別', '金額', 'カテゴリ', '口座', '内容'], plan.added.slice(0, 30).map((t) => [formatDateJa(t.date, { year: true }), TX_TYPE_LABEL[t.type], formatYen(t.type === 'expense' ? -t.amount : t.amount), t.type === 'transfer' ? `→ ${aname(t.toAccountId)}` : cname(t.categoryId), aname(t.accountId), t.payee]), { numeric: [2] }) : null,
      plan.added.length > 30 ? h('p', { class: 'small muted' }, `ほか ${plan.added.length - 30}件`) : null,
      h('div', { class: 'form-actions' }, h('button', { type: 'button', class: 'btn btn-primary', id: 'btn-do-import', disabled: !plan.added.length, onclick: async () => {
        try {
          await app.store.commit(plan.ops, { label: 'CSV 取り込み' });
        } catch (e) { toast(e.message, { type: 'error' }); return; }
        toast(`${plan.added.length}件を取り込みました`, { action: undoAction });
        Object.assign(st, { file: null, bytes: null, rows: null });
        app.navigate('#/tx');
      } }, icon('check', { size: 18 }), `${plan.added.length}件を取り込む`)))));
  }

  if (st.rows) draw();
  return root;
}

export default { title: 'CSV 取り込み', live: false, render };
