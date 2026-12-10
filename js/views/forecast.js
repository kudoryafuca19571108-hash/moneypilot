// 将来資産シミュレーション。条件は設定に保存され、楽観・標準・慎重の 3 シナリオを比較する。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, field, moneyInput, toggle, toast, kpi, segmented, table, iconButton } from '../ui/components.js';
import { lineChart } from '../ui/charts.js';
import { app, householdTxs } from '../services.js';
import { simulateAll } from '../core/forecast.js';
import { netWorthAt, byMonth, lastMonths } from '../core/ledger.js';
import { formatYen, formatYenShort } from '../core/money.js';
import { addMonths, periodOf } from '../core/dates.js';
import { defaultForecast } from '../core/schema.js';

const st = { scenario: 'standard' };

function currentAssets() {
  const nw = netWorthAt(app.store.list('accounts'), householdTxs(), app.store.list('valuations'), app.today());
  return { invest: Math.max(0, nw.groups.invest), cash: nw.groups.cash + nw.groups.other };
}

function render() {
  const p = { ...defaultForecast(), ...(app.store.settings.forecast ?? {}) };
  const cur = currentAssets();
  const params = { ...p, investAssets: p.investAssets ?? cur.invest, cashAssets: p.cashAssets ?? cur.cash };
  const startYear = Number(app.today().slice(0, 4));
  const res = simulateAll(params, startYear);
  const root = h('div', { class: 'page' }, pageHeader('将来資産シミュレーション', { back: '#/more' }));

  // ---- 条件フォーム
  const pct = (v) => h('input', { class: 'input', type: 'number', step: '0.001', value: Math.round(v * 100000) / 1000, inputmode: 'decimal' });
  const f = {
    years: h('input', { class: 'input', type: 'number', min: 1, max: 60, value: p.years }),
    invest: moneyInput(p.investAssets, { placeholder: `自動: ${cur.invest.toLocaleString()}` }),
    cash: moneyInput(p.cashAssets, { placeholder: `自動: ${cur.cash.toLocaleString()}` }),
    monthly: moneyInput(p.monthlyInvest),
    bonus: moneyInput(p.bonusInvest),
    tax: pct(p.dividendTaxRate),
    income: moneyInput(p.annualIncome || null, { placeholder: '0 = 考慮しない' }),
    incomeG: pct(p.incomeGrowth),
    expense: moneyInput(p.annualExpense || null, { placeholder: '0 = 考慮しない' }),
    expenseG: pct(p.expenseGrowth),
  };
  let reinvest = p.reinvest;
  const scen = {};
  for (const [k, sc] of Object.entries(p.scenarios)) scen[k] = { growth: pct(sc.growth), yield: pct(sc.dividendYield) };
  const big = (p.bigExpenses ?? []).map((b) => ({ ...b }));
  const bigBox = h('div', { class: 'big-list' });
  const drawBig = () => {
    bigBox.replaceChildren(...big.map((b, i) => {
      const y = h('input', { class: 'input', type: 'number', value: b.year, 'aria-label': '年', oninput: (e) => { b.year = Number(e.target.value); } });
      const a = moneyInput(b.amount, { 'aria-label': '金額' });
      a.addEventListener('change', () => { b.amount = a.getAmount() ?? 0; });
      const l = h('input', { class: 'input', value: b.label ?? '', placeholder: '内容', maxlength: 40, oninput: (e) => { b.label = e.target.value; } });
      return h('div', { class: 'big-row' }, y, a, l, iconButton('trash', '削除', () => { big.splice(i, 1); drawBig(); }));
    }), h('button', { type: 'button', class: 'btn btn-small', onclick: () => { big.push({ year: startYear + 5, amount: 1000000, label: '' }); drawBig(); } }, icon('plus', { size: 14 }), '大型支出を追加'));
  };
  drawBig();

  const num = (el, d) => { const v = Number(el.value); return Number.isFinite(v) ? v : d; };
  const apply = async () => {
    const next = {
      ...p,
      years: Math.max(1, Math.min(60, Math.round(num(f.years, 20)))),
      investAssets: f.invest.value.trim() === '' ? null : f.invest.getAmount(),
      cashAssets: f.cash.value.trim() === '' ? null : f.cash.getAmount(),
      monthlyInvest: Math.max(0, f.monthly.getAmount() ?? 0), bonusInvest: Math.max(0, f.bonus.getAmount() ?? 0),
      dividendTaxRate: num(f.tax, 20.315) / 100, reinvest,
      annualIncome: Math.max(0, f.income.getAmount() ?? 0), incomeGrowth: num(f.incomeG, 0) / 100,
      annualExpense: Math.max(0, f.expense.getAmount() ?? 0), expenseGrowth: num(f.expenseG, 0) / 100,
      bigExpenses: big.filter((b) => b.year && b.amount),
      scenarios: Object.fromEntries(Object.entries(p.scenarios).map(([k, sc]) => [k, { ...sc, growth: num(scen[k].growth, 0) / 100, dividendYield: num(scen[k].yield, 0) / 100 }])),
    };
    await app.store.updateSettings({ forecast: next });
    root.replaceWith(render());
    toast('再計算しました');
  };
  const fillFromActual = () => {
    const end = addMonths(periodOf(app.today()), -1);
    const months = lastMonths(end, 12);
    const bm = byMonth(householdTxs(), months);
    const inc = months.reduce((s, m) => s + bm.get(m).income, 0);
    const exp = months.reduce((s, m) => s + bm.get(m).expense, 0);
    f.income.value = inc.toLocaleString();
    f.expense.value = exp.toLocaleString();
    toast('直近12か月の実績を入力しました（「再計算」で反映）');
  };

  const sel = res[st.scenario];
  const last = sel.rows.at(-1);
  root.append(segmented(Object.entries(res).map(([k, r]) => ({ value: k, label: r.label })), st.scenario, (v) => { st.scenario = v; root.replaceWith(render()); }, { name: 'シナリオ' }));
  root.append(h('div', { class: 'kpi-row kpi-4' },
    kpi(`${last.year}年の総資産`, formatYen(last.total), { tone: 'pos' }),
    kpi('投資元本', formatYen(last.principal)),
    kpi('運用益', formatYen(last.gain, { sign: true }), { tone: last.gain >= 0 ? 'pos' : 'neg' }),
    kpi('最終年の配当（税引後）', formatYen(last.dividend), { sub: `累計 ${formatYen(sel.dividendTotal)}` })));
  if (sel.rows.some((r) => r.cash < 0)) root.append(h('div', { class: 'notice notice-warn' }, icon('alert', { size: 18 }), h('span', null, '現預金がマイナスになる年があります。積立額・大型支出・収支の条件を見直してください。')));
  const labels = sel.rows.map((r) => String(r.year));
  root.append(card(`資産推移（${sel.label}）`, h('div', null, lineChart({
    labels, height: 260,
    series: [
      { name: '総資産', cls: 's-assets', values: sel.rows.map((r) => r.total) },
      { name: '投資評価額', cls: 's-net', values: sel.rows.map((r) => r.invest) },
      { name: '投資元本', cls: 's-plan', values: sel.rows.map((r) => r.principal), dash: true },
    ],
    areaBetween: [1, 2],
  }), h('p', { class: 'small muted' }, '塗りつぶし部分（投資評価額と投資元本の差）が運用益です。'))));
  root.append(card('シナリオ比較（総資産）', lineChart({
    labels, height: 220,
    series: Object.entries(res).map(([k, r]) => ({ name: r.label, cls: { optimistic: 's-income', standard: 's-net', conservative: 's-warn' }[k], values: r.rows.map((x) => x.total) })),
  })));
  const every = sel.rows.length > 21 ? 5 : 1;
  root.append(card('年次推移', table(['年', '総資産', '投資評価額', '投資元本', '運用益', '現預金', '配当(税引後)'],
    sel.rows.filter((r, i) => i % every === 0 || i === sel.rows.length - 1).map((r) => [String(r.year), formatYenShort(r.total), formatYenShort(r.invest), formatYenShort(r.principal), formatYenShort(r.gain), h('span', { class: r.cash < 0 ? 'tone-neg' : '' }, formatYenShort(r.cash)), formatYenShort(r.dividend)]),
    { numeric: [1, 2, 3, 4, 5, 6] })));

  root.append(card('条件', h('div', null,
    h('div', { class: 'grid-3' }, field('期間（年）', f.years), field('現在の投資資産', f.invest, { hint: '空欄 = 資産画面から自動' }), field('現在の現預金等', f.cash, { hint: '空欄 = 現預金＋その他資産（負債・ローン返済は含めない）' })),
    h('div', { class: 'grid-3' }, field('毎月の積立額', f.monthly), field('ボーナスからの年間投資額', f.bonus, { hint: '6月・12月に半額ずつ' }), field('配当課税率（%）', f.tax)),
    toggle('配当金を再投資する', reinvest, (v) => { reinvest = v; }),
    h('div', { class: 'grid-2' }, field('年間収入（手取り）', f.income), field('収入の年間増加率（%）', f.incomeG)),
    h('div', { class: 'grid-2' }, field('年間支出', f.expense), field('支出の年間増加率（%）', f.expenseG)),
    h('button', { type: 'button', class: 'btn btn-small', onclick: fillFromActual }, '直近12か月の実績を入れる'),
    h('h3', { class: 'sub-title' }, 'シナリオ（想定株価成長率・配当利回り %/年）'),
    h('div', { class: 'scenario-grid' }, Object.entries(p.scenarios).map(([k, sc]) => h('div', { class: 'scenario-col' }, h('strong', null, sc.label), field('成長率', scen[k].growth), field('配当利回り', scen[k].yield)))),
    h('h3', { class: 'sub-title' }, '将来の大型支出（年・金額・内容）'), bigBox,
    h('div', { class: 'form-actions' },
      h('button', { type: 'button', class: 'btn btn-primary', onclick: apply }, '再計算して保存'),
      h('button', { type: 'button', class: 'btn btn-ghost', onclick: async () => { await app.store.updateSettings({ forecast: defaultForecast() }); root.replaceWith(render()); } }, '初期値に戻す')),
    h('p', { class: 'small muted' }, '前提: 月次で複利計算。積立は毎月、配当は毎月按分で受取・課税後。年間収入・支出を入力した場合のみ、収入−支出−投資額を現預金に加算します。住宅ローン等の負債と返済は含めません（返済額は年間支出に含めて入力してください）。インフレ・税制変更・取り崩しは考慮しません。結果は将来を保証するものではありません。'))));
  return root;
}

export default { title: 'シミュレーション', live: false, render };
