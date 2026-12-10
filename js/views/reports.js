// 家計分析: 年 / 直近12か月の月次推移、カテゴリ、固定費・変動費、貯蓄率、資産増加、前年比、支払方法、定期支出。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, kpi, segmented, table, empty, select, field } from '../ui/components.js';
import { barChart, lineChart, hbars } from '../ui/charts.js';
import { app, householdTxs, catIndex, currentYm } from '../services.js';
import { byMonth, byCategory, fixedVariable, byPaymentMethod, summarize, netWorthSeries, lastMonths, changeRate } from '../core/ledger.js';
import { monthlyEquivalent } from '../core/recurring.js';
import { formatYen, formatPct, formatYenShort } from '../core/money.js';
import { ymRange, makeYm, ymParts, formatYmJa, addMonths, periodOf } from '../core/dates.js';

const st = { range: 'year', year: null, catId: '', show: { income: true, expense: true, balance: true } };

function render() {
  const store = app.store;
  const today = app.today();
  st.year ??= Number(currentYm().slice(0, 4));
  const months = st.range === 'year' ? ymRange(makeYm(st.year, 1), makeYm(st.year, 12)) : lastMonths(currentYm(), 12);
  const prevMonths = months.map((m) => addMonths(m, -12));
  const all = householdTxs(); // 家計の帳簿だけ（おこづかいは別枠）
  const cats = store.list('categories');
  const inRange = all.filter((t) => months.includes(periodOf(t.date)));
  const inPrev = all.filter((t) => prevMonths.includes(periodOf(t.date)));
  const sum = summarize(inRange);
  const psum = summarize(inPrev);
  const bm = byMonth(all, months);
  const pbm = byMonth(all, prevMonths);
  const accounts = store.list('accounts');
  const vals = store.list('valuations');
  const nws = netWorthSeries(accounts, all, vals, [addMonths(months[0], -1), ...months], today);
  const labels = months.map((m) => `${ymParts(m).m}月`);
  const titles = months.map(formatYmJa);
  const root = h('div', { class: 'page' }, pageHeader('家計分析', { back: '#/more' }));

  root.append(h('div', { class: 'section-tools' },
    segmented([{ value: 'year', label: '年' }, { value: 'last12', label: '直近12か月' }], st.range, (v) => { st.range = v; root.replaceWith(render()); }, { name: '期間' }),
    st.range === 'year' && h('div', { class: 'month-switch inline' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '前の年', onclick: () => { st.year -= 1; root.replaceWith(render()); } }, icon('left')),
      h('span', { class: 'month-label' }, `${st.year}年`),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '次の年', onclick: () => { st.year += 1; root.replaceWith(render()); } }, icon('right')))));

  const nwChange = nws.at(-1).net - nws[0].net;
  const rate = (c, p, inv) => { const r = changeRate(c, p); return r == null ? '前年比 —' : h('span', { class: (inv ? r <= 0 : r >= 0) ? 'tone-pos' : 'tone-neg' }, `前年比 ${r >= 0 ? '+' : ''}${formatPct(r)}`); };
  root.append(h('div', { class: 'kpi-row kpi-5' },
    kpi('収入', formatYen(sum.income), { tone: 'pos', sub: rate(sum.income, psum.income) }),
    kpi('支出', formatYen(sum.expense), { tone: 'neg', sub: rate(sum.expense, psum.expense, true) }),
    kpi('収支', formatYen(sum.balance, { sign: true }), { tone: sum.balance >= 0 ? 'pos' : 'neg', sub: rate(sum.balance, psum.balance) }),
    kpi('貯蓄率', formatPct(sum.savingsRate), { sub: `前年 ${formatPct(psum.savingsRate)}` }),
    kpi('純資産の増加', formatYen(nwChange, { sign: true }), { tone: nwChange >= 0 ? 'pos' : 'neg', sub: '評価損益を含む' })));

  if (!inRange.length) root.append(empty('この期間の取引はありません'));

  // 月別収支（表示項目を切替可能）
  const showToggles = h('div', { class: 'chip-row' }, [['income', '収入'], ['expense', '支出'], ['balance', '収支']].map(([k, l]) => h('button', { type: 'button', class: ['chip', st.show[k] && 'active'], 'aria-pressed': String(st.show[k]), onclick: () => { st.show[k] = !st.show[k]; root.replaceWith(render()); } }, l)));
  const series = [];
  if (st.show.income) series.push({ name: '収入', cls: 's-income', values: months.map((m) => bm.get(m).income) });
  if (st.show.expense) series.push({ name: '支出', cls: 's-expense', values: months.map((m) => bm.get(m).expense) });
  root.append(card('月別収入・支出', h('div', null, showToggles, barChart({ labels, titles, series, line: st.show.balance ? { name: '収支', cls: 's-balance', values: months.map((m) => bm.get(m).balance) } : null }))));

  const fv = months.map((m) => fixedVariable(all.filter((t) => periodOf(t.date) === m), cats));
  root.append(h('div', { class: 'grid-2' },
    card('固定費・変動費の推移', barChart({ labels, titles, stacked: true, series: [{ name: '固定費', cls: 's-fixed', values: fv.map((x) => x.fixed) }, { name: '変動費', cls: 's-variable', values: fv.map((x) => x.variable) }] })),
    card('貯蓄率の推移', lineChart({ labels, titles, fmt: (v) => `${Math.round(v)}%`, tipFmt: (v) => `${v.toFixed(1)}%`, series: [
      { name: '貯蓄率', cls: 's-net', values: months.map((m) => (bm.get(m).savingsRate == null ? null : bm.get(m).savingsRate * 100)) },
      { name: '前年', cls: 's-prev', values: prevMonths.map((m) => (pbm.get(m).savingsRate == null ? null : pbm.get(m).savingsRate * 100)), dash: true },
    ] }))));

  root.append(card('資産増加額（月別・純資産）', barChart({ labels, titles, series: [{ name: '純資産の増減', cls: 's-net-bar', values: months.map((m, i) => nws[i + 1].net - nws[i].net) }] })));

  // カテゴリ
  const cat = byCategory(inRange, cats);
  const pcat = new Map(byCategory(inPrev, cats).map((x) => [x.categoryId, x.amount]));
  root.append(h('div', { class: 'grid-2' },
    card('支出上位カテゴリ', cat.length ? hbars(cat.slice(0, 8).map((x) => ({ name: x.name, value: x.amount, sub: sum.expense ? formatPct(x.amount / sum.expense, 0) : '' }))) : empty('支出がありません')),
    card('支払方法別の利用額', (() => { const pm = byPaymentMethod(inRange, accounts); return pm.length ? hbars(pm.map((x) => ({ name: x.name, value: x.amount, sub: sum.expense ? formatPct(x.amount / sum.expense, 0) : '' })), { cls: 's-variable' }) : empty('支出がありません'); })())));
  root.append(card('カテゴリ別支出（前年比較）', cat.length ? table(['カテゴリ', '金額', '構成比', '月平均', '前年', '前年比'], cat.map((x) => {
    const p = pcat.get(x.categoryId) ?? 0;
    const r = changeRate(x.amount, p);
    return [h('a', { href: `#/tx?category=${x.categoryId ?? ''}` }, x.name), formatYen(x.amount), formatPct(sum.expense ? x.amount / sum.expense : 0, 1), formatYen(Math.round(x.amount / months.length)), formatYen(p), r == null ? '—' : h('span', { class: r > 0 ? 'tone-neg' : 'tone-pos' }, `${r >= 0 ? '+' : ''}${formatPct(r)}`)];
  }), { numeric: [1, 2, 3, 4, 5] }) : empty('支出がありません')));

  // カテゴリ推移
  const majors = cats.filter((c) => c.kind === 'expense' && !c.parentId).sort((a, b) => a.order - b.order);
  const catSel = select([{ value: '', label: 'カテゴリを選択' }, ...majors.map((c) => ({ value: c.id, label: c.name }))], st.catId, { onchange: () => { st.catId = catSel.value; root.replaceWith(render()); } });
  const idx = catIndex();
  const catSeries = st.catId ? months.map((m) => all.filter((t) => periodOf(t.date) === m && t.type === 'expense' && !t.excluded && idx.majorOf(t.categoryId)?.id === st.catId).reduce((s, t) => s + t.amount, 0)) : null;
  root.append(card('カテゴリ別の推移', h('div', null, field('カテゴリ', catSel), catSeries ? barChart({ labels, titles, series: [{ name: idx.byId.get(st.catId)?.name ?? '', cls: 's-expense', values: catSeries }] }) : null)));

  // 年間収支一覧
  root.append(card('月次一覧', table(['月', '収入', '支出', '収支', '貯蓄率', '固定費', '変動費', '純資産'], [
    ...months.map((m, i) => { const s = bm.get(m); return [formatYmJa(m), formatYen(s.income), formatYen(s.expense), h('span', { class: s.balance < 0 ? 'tone-neg' : '' }, formatYen(s.balance)), formatPct(s.savingsRate), formatYen(fv[i].fixed), formatYen(fv[i].variable), formatYenShort(nws[i + 1].net)]; }),
    { cls: 'total-row', cells: ['合計', formatYen(sum.income), formatYen(sum.expense), formatYen(sum.balance), formatPct(sum.savingsRate), formatYen(fv.reduce((s, x) => s + x.fixed, 0)), formatYen(fv.reduce((s, x) => s + x.variable, 0)), ''] },
  ], { numeric: [1, 2, 3, 4, 5, 6, 7] })));

  // 定期支出・サブスク
  const rec = store.list('recurring').filter((r) => r.active && r.template.type === 'expense').sort((a, b) => monthlyEquivalent(b) - monthlyEquivalent(a));
  root.append(card('定期支出・サブスクリプション', rec.length ? table(['名称', '月額換算', '年額換算', '種別'], [
    ...rec.map((r) => [h('a', { href: `#/recurring?id=${encodeURIComponent(r.id)}` }, r.name), formatYen(monthlyEquivalent(r)), formatYen(monthlyEquivalent(r) * 12), r.isSubscription ? 'サブスク' : '固定費']),
    { cls: 'total-row', cells: ['合計', formatYen(rec.reduce((s, r) => s + monthlyEquivalent(r), 0)), formatYen(rec.reduce((s, r) => s + monthlyEquivalent(r), 0) * 12), ''] },
  ], { numeric: [1, 2] }) : empty('定期取引が登録されていません', h('a', { class: 'btn btn-small', href: '#/recurring' }, '定期取引を登録'))));
  return root;
}

export default { title: '分析', render };
