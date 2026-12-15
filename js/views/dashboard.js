// ダッシュボード（コックピット）。表示項目は設定で選択できる。
import { h } from '../ui/dom.js';
import { icon, logo } from '../ui/icons.js';
import { card, kpi, progress, amountEl, empty, badge } from '../ui/components.js';
import { barChart, lineChart, donut } from '../ui/charts.js';
import { app, householdTxs, householdRecurring, catIndex, accountName, backupStatus, currentYm } from '../services.js';
import { addMonths, formatYmJa, formatPeriodJa, formatDateJa, ymParts, periodOf } from '../core/dates.js';
import { monthSummary, byCategory, byMonth, netWorthSeries, netWorthAt, lastMonths, changeRate } from '../core/ledger.js';
import { monthlyBudgetReport } from '../core/budget.js';
import { formatYen, formatPct } from '../core/money.js';
import { DASHBOARD_WIDGETS } from '../core/schema.js';

function delta(cur, prev, { invert = false } = {}) {
  const r = changeRate(cur, prev);
  if (r == null) return h('span', { class: 'muted' }, '—');
  const good = invert ? r <= 0 : r >= 0;
  return h('span', { class: good ? 'tone-pos' : 'tone-neg' }, `${r >= 0 ? '▲' : '▼'} ${formatPct(Math.abs(r))}`);
}

function render() {
  const store = app.store;
  const today = app.today();
  const ym = currentYm();
  const all = householdTxs(); // 家計の帳簿だけ（おこづかいは別枠）
  const cur = monthSummary(all, ym);
  const prev = monthSummary(all, addMonths(ym, -1));
  const lastYear = monthSummary(all, addMonths(ym, -12));
  const accounts = store.list('accounts');
  const valuations = store.list('valuations');
  const nw = netWorthAt(accounts, all, valuations, today);
  const months = lastMonths(ym, 12);
  const labels = months.map((m) => `${ymParts(m).m}月`);
  const titles = months.map(formatYmJa);

  const widgets = {};
  widgets.summary = () => card(`${formatPeriodJa(ym)}の収支`, h('div', { class: 'kpi-row kpi-4' },
    kpi('収入', formatYen(cur.income), { tone: 'pos' }),
    kpi('支出', formatYen(cur.expense), { tone: 'neg' }),
    kpi('収支', formatYen(cur.balance, { sign: true }), { tone: cur.balance >= 0 ? 'pos' : 'neg' }),
    kpi('貯蓄率', formatPct(cur.savingsRate), { tone: cur.savingsRate == null ? '' : cur.savingsRate >= 0 ? 'pos' : 'neg', sub: '収支 ÷ 収入' })), { cls: 'span-2' });

  widgets.budget = () => {
    const r = monthlyBudgetReport({ ym, today, txs: all, categories: store.list('categories'), budgets: store.list('budgets'), recurring: householdRecurring() });
    const t = r.total;
    if (t.budget == null) return card('月間予算', empty('予算が未設定です。', h('a', { class: 'btn btn-small', href: '#/budget' }, '予算を設定')));
    const top = r.rows.filter((x) => x.budget != null).sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0)).slice(0, 3);
    return card('月間予算の消化率', h('div', null,
      h('div', { class: 'budget-head' },
        h('div', { class: 'big-num' }, formatPct(t.rate, 0)),
        h('div', { class: 'small' }, `${formatYen(t.actual)} / ${formatYen(t.budget)}`, h('br'), `残り ${formatYen(t.remaining)}（${t.dim - t.elapsed}日）`)),
      progress(t.rate, { over: t.actual > t.budget, warn: t.landingOver, label: '月間予算の消化率' }),
      h('p', { class: ['small', t.landingOver ? 'tone-warn' : 'muted'] }, t.landingOver ? icon('alert', { size: 14 }) : null, ` 月末着地予測 ${formatYen(t.landing)}${t.landingOver ? '（予算超過見込み）' : ''}`),
      h('ul', { class: 'mini-budget' }, top.map((x) => h('li', null, h('span', null, x.name), progress(x.rate, { over: x.over, warn: x.landingOver, label: x.name }), h('span', { class: 'small' }, formatPct(x.rate, 0)))))),
    { action: h('a', { href: '#/budget', class: 'link-more' }, '詳細', icon('right', { size: 16 })) });
  };

  widgets.networth = () => card('資産', h('div', { class: 'kpi-row kpi-3' },
    kpi('総資産', formatYen(nw.assets)),
    kpi('総負債', formatYen(nw.liabilities), { tone: nw.liabilities ? 'neg' : '' }),
    kpi('純資産', formatYen(nw.net), { tone: nw.net >= 0 ? 'pos' : 'neg' })),
  { action: h('a', { href: '#/assets', class: 'link-more' }, '資産', icon('right', { size: 16 })) });

  widgets.compare = () => {
    const nwSeries = netWorthSeries(accounts, all, valuations, [addMonths(ym, -12), addMonths(ym, -1), ym], today);
    const rows = [
      ['収入', cur.income, prev.income, lastYear.income, false],
      ['支出', cur.expense, prev.expense, lastYear.expense, true],
      ['収支', cur.balance, prev.balance, lastYear.balance, false],
      ['純資産', nwSeries[2].net, nwSeries[1].net, nwSeries[0].net, false],
    ];
    return card('前月比・前年同月比', h('div', { class: 'table-wrap' }, h('table', { class: 'table compact' },
      h('thead', null, h('tr', null, h('th', null, ''), h('th', { class: 'num' }, '今月'), h('th', { class: 'num' }, '前月比'), h('th', { class: 'num' }, '前年同月比'))),
      h('tbody', null, rows.map(([n, c, p, y, inv]) => h('tr', null, h('th', { scope: 'row' }, n), h('td', { class: 'num' }, formatYen(c)), h('td', { class: 'num' }, delta(c, p, { invert: inv })), h('td', { class: 'num' }, delta(c, y, { invert: inv }))))))));
  };

  widgets.recent = () => {
    const idx = catIndex();
    const recent = [...all].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (a.createdAt ?? '') < (b.createdAt ?? '') ? 1 : -1)).slice(0, 6);
    return card('直近の取引', recent.length ? h('ul', { class: 'tx-list compact' }, recent.map((t) => h('li', null, h('a', { class: 'tx-row', href: `#/entry?id=${encodeURIComponent(t.id)}` },
      h('span', { class: ['tx-icon', `tx-${t.type}`] }, icon(t.type === 'income' ? 'arrowDown' : t.type === 'expense' ? 'arrowUp' : 'swap', { size: 16 })),
      h('div', { class: 'tx-main' }, h('div', { class: 'tx-title' }, t.payee || t.item || (t.type === 'transfer' ? '振替' : idx.nameOf(t.categoryId)), t.payee && t.item && h('span', { class: 'tx-item' }, ` ・ ${t.item}`), t.excluded && badge('対象外', 'muted')),
        h('div', { class: 'tx-sub' }, `${formatDateJa(t.date)} ・ ${t.type === 'transfer' ? `${accountName(t.accountId)} → ${accountName(t.toAccountId)}` : idx.nameOf(t.categoryId)}`)),
      amountEl(t.amount, { type: t.type }))))) : empty('まだ取引がありません'),
    { action: h('a', { href: '#/tx', class: 'link-more' }, 'すべて', icon('right', { size: 16 })) });
  };

  widgets.category = () => {
    const items = byCategory(all.filter((t) => periodOf(t.date) === ym), store.list('categories'));
    return card(`カテゴリ別支出（${ymParts(ym).m}月）`, items.length ? donut({ items: items.map((x) => ({ name: x.name, value: x.amount, id: x.categoryId })), centerLabel: '支出合計', onSelect: (it) => app.navigate(`#/tx?month=${ym}&category=${it.id ?? ''}`) }) : empty('今月の支出はまだありません'));
  };

  widgets.monthly = () => {
    const bm = byMonth(all, months);
    return card('月間収支推移', barChart({
      labels, titles,
      series: [{ name: '収入', cls: 's-income', values: months.map((m) => bm.get(m).income) }, { name: '支出', cls: 's-expense', values: months.map((m) => bm.get(m).expense) }],
      line: { name: '収支', cls: 's-balance', values: months.map((m) => bm.get(m).balance) },
    }), { cls: 'span-2', action: h('a', { href: '#/reports', class: 'link-more' }, '分析', icon('right', { size: 16 })) });
  };

  widgets.assetTrend = () => {
    const series = netWorthSeries(accounts, all, valuations, months, today);
    return card('資産推移', lineChart({
      labels, titles,
      series: [{ name: '総資産', cls: 's-assets', values: series.map((x) => x.assets) }, { name: '純資産', cls: 's-net', values: series.map((x) => x.net) }],
    }), { cls: 'span-2' });
  };

  const root = h('div', { class: 'page page-dashboard' });
  root.append(h('div', { class: 'dash-head' },
    h('div', { class: 'dash-brand' }, logo(34), h('div', null, h('h1', { class: 'page-title' }, 'MoneyPilot'), h('p', { class: 'tagline' }, 'お金の流れを、未来への航路に。'))),
    h('div', { class: 'dash-date' }, formatDateJa(today, { year: true }))));

  const bs = backupStatus();
  if (bs.needed) {
    root.append(h('div', { class: 'notice notice-warn' }, icon('alert', { size: 18 }),
      h('span', null, bs.last ? `最後のバックアップから${bs.days}日経過しています。` : 'まだバックアップがありません。', 'データはこの端末のブラウザ内だけに保存されています。'),
      h('a', { class: 'btn btn-small', href: '#/settings?section=backup' }, 'バックアップ')));
  }

  const upcoming = store.list('recurring').filter((r) => r.active && !r.autoPost && r.nextDate <= today);
  if (upcoming.length) root.append(h('div', { class: 'notice notice-info' }, icon('repeat', { size: 18 }), h('span', null, `確認待ちの定期取引が${upcoming.length}件あります。`), h('a', { class: 'btn btn-small', href: '#/recurring' }, '確認')));

  const enabled = (store.settings.dashboardWidgets ?? DASHBOARD_WIDGETS.map(([id]) => ({ id, on: true }))).filter((w) => w.on && widgets[w.id]);
  const grid = h('div', { class: 'dash-grid' });
  for (const w of enabled) {
    try { grid.append(widgets[w.id]()); } catch (e) { console.error(e); grid.append(card(w.id, h('p', { class: 'tone-neg small' }, `表示エラー: ${e.message}`))); }
  }
  root.append(grid);
  if (!enabled.length) root.append(empty('表示する項目がありません。設定で選択してください。', h('a', { class: 'btn', href: '#/settings' }, '設定')));
  return root;
}

export default { title: 'ホーム', render };
