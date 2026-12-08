// 予算。budgets レコード: { categoryId: 大分類ID | '*'(全体), period: 'month'|'year', key: 'default'|'YYYY-MM'|'YYYY', amount }
// 月の予算 = その月の個別設定 > 既定（毎月）。年間予算 = 年の設定 > 12 か月分の月予算の合計。

import { ymOf, parts, daysInMonth, addMonths, makeYm, ymRange } from './dates.js';
import { categoryIndex, isCounted } from './ledger.js';
import { occurrencesInMonth } from './recurring.js';

export function monthBudget(budgets, categoryId, ym) {
  let def = null;
  for (const b of budgets) {
    if (b.period !== 'month' || b.categoryId !== categoryId) continue;
    if (b.key === ym) return b.amount;
    if (b.key === 'default') def = b.amount;
  }
  return def;
}

export function yearBudget(budgets, categoryId, year) {
  const y = budgets.find((b) => b.period === 'year' && b.categoryId === categoryId && b.key === String(year));
  if (y) return { amount: y.amount, derived: false };
  let total = 0;
  let any = false;
  for (const ym of ymRange(makeYm(year, 1), makeYm(year, 12))) {
    const v = monthBudget(budgets, categoryId, ym);
    if (v != null) { total += v; any = true; }
  }
  return any ? { amount: total, derived: true } : null;
}

function expenseByMajor(txs, idx) {
  const m = new Map();
  for (const t of txs) {
    if (!isCounted(t) || t.type !== 'expense') continue;
    const id = idx.majorOf(t.categoryId)?.id ?? '__none';
    m.set(id, (m.get(id) ?? 0) + t.amount);
  }
  return m;
}

/**
 * 月次の予算実績表。
 * 着地予測（当月のみ）:
 *  - 固定費: 実績 + 今日より後に予定されている定期支出
 *  - 変動費: 実績 + 残り日数 × 1日あたりの想定額。想定額は「今月のペース」と「予算（なければ過去3か月平均）÷日数」を、
 *    経過日数の割合で重み付けした値（月初にペースが極端に振れるのを抑える）。さらに予定済みの定期支出を加算。
 *  過去月 = 実績、未来月 = 予定されている定期支出のみ。
 */
export function monthlyBudgetReport({ ym, today, txs, categories, budgets, recurring }) {
  const idx = categoryIndex(categories);
  const byYm = (y) => txs.filter((t) => ymOf(t.date) === y);
  const cur = expenseByMajor(byYm(ym), idx);
  const prev = expenseByMajor(byYm(addMonths(ym, -1)), idx);
  const prevYear = expenseByMajor(byYm(addMonths(ym, -12)), idx);
  const hist = [1, 2, 3].map((k) => expenseByMajor(byYm(addMonths(ym, -k)), idx));

  const todayYm = ymOf(today);
  const { y, m } = (() => { const [a, b] = ym.split('-').map(Number); return { y: a, m: b }; })();
  const dim = daysInMonth(y, m);
  const elapsed = ym < todayYm ? dim : ym > todayYm ? 0 : parts(today).d;
  const remaining = dim - elapsed;

  // 予定済み定期支出（大分類別）
  const scheduled = new Map();
  const afterDate = ym === todayYm ? today : ym < todayYm ? '9999' : '';
  for (const r of recurring) {
    if (r.template.type !== 'expense' || r.template.excluded) continue;
    const n = occurrencesInMonth(r, ym, afterDate).length;
    if (!n) continue;
    const id = idx.majorOf(r.template.categoryId)?.id ?? '__none';
    scheduled.set(id, (scheduled.get(id) ?? 0) + n * r.template.amount);
  }

  const majors = categories.filter((c) => c.kind === 'expense' && !c.parentId && !c.archived).sort((a, b) => a.order - b.order);
  const rows = [];
  for (const c of majors) {
    const actual = cur.get(c.id) ?? 0;
    const budget = monthBudget(budgets, c.id, ym);
    const sched = scheduled.get(c.id) ?? 0;
    let landing = actual + sched;
    if (c.costType !== 'fixed' && remaining > 0 && elapsed > 0) {
      const w = elapsed / dim;
      const pace = actual / elapsed;
      const histAvg = hist.reduce((s, h) => s + (h.get(c.id) ?? 0), 0) / 3;
      const base = (budget ?? histAvg) / dim;
      landing = actual + Math.round(remaining * (w * pace + (1 - w) * base)) + sched;
    }
    if (!actual && budget == null && !landing && !prev.get(c.id) && !prevYear.get(c.id)) continue;
    rows.push({
      categoryId: c.id, name: c.name, costType: c.costType, budget, actual,
      remaining: budget != null ? budget - actual : null,
      rate: budget ? actual / budget : null,
      landing, landingOver: budget != null && landing > budget,
      over: budget != null && actual > budget,
      prev: prev.get(c.id) ?? 0, prevYear: prevYear.get(c.id) ?? 0,
    });
  }
  const unc = cur.get('__none');
  if (unc) rows.push({ categoryId: null, name: '未分類', costType: 'variable', budget: null, actual: unc, remaining: null, rate: null, landing: unc, prev: prev.get('__none') ?? 0, prevYear: 0 });

  const sumF = (f) => rows.reduce((s, r) => s + (f(r) ?? 0), 0);
  const totalBudgetExplicit = monthBudget(budgets, '*', ym);
  const catBudgetSum = rows.some((r) => r.budget != null) ? sumF((r) => r.budget) : null;
  const totalBudget = totalBudgetExplicit ?? catBudgetSum;
  const actual = sumF((r) => r.actual);
  const landing = sumF((r) => r.landing);
  const total = {
    budget: totalBudget, budgetSource: totalBudgetExplicit != null ? 'total' : 'sum',
    actual, landing, remaining: totalBudget != null ? totalBudget - actual : null,
    rate: totalBudget ? actual / totalBudget : null,
    landingOver: totalBudget != null && landing > totalBudget,
    prev: sumF((r) => r.prev), prevYear: sumF((r) => r.prevYear),
    elapsed, dim,
  };
  return { rows, total };
}

/** 年間予算の進捗（大分類別 + 全体）。 */
export function yearlyBudgetReport({ year, today, txs, categories, budgets }) {
  const idx = categoryIndex(categories);
  const ytx = txs.filter((t) => t.date.startsWith(`${year}-`));
  const actual = expenseByMajor(ytx, idx);
  const ty = Number(today.slice(0, 4));
  const elapsedRatio = year < ty ? 1 : year > ty ? 0 : (() => {
    const start = Date.UTC(year, 0, 1);
    const p = parts(today);
    const end = Date.UTC(year + 1, 0, 1);
    return (Date.UTC(p.y, p.m - 1, p.d) - start + 86400000) / (end - start);
  })();
  const majors = categories.filter((c) => c.kind === 'expense' && !c.parentId && !c.archived).sort((a, b) => a.order - b.order);
  const rows = majors.map((c) => {
    const b = yearBudget(budgets, c.id, year);
    const a = actual.get(c.id) ?? 0;
    return { categoryId: c.id, name: c.name, budget: b?.amount ?? null, derived: b?.derived ?? false, actual: a, rate: b?.amount ? a / b.amount : null };
  }).filter((r) => r.budget != null || r.actual);
  const tb = yearBudget(budgets, '*', year);
  const sumBudget = rows.some((r) => r.budget != null) ? rows.reduce((s, r) => s + (r.budget ?? 0), 0) : null;
  const totalActual = [...actual.values()].reduce((s, v) => s + v, 0);
  const totalBudget = tb?.amount ?? sumBudget;
  return {
    rows,
    total: { budget: totalBudget, actual: totalActual, rate: totalBudget ? totalActual / totalBudget : null, elapsedRatio },
  };
}
