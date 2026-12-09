// 給与明細。明細レコードが正。家計簿（収支）へは差引支給額で収入取引を1件だけ連携する（二重計上なし）。
// PDF は端末内で読み取り、PDF ファイル自体は保存しない。支給の内訳はメモ、控除は項目ごとに保存して集計する。
import { h, pickFile, clear, download } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, kpi, openSheet, field, select, moneyInput, toggle, toast, confirmDialog, promptDialog, empty, badge, table, segmented, iconButton } from '../ui/components.js';
import { app, accountOptions, accountName, savePayslip, deletePayslip, payslipTxCandidates, rememberPayslipLabels } from '../services.js';
import { formatYen, formatPct } from '../core/money.js';
import { formatDateJa, formatYmJa, isValidDate, isValidYm, clampDate } from '../core/dates.js';
import { newId } from '../core/ids.js';
import { ACCOUNT_TYPES } from '../core/schema.js';
import {
  PAYSLIP_KINDS, AMOUNT_CLASSES, DATE_CLASSES, GROUP_LABEL, deductionGroup, normalizeLabel, sumDeductions, computeNet,
  draftFromPrevious, yearlyPayslipReport, parsePayslipItems, buildFromPairs, hintFromFileName,
  normalizeTemplate, updateTemplate, templateFromRows, parseTemplateFile, templateFile, datesFromPairs,
} from '../core/payslip.js';
import { extractPdfItems, PdfCancelled } from '../ui/pdf.js';

const st = { year: null };
const GROUP_SHORT = { social: '社会保険', tax: '税金', other: 'その他' };
const slipTitle = (p) => `${formatYmJa(p.month)}分 ${PAYSLIP_KINDS[p.kind]}`;
const sortedSlips = () => app.store.list('payslips').sort((a, b) => (a.payDate < b.payDate ? 1 : a.payDate > b.payDate ? -1 : 0));

function render() {
  st.year ??= Number(app.today().slice(0, 4));
  const year = st.year;
  const rep = yearlyPayslipReport(app.store.list('payslips'), year);
  const root = h('div', { class: 'page page-payslips' }, pageHeader('給与明細', {
    back: '#/more',
    actions: [
      h('button', { type: 'button', class: 'btn btn-small btn-primary', id: 'btn-payslip-pdf', onclick: () => importPdf() }, icon('upload', { size: 16 }), 'PDF 読み取り'),
      h('button', { type: 'button', class: 'btn btn-small', id: 'btn-payslip-new', onclick: () => edit(draftFromPrevious(sortedSlips().find((p) => p.kind === 'salary'), app.today())) }, icon('plus', { size: 16 }), '手入力'),
    ],
  }));
  root.append(h('div', { class: 'month-switch' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '前の年', onclick: () => { st.year -= 1; root.replaceWith(render()); } }, icon('left')),
    h('span', { class: 'month-label' }, `${year}年（支給日ベース）`),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '次の年', onclick: () => { st.year += 1; root.replaceWith(render()); } }, icon('right'))));

  if (!rep.rows.length) {
    root.append(card(null, empty('この年の給与明細はまだありません。給与明細の PDF を読み取るか、手入力で登録してください。')));
    root.append(templateCard());
    root.append(note());
    return root;
  }
  root.append(h('div', { class: 'kpi-row kpi-4' },
    kpi('総支給額', formatYen(rep.gross), { sub: `${rep.rows.length}件` }),
    kpi('控除合計', formatYen(rep.deductionTotal), { tone: 'neg', sub: rep.gross ? `総支給の ${formatPct(rep.deductionTotal / rep.gross)}` : '' }),
    kpi('手取り（差引支給額）', formatYen(rep.net), { tone: 'pos' }),
    kpi('社会保険料 / 税金', formatYen(rep.groups.social), { sub: `税金 ${formatYen(rep.groups.tax)} ・ その他 ${formatYen(rep.groups.other)}` })));

  // 控除の項目別（年間）
  root.append(card('控除の内訳（年間）', table(['項目', '区分', '年間合計', '1回平均'],
    [...rep.items.map((it) => [it.name, GROUP_SHORT[it.group], formatYen(it.total), formatYen(Math.round(it.total / it.count))]),
      ...['social', 'tax', 'other'].filter((g) => rep.groups[g]).map((g) => ({ cls: 'row-sub', cells: [`${GROUP_LABEL[g]} 計`, '', formatYen(rep.groups[g]), ''] })),
      { cls: 'total-row', cells: ['控除合計', '', formatYen(rep.deductionTotal), ''] }],
    { numeric: [2, 3] })));

  // 控除の推移（項目 × 明細）
  const cols = rep.rows;
  const slips = new Map(app.store.list('payslips').map((p) => [p.id, p]));
  const matrix = rep.items.map((it) => {
    const key = normalizeLabel(it.name);
    return [it.name, ...cols.map((r) => { const d = slips.get(r.id).deductions.filter((x) => normalizeLabel(x.name) === key); return d.length ? formatYen(d.reduce((s, x) => s + x.amount, 0), { unit: false }) : '—'; }), formatYen(it.total, { unit: false })];
  });
  root.append(card('控除の推移（項目別）', table(['項目', ...cols.map((r) => `${Number(r.month.slice(5))}月${r.kind === 'bonus' ? '賞与' : ''}`), '合計'],
    [...matrix, { cls: 'total-row', cells: ['控除合計', ...cols.map((r) => formatYen(r.deductionTotal, { unit: false })), formatYen(rep.deductionTotal, { unit: false })] },
      { cls: 'row-sub', cells: ['総支給額', ...cols.map((r) => formatYen(r.gross, { unit: false })), formatYen(rep.gross, { unit: false })] },
      { cls: 'row-sub', cells: ['差引支給額', ...cols.map((r) => formatYen(r.net, { unit: false })), formatYen(rep.net, { unit: false })] }],
    { cls: 'table-matrix', numeric: cols.map((_, i) => i + 1).concat(cols.length + 1) })));

  // 明細一覧
  root.append(card('明細', h('ul', { class: 'manage-list' }, [...rep.rows].reverse().map((r) => {
    const p = slips.get(r.id);
    return h('li', null,
      h('button', { type: 'button', class: 'manage-main link-btn', onclick: () => edit(p) },
        h('strong', null, slipTitle(p), p.txId ? badge('収支に計上', 'info') : badge('収支には未計上', 'muted')),
        h('small', null, `支給日 ${formatDateJa(p.payDate, { year: true })} ・ 総支給 ${formatYen(p.gross)} ・ 控除 ${formatYen(r.deductionTotal)}${p.accountId ? ` ・ ${accountName(p.accountId)}` : ''}`)),
      h('span', { class: 'amount tone-pos' }, formatYen(p.net)));
  }))));
  root.append(templateCard());
  root.append(note());
  return root;
}

const note = () => h('p', { class: 'small muted' },
  'PDF はこの端末の中だけで読み取り、外部には送信しません。PDF ファイル自体は保存せず、読み取った金額だけを保存します。'
  + '「収支に計上」をオンにすると、差引支給額（振込額）で収入取引を1件だけ作成します（すでに同じ給与の取引があれば、それと紐付けます）。');

// ---- PDF の読み取り --------------------------------------------------------
/**
 * 明細 PDF の読み取り → 確認 → 登録。
 * ctx（ほかの画面から呼ぶとき）: { kind: 種別を固定, resolveBonus(rec): 反映するボーナス記録を返す（賞与のみ）, accountId: 入金口座の既定値 }
 */
export async function importPayslipPdf(ctx = {}) {
  return importPdf(ctx);
}

async function importPdf(ctx = {}) {
  const file = await pickFile('.pdf,application/pdf');
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) { toast('ファイルが大きすぎます（20MB まで）', { type: 'error' }); return; }
  toast('PDF を読み取っています…');
  let parsed;
  try {
    const { items } = await extractPdfItems(file, {
      askPassword: (retry) => promptDialog(retry ? 'パスワードが違います。もう一度入力してください。' : 'この PDF にはパスワードが設定されています。', { title: 'PDF のパスワード', type: 'password' }),
    });
    const settings = app.store.settings;
    parsed = parsePayslipItems(items, { learned: settings.payslipLabels ?? {}, templates: settings.payslipTemplates ?? [] });
  } catch (e) {
    if (e instanceof PdfCancelled) return;
    console.error(e);
    toast(`読み取れませんでした: ${e.message ?? e}`, { type: 'error' });
    return;
  }
  clear(document.getElementById('toast-root')); // 「読み取っています」の表示を消す
  if (!parsed.pairs.length) {
    toast('この PDF から金額を読み取れませんでした（紙をスキャンした画像の PDF の可能性があります）。手入力で登録してください。', { type: 'error' });
    return;
  }
  // ファイル名（例: 2026.11.pdf、202612_syoyo_….pdf）からの補完
  const hint = hintFromFileName(file.name);
  if (!parsed.template && hint.kind) parsed.kind = hint.kind;
  parsed.month ??= hint.month;
  // 呼び出し元が種別を決めている場合（ボーナス画面 → 賞与）。書式の種別と違えば注意を出す
  const kindWarn = ctx.kind && parsed.kind !== ctx.kind
    ? `この PDF は${PAYSLIP_KINDS[parsed.kind]}明細${parsed.template ? `の書式「${parsed.template.name}」` : ''}と判定されました。${PAYSLIP_KINDS[ctx.kind]}明細か確認してください。`
    : '';
  if (ctx.kind) parsed.kind = ctx.kind;
  // 支給日が PDF にない書式は、同じ種別の前回の支給日（日）から推定
  let payDateHint = '';
  if (!parsed.payDate && parsed.month) {
    const prev = sortedSlips().find((p) => p.kind === parsed.kind);
    if (prev) {
      const [y, m] = parsed.month.split('-').map(Number);
      parsed.payDate = clampDate(y, m, Number(prev.payDate.slice(8)));
      payDateHint = `PDF に支給日がないため、前回（${Number(prev.payDate.slice(8))}日）から推定しました`;
    } else payDateHint = 'PDF に支給日がありません。入力してください（次回からは前回の日付で推定します）';
  }
  review(parsed, { payDateHint, ctx, kindWarn });
}

/** 読み取り結果の確認。項目ごとに分類と項目名を直し、検算を見ながら確定する */
function review(parsed, { payDateHint = '', ctx = {}, kindWarn = '' } = {}) {
  const pairs = parsed.pairs.map((p) => ({ ...p }));
  const tplMode = !!parsed.template;
  const checksBox = h('ul', { class: 'check-list' });
  const sum = h('p', { class: 'strong' });
  const update = () => {
    const b = buildFromPairs(pairs);
    clear(checksBox);
    for (const c of b.checks) checksBox.append(h('li', { class: c.ok ? 'tone-pos' : 'tone-warn' }, icon(c.ok ? 'check' : 'alert', { size: 16 }), ' ', c.msg));
    sum.textContent = `総支給 ${formatYen(b.gross)} − 控除 ${formatYen(sumDeductions(b.deductions))}（${b.deductions.length}項目） = 差引 ${formatYen(b.net)}`;
  };
  const options = [
    { group: '金額', options: Object.entries(AMOUNT_CLASSES).map(([value, label]) => ({ value, label })) },
    { group: '年月・支給日', options: Object.entries(DATE_CLASSES).map(([value, label]) => ({ value, label })) },
  ];
  const rowEl = (p, warn = true) => h('tr', { class: warn && p.by === 'unknown' ? 'row-warn' : null, 'data-label': p.label || null },
    h('td', null, h('input', { class: 'input input-small', value: p.label, maxlength: 40, placeholder: '項目名', 'aria-label': '項目名', oninput: (e) => { p.label = e.target.value; p.by = 'user'; update(); } })),
    h('td', { class: 'num' }, formatYen(p.amount, { unit: false })),
    h('td', null, select(options, p.cls, { 'aria-label': `${p.label || formatYen(p.amount)} の分類`, class: 'input input-small', onchange: (e) => { p.cls = e.target.value; p.by = 'user'; syncDates(); update(); } })));
  const head = () => h('thead', null, h('tr', null, h('th', { scope: 'col' }, '項目'), h('th', { scope: 'col', class: 'num' }, '金額'), h('th', { scope: 'col' }, '分類')));
  // 初めての書式で項目名を読めない（総支給額も見つからない）場合は、全部の値を出して分類してもらう
  const setup = !tplMode && !pairs.some((p) => p.cls === 'gross' || p.cls === 'net');
  // それ以外は、対象外の値（勤怠・口座番号・累計など）を折りたたむ
  const hidden = (p) => !setup && p.cls === 'ignore' && (tplMode ? p.by !== 'user' : p.by === 'unknown' && !p.label);
  const main = pairs.filter((p) => !hidden(p));
  const rest = pairs.filter(hidden);
  let remember = true;
  const kind = { v: parsed.kind };
  const month = h('input', { class: 'input', type: 'month', value: parsed.month ?? '' });
  const payDate = h('input', { class: 'input', type: 'date', value: parsed.payDate ?? '' });
  // 年月・支給日の欄に分類した値があれば、上の入力欄に反映する
  function syncDates() {
    const d = datesFromPairs(pairs);
    if (d.month) month.value = d.month;
    if (d.payDate) payDate.value = d.payDate;
  }
  const body = h('div', null,
    tplMode && h('p', { class: 'small tone-pos' }, icon('check', { size: 16 }), ` 書式「${parsed.template.name}」で読み取りました`),
    kindWarn && h('p', { class: 'small tone-warn', id: 'payslip-kind-warn' }, icon('alert', { size: 16 }), ` ${kindWarn}`),
    h('div', { class: 'grid-3' },
      field('種別', kindControl(kind, ctx)),
      field('明細の年月', month), field('支給日', payDate, { hint: payDateHint || (parsed.payDate ? '' : '読み取れませんでした。入力してください') })),
    setup
      ? h('p', { class: 'small tone-warn' }, 'この PDF は項目名を文字として読み取れませんでした（項目名が画像として印刷されている書式）。PDF を別のアプリで開いて見比べながら、必要な金額に分類と項目名を付けてください。「書式に記憶」をオンにすると、次回から同じ書式は自動で読み取ります。')
      : h('p', { class: 'small muted' }, '読み取った金額です。分類や項目名が違うものは直してください（「対象外」は保存しません）。'),
    h('div', { class: 'table-wrap' }, h('table', { class: 'table table-review' }, head(), h('tbody', null, main.map((p) => rowEl(p))))),
    rest.length ? h('details', { class: 'small' }, h('summary', null, `対象外の値（勤怠・口座・累計など ${rest.length}件）`),
      h('div', { class: 'table-wrap' }, h('table', { class: 'table table-review' }, head(), h('tbody', null, rest.map((p) => rowEl(p, false)))))) : null,
    sum, checksBox,
    toggle(tplMode || setup ? '分類・項目名を書式に記憶して、次回から自動で読み取る' : 'この分類を記憶して、次回から自動で分類する', remember, (v) => { remember = v; }),
    h('details', { class: 'small' }, h('summary', null, '読み取った文字をすべて表示'), h('pre', { class: 'pre small muted pdf-text' }, parsed.text)));
  update();
  openSheet('給与明細の読み取り結果', body, {
    wide: true,
    actions: [
      { label: 'キャンセル' },
      { label: '次へ（内容を確認）', primary: true, onClick: async () => {
        if (!isValidYm(month.value) || !isValidDate(payDate.value)) { toast('明細の年月と支給日を入力してください', { type: 'error' }); return false; }
        if (pairs.some((p) => (p.cls === 'deduction' || p.cls === 'payment') && !normalizeLabel(p.label))) { toast('控除・支給に分類した値には項目名を入力してください', { type: 'error' }); return false; }
        if (remember) {
          if (tplMode) {
            if (pairs.some((p) => p.by === 'user')) await saveTemplates(templates().map((t) => (t.id === parsed.template.id ? updateTemplate(t, pairs) : t)));
          } else if (setup) {
            // 項目名を文字で読めない PDF: 値の位置を書式として記憶する（次回から自動）
            const t = templateFromRows(pairs, { id: newId('tpl'), name: `${PAYSLIP_KINDS[kind.v]}明細の書式`, kind: kind.v });
            if (t && t.cells.some((c) => c.cls === 'gross') && t.cells.some((c) => c.cls === 'net')) await saveTemplates([...templates(), t]);
          } else {
            await rememberPayslipLabels(Object.fromEntries(pairs.filter((p) => normalizeLabel(p.label)).map((p) => [normalizeLabel(p.label), p.cls])));
          }
        }
        const b = buildFromPairs(pairs);
        let draft = { kind: kind.v, month: month.value, payDate: payDate.value, gross: b.gross, payMemo: b.payMemo, deductions: b.deductions, net: b.net, memo: '' };
        const same = app.store.list('payslips').find((p) => p.kind === draft.kind && p.month === draft.month);
        if (same) {
          if (!(await confirmDialog(`${slipTitle(same)}の明細はすでに登録されています。読み取った内容で更新しますか？`, { confirmText: '更新する' }))) return false;
          draft = { ...same, ...draft };
        }
        setTimeout(() => edit(draft, ctx), 0);
        return true;
      } },
    ],
  });
}

// ---- 書式テンプレート（項目名が画像の PDF 用） ------------------------------
const templates = () => (app.store.settings.payslipTemplates ?? []).map(normalizeTemplate).filter(Boolean);
const saveTemplates = (list) => app.store.updateSettings({ payslipTemplates: list });

function templateCard() {
  const list = templates();
  return card('明細の書式', h('div', null,
    h('p', { class: 'small muted' }, '項目名が画像として印刷されている明細 PDF は、「書式」（どの位置の金額がどの項目か）を使って読み取ります。書式は確認画面で分類を直すと自動で作成・更新されます。別の端末やアプリ版へは書き出したファイルで移せます。'),
    list.length ? h('ul', { class: 'manage-list' }, list.map((t) => h('li', null,
      h('span', { class: 'manage-main' }, h('strong', null, t.name), h('small', null, `${t.kind ? PAYSLIP_KINDS[t.kind] : '種別なし'} ・ 欄 ${t.cells.length}件`)),
      iconButton('trash', `書式「${t.name}」を削除`, async () => {
        if (await confirmDialog(`書式「${t.name}」を削除しますか？登録済みの明細は変わりません。`, { danger: true, confirmText: '削除' })) { await saveTemplates(templates().filter((x) => x.id !== t.id)); toast('書式を削除しました'); }
      })))) : h('p', { class: 'small muted' }, '書式はまだありません。'),
    h('div', { class: 'form-actions' },
      h('button', { type: 'button', class: 'btn btn-small', id: 'btn-template-import', onclick: importTemplates }, icon('upload', { size: 16 }), '書式を読み込む'),
      list.length ? h('button', { type: 'button', class: 'btn btn-small', onclick: () => download('moneypilot-payslip-templates.json', JSON.stringify(templateFile(list), null, 1)) }, icon('download', { size: 16 }), '書式を書き出す') : null)), { id: 'payslip-templates' });
}

async function importTemplates() {
  const file = await pickFile('.json,application/json');
  if (!file) return;
  let list;
  try {
    if (file.size > 1024 * 1024) throw new Error('ファイルが大きすぎます');
    list = parseTemplateFile(JSON.parse(await file.text()));
  } catch (e) { toast(`読み込めませんでした: ${e.message}`, { type: 'error' }); return; }
  const cur = templates();
  const ids = new Set(list.map((t) => t.id));
  const replaced = cur.filter((t) => ids.has(t.id)).length;
  const msg = `${list.length}件の書式（${list.map((t) => t.name).join('、')}）を読み込みます。${replaced ? `同じ書式 ${replaced}件は置き換えます。` : ''}`;
  if (!(await confirmDialog(msg, { title: '書式の読み込み', confirmText: '読み込む' }))) return;
  await saveTemplates([...cur.filter((t) => !ids.has(t.id)), ...list]);
  toast('書式を読み込みました');
}

// ---- 明細の編集 ------------------------------------------------------------
function defaultAccount() {
  const last = sortedSlips().find((p) => p.accountId && app.store.get('accounts', p.accountId));
  if (last) return last.accountId;
  const acc = app.store.list('accounts').filter((a) => !a.archived);
  return acc.find((a) => a.type === 'bank')?.id ?? acc.find((a) => ACCOUNT_TYPES[a.type]?.group === 'cash')?.id ?? null;
}

/** 種別の選択。呼び出し元が種別を固定しているときは表示だけ */
function kindControl(kind, ctx) {
  if (ctx.kind) return h('p', { class: 'strong' }, PAYSLIP_KINDS[ctx.kind]);
  return segmented(Object.entries(PAYSLIP_KINDS).map(([value, label]) => ({ value, label })), kind.v, (v) => { kind.v = v; }, { name: '明細の種別' });
}

function edit(p0, ctx = {}) {
  const isNew = !p0.id || !app.store.get('payslips', p0.id);
  const p = { id: p0.id ?? newId('pay'), txId: null, ...structuredClone(p0) };
  p.accountId ??= ctx.accountId ?? defaultAccount();
  const kind = { v: p.kind ?? 'salary' };
  const month = h('input', { class: 'input', type: 'month', value: p.month ?? '' });
  const payDate = h('input', { class: 'input', type: 'date', value: p.payDate ?? '' });
  const acc = select([{ value: '', label: '（選択）' }, ...accountOptions()], p.accountId ?? '');
  const gross = moneyInput(p.gross ?? null, { id: 'payslip-gross' });
  const payMemo = h('textarea', { class: 'input', rows: 4, maxlength: 4000, placeholder: '例: 基本給 320,000 / 時間外手当 45,678 / 通勤手当 12,340' }, p.payMemo ?? '');
  const memo = h('input', { class: 'input', value: p.memo ?? '', maxlength: 2000 });
  const known = [...new Set(app.store.list('payslips').flatMap((x) => x.deductions.map((d) => d.name)))];
  const listId = 'payslip-deduction-names';
  const datalist = h('datalist', { id: listId }, [...new Set([...known, '健康保険', '介護保険', '厚生年金', '雇用保険', '所得税', '住民税'])].map((n) => h('option', { value: n })));
  const rowsBox = h('div', { class: 'deduction-rows' });
  const rows = [];
  const totalEl = h('strong', { id: 'payslip-deduction-total' });
  const net = moneyInput(p.net ?? null, { id: 'payslip-net' });
  const gapEl = h('p', { class: 'small tone-warn' });
  let netManual = !isNew && p.net !== computeNet(p.gross, p.deductions);
  const current = () => rows.map((r) => ({ name: normalizeLabel(r.name.value), amount: r.amount.getAmount() ?? 0 })).filter((d) => d.name || d.amount);
  const recalc = () => {
    const ds = current();
    const t = sumDeductions(ds);
    totalEl.textContent = formatYen(t);
    const calc = (gross.getAmount() ?? 0) - t;
    if (!netManual) net.value = calc.toLocaleString('ja-JP');
    const n = net.getAmount() ?? calc;
    gapEl.textContent = n !== calc ? `差引支給額が「総支給額 − 控除合計」（${formatYen(calc)}）と ${formatYen(n - calc, { sign: true })} 違います。明細どおりなら、このままで構いません。` : '';
  };
  const addRow = (d = { name: '', amount: null }) => {
    const r = {
      name: h('input', { class: 'input', value: d.name, maxlength: 40, list: listId, placeholder: '項目名', 'aria-label': '控除項目名' }),
      amount: moneyInput(d.amount, { 'aria-label': '控除額', class: 'input input-money deduction-amount' }),
    };
    const group = h('span', { class: 'small muted deduction-group' }, d.name ? GROUP_LABEL[deductionGroup(d.name)] : '');
    r.name.addEventListener('change', () => { group.textContent = r.name.value ? GROUP_LABEL[deductionGroup(r.name.value)] : ''; recalc(); });
    r.amount.addEventListener('change', recalc);
    r.amount.addEventListener('input', recalc);
    const el = h('div', { class: 'deduction-row' }, r.name, r.amount, group,
      iconButton('trash', 'この項目を削除', () => { rows.splice(rows.indexOf(r), 1); el.remove(); recalc(); }));
    rows.push(r);
    rowsBox.append(el);
  };
  for (const d of p.deductions ?? []) addRow(d);
  if (!rows.length) addRow();
  gross.addEventListener('change', recalc);
  gross.addEventListener('input', recalc);
  net.addEventListener('input', () => { netManual = true; recalc(); });
  let link = isNew ? true : !!p.txId;
  recalc();

  openSheet(isNew ? `${ctx.kind ? PAYSLIP_KINDS[ctx.kind] : '給与'}明細を登録` : `${slipTitle(p)}の明細`, h('div', { class: 'payslip-form' },
    ctx.resolveBonus && h('p', { class: 'small tone-pos', id: 'payslip-bonus-note' }, icon('check', { size: 16 }), ' 保存すると、ボーナスの実績（額面・手取り・支給日・入金口座）にも反映します。収入取引は明細の 1 件だけです。'),
    h('div', { class: 'grid-3' },
      field('種別', kindControl(kind, ctx)),
      field('明細の年月', month), field('支給日', payDate)),
    h('div', { class: 'grid-2' }, field('総支給額', gross), field('入金口座', acc)),
    field('支給の内訳（メモ）', payMemo),
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, '控除'), datalist, rowsBox,
      h('div', { class: 'form-actions' },
        h('button', { type: 'button', class: 'btn btn-small', onclick: () => { addRow(); rows.at(-1).name.focus(); } }, icon('plus', { size: 16 }), '控除項目を追加'),
        h('span', null, '控除合計 ', totalEl))),
    h('div', { class: 'grid-2' }, field('差引支給額（振込額）', net, { hint: '総支給額 − 控除合計 で自動計算。明細と違う場合は直接入力' }), field('メモ', memo)),
    gapEl,
    toggle('家計簿の収入に計上する（差引支給額で収入取引を1件作成）', link, (v) => { link = v; })), {
    wide: true,
    actions: [
      !isNew && { label: '削除', danger: true, onClick: async () => {
        const msg = p.txAdopted ? 'この明細を削除しますか？紐付けていた収入取引は残ります。' : 'この明細を削除しますか？連携した収入取引も削除されます。';
        if (await confirmDialog(msg, { danger: true, confirmText: '削除' })) await deletePayslip(p.id); else return false;
      } },
      { label: 'キャンセル' },
      { label: '保存', primary: true, onClick: async () => {
        const deductions = current();
        if (!isValidYm(month.value) || !isValidDate(payDate.value)) { toast('明細の年月と支給日を入力してください', { type: 'error' }); return false; }
        if (deductions.some((d) => !d.name)) { toast('控除項目の名前を入力してください', { type: 'error' }); return false; }
        const g = gross.getAmount() ?? 0;
        const n = net.getAmount() ?? computeNet(g, deductions);
        if (g < 0) { toast('総支給額を確認してください', { type: 'error' }); return false; }
        if (link && !acc.value) { toast('収支に計上するには入金口座を選んでください', { type: 'error' }); return false; }
        const rec = { ...p, kind: kind.v, month: month.value, payDate: payDate.value, gross: g, payMemo: payMemo.value.trim(), deductions, net: n, accountId: acc.value || null, memo: memo.value.trim() };
        let adoptTxId = null;
        if (link && !p.txId) {
          const cand = payslipTxCandidates(rec)[0];
          if (cand && await confirmDialog(`支給日の近くに同じ${PAYSLIP_KINDS[rec.kind]}と思われる取引があります。この取引を明細と紐付けますか？`, {
            title: '既存の取引と紐付け', confirmText: '紐付ける',
            detail: `${formatDateJa(cand.date, { year: true })} ${cand.payee || '（取引先なし）'} ${formatYen(cand.amount)}（${accountName(cand.accountId)}）\n紐付けると日付・金額・口座を明細に合わせます。「キャンセル」を選ぶと新しい取引を作成します。`,
          })) adoptTxId = cand.id;
        }
        try {
          await savePayslip(rec, { link, adoptTxId, bonus: ctx.resolveBonus?.(rec) ?? null });
        } catch (e) { toast(e.message, { type: 'error' }); return false; }
        st.year = Number(rec.payDate.slice(0, 4));
        return true;
      } },
    ].filter(Boolean),
  });
}

export default { title: '給与明細', render };
