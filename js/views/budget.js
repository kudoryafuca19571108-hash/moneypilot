// 予算: 月間（カテゴリ別・全体）と年間。予算と実績、残額、消化率、前月・前年比較、着地予測。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, kpi, progress, openSheet, moneyInput, toast, segmented, empty, badge } from '../ui/components.js';
import { app, householdTxs, householdRecurring, undoAction, currentYm } from '../services.js';
import { monthlyBudgetReport, yearlyBudgetReport } from '../core/budget.js';
import { addMonths, formatYmJa, ymParts, periodRangeJa } from '../core/dates.js';
import { formatYen, formatPct } from '../core/money.js';
import { newId } from '../core/ids.js';

const st = { mode: 'month', ym: null, year: null };

function render() {
  st.ym ??= currentYm();
  st.year ??= ymParts(st.ym).y;
  const root = h('div', { class: 'page' });
  root.append(pageHeader('予算', { back: '#/more', actions: [h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: editBudgets }, icon('edit', { size: 16 }), '予算を設定')] }));
  root.append(segmented([{ value: 'month', label: '月間' }, { value: 'year', label: '年間' }], st.mode, (v) => { st.mode = v; root.replaceWith(render()); }, { name: '期間' }));
  root.append(st.mode === 'month' ? monthly(root) : yearly(root));
  return root;
}

function monthly(root) {
  const ym = st.ym;
  const r = monthlyBudgetReport({ ym, today: app.today(), txs: householdTxs(), categories: app.store.list('categories'), budgets: app.store.list('budgets'), recurring: householdRecurring() });
  const t = r.total;
  const wrap = h('div', null,
    h('div', { class: 'month-switch' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '前の月', onclick: () => { st.ym = addMonths(ym, -1); root.replaceWith(render()); } }, icon('left')),
      h('span', { class: 'month-label' }, formatYmJa(ym), periodRangeJa(ym) ? h('small', { class: 'period-range' }, periodRangeJa(ym)) : null),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '次の月', onclick: () => { st.ym = addMonths(ym, 1); root.replaceWith(render()); } }, icon('right'))),
    h('div', { class: 'kpi-row kpi-4' },
      kpi('予算', t.budget != null ? formatYen(t.budget) : '未設定', { sub: t.budgetSource === 'total' ? '全体予算' : 'カテゴリ予算の合計' }),
      kpi('実績', formatYen(t.actual), { tone: t.budget != null && t.actual > t.budget ? 'neg' : '' }),
      kpi('残額', t.remaining != null ? formatYen(t.remaining) : '—', { tone: t.remaining != null && t.remaining < 0 ? 'neg' : 'pos' }),
      kpi('着地予測', formatYen(t.landing), { tone: t.landingOver ? 'warn' : '', sub: t.landingOver ? '予算超過の見込み' : t.elapsed < t.dim && t.elapsed > 0 ? `経過 ${t.elapsed}/${t.dim}日` : '' })),
    t.budget != null ? progress(t.rate, { over: t.actual > t.budget, warn: t.landingOver, label: '全体の消化率' }) : null);
  if (!r.rows.length) {
    wrap.append(empty('この月の支出・予算はありません。', h('button', { type: 'button', class: 'btn', onclick: editBudgets }, '予算を設定')));
    return wrap;
  }
  wrap.append(card('カテゴリ別', h('ul', { class: 'budget-list' }, r.rows.map((x) => h('li', { class: 'budget-row' },
    h('div', { class: 'budget-row-head' },
      h('a', { href: `#/tx?month=${ym}&category=${x.categoryId ?? ''}`, class: 'budget-name' }, x.name, x.costType === 'fixed' ? badge('固定', 'muted') : null),
      h('span', { class: 'budget-nums' }, h('strong', { class: x.over ? 'tone-neg' : '' }, formatYen(x.actual)), x.budget != null ? ` / ${formatYen(x.budget)}` : h('span', { class: 'muted' }, ' / 予算なし'))),
    x.budget != null ? progress(x.rate, { over: x.over, warn: x.landingOver, label: x.name }) : null,
    h('div', { class: 'budget-row-foot small' },
      x.budget != null && h('span', { class: x.remaining < 0 ? 'tone-neg' : '' }, x.remaining < 0 ? `${formatYen(-x.remaining)} 超過` : `残り ${formatYen(x.remaining)}`),
      h('span', { class: x.landingOver ? 'tone-warn' : 'muted' }, x.landingOver ? icon('alert', { size: 13 }) : null, ` 着地 ${formatYen(x.landing)}`),
      h('span', { class: 'muted' }, `前月 ${formatYen(x.prev)}`),
      h('span', { class: 'muted' }, `前年 ${formatYen(x.prevYear)}`)))))));
  wrap.append(h('p', { class: 'small muted' }, '着地予測: 固定費は実績＋予定済みの定期取引。変動費は「今月のペース」と「予算（未設定なら過去3か月平均）」を経過日数で重み付けして残り日数分を見込み、予定済みの定期取引を加えた額です。'));
  return wrap;
}

function yearly(root) {
  const year = st.year;
  const r = yearlyBudgetReport({ year, today: app.today(), txs: householdTxs(), categories: app.store.list('categories'), budgets: app.store.list('budgets') });
  const t = r.total;
  const wrap = h('div', null,
    h('div', { class: 'month-switch' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '前の年', onclick: () => { st.year -= 1; root.replaceWith(render()); } }, icon('left')),
      h('span', { class: 'month-label' }, `${year}年`),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '次の年', onclick: () => { st.year += 1; root.replaceWith(render()); } }, icon('right'))),
    h('div', { class: 'kpi-row kpi-3' },
      kpi('年間予算', t.budget != null ? formatYen(t.budget) : '未設定'),
      kpi('実績', formatYen(t.actual)),
      kpi('進捗', t.rate != null ? formatPct(t.rate) : '—', { sub: `経過 ${formatPct(t.elapsedRatio, 0)}`, tone: t.rate != null && t.rate > t.elapsedRatio ? 'warn' : '' })),
    t.budget != null ? progress(t.rate, { over: t.rate > 1, warn: t.rate > t.elapsedRatio, label: '年間予算の進捗' }) : null);
  wrap.append(card('カテゴリ別', r.rows.length ? h('ul', { class: 'budget-list' }, r.rows.map((x) => h('li', { class: 'budget-row' },
    h('div', { class: 'budget-row-head' }, h('span', { class: 'budget-name' }, x.name, x.derived ? badge('月予算×12', 'muted') : null),
      h('span', { class: 'budget-nums' }, h('strong', null, formatYen(x.actual)), x.budget != null ? ` / ${formatYen(x.budget)}` : '')),
    x.budget != null ? progress(x.rate, { over: x.rate > 1, warn: x.rate > t.elapsedRatio, label: x.name }) : null))) : empty('データがありません')));
  wrap.append(h('p', { class: 'small muted' }, '年間予算を個別に設定していないカテゴリは、月間予算 12 か月分の合計を年間予算とみなします。進捗が経過割合を上回るとアンバー表示になります。'));
  return wrap;
}

function editBudgets() {
  const store = app.store;
  const budgets = store.list('budgets');
  const majors = store.list('categories').filter((c) => c.kind === 'expense' && !c.parentId && !c.archived).sort((a, b) => a.order - b.order);
  const ym = st.ym;
  const year = String(st.year);
  const scopeState = { scope: st.mode === 'year' ? 'year' : 'default' };
  const inputs = new Map();
  const find = (catId, period, key) => budgets.find((b) => b.categoryId === catId && b.period === period && b.key === key);
  const body = h('div');
  const draw = () => {
    body.replaceChildren();
    body.append(segmented([
      { value: 'default', label: '毎月の既定' },
      { value: 'month', label: `${formatYmJa(ym)}のみ` },
      { value: 'year', label: `${year}年の年間` },
    ], scopeState.scope, (v) => { collect(); scopeState.scope = v; draw(); }, { name: '設定対象' }));
    body.append(h('p', { class: 'small muted' }, scopeState.scope === 'month' ? 'この月だけの予算です。空欄なら毎月の既定を使います。' : scopeState.scope === 'year' ? '年間予算です。空欄なら月予算 12 か月分の合計を使います。' : '毎月適用される予算です。空欄は予算なし。'));
    const period = scopeState.scope === 'year' ? 'year' : 'month';
    const key = scopeState.scope === 'year' ? year : scopeState.scope === 'month' ? ym : 'default';
    const rows = [{ id: '*', name: '全体（合計）' }, ...majors];
    const grid = h('div', { class: 'budget-edit' });
    for (const c of rows) {
      const k = `${c.id}|${period}|${key}`;
      const cur = inputs.has(k) ? inputs.get(k).value : find(c.id, period, key)?.amount ?? null;
      const placeholder = scopeState.scope === 'month' ? find(c.id, 'month', 'default')?.amount ?? '' : '';
      const inp = moneyInput(cur, { placeholder: placeholder !== '' && placeholder != null ? `既定 ${Number(placeholder).toLocaleString()}` : '予算なし', 'aria-label': `${c.name}の予算` });
      inputs.set(k, { el: inp, catId: c.id, period, key, get value() { return inp.getAmount(); } });
      grid.append(h('label', { class: ['budget-edit-row', c.id === '*' && 'total-row'] }, h('span', null, c.name), inp));
    }
    body.append(grid);
    body.append(h('p', { class: 'small muted' }, '「全体」を空欄にすると、カテゴリ予算の合計を全体予算として使います。'));
  };
  const collect = () => {
    for (const [k, v] of inputs) inputs.set(k, { ...v, value: v.el.getAmount() });
  };
  draw();
  openSheet('予算の設定', body, {
    wide: true,
    actions: [{ label: 'キャンセル' }, { label: '保存', primary: true, onClick: async () => {
      collect();
      const ops = [];
      for (const v of inputs.values()) {
        const existing = find(v.catId, v.period, v.key);
        const amount = v.value;
        if (amount == null || amount === '') { if (existing) ops.push({ store: 'budgets', del: existing.id }); continue; }
        if (amount < 0) { toast('予算は 0 以上で入力してください', { type: 'error' }); return false; }
        if (!existing || existing.amount !== amount) ops.push({ store: 'budgets', put: { id: existing?.id ?? newId('bud'), categoryId: v.catId, period: v.period, key: v.key, amount } });
      }
      await store.commit(ops, { label: '予算の設定' });
      toast('予算を保存しました', { action: undoAction });
      return true;
    } }],
  });
}

export default { title: '予算', render };
