// 集計ロジック（純粋関数）。画面からも単体テストからも同じ関数を使う。
//
// 計上ルール:
//  - 収入・支出: excluded（集計対象外）でなければ収支に計上する。
//  - 振替: 収支には一切計上しない（口座残高だけを動かす）。カード引き落とし・口座間移動・投資口座への入金は振替。
//  - 口座残高: 集計対象外の取引も実際のお金の動きなので残高には反映する。
//  - 評価額（valuations）: その日の終了時点の残高として扱い、それ以前の取引による残高計算を上書きする。
//    以後の残高 = 評価額 + 評価日より後の取引。評価額の変動は収入・支出ではない。

import { periodOf, periodEnd, addMonths, ymRange } from './dates.js';
import { ACCOUNT_TYPES } from './schema.js';

export const isCounted = (t) => !t.excluded && t.type !== 'transfer';

export function categoryIndex(categories) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const majorOf = (id) => {
    let c = byId.get(id);
    let guard = 0;
    while (c && c.parentId && guard++ < 5) c = byId.get(c.parentId);
    return c;
  };
  const nameOf = (id) => {
    const c = byId.get(id);
    if (!c) return '未分類';
    const p = c.parentId ? byId.get(c.parentId) : null;
    return p ? `${p.name} / ${c.name}` : c.name;
  };
  return { byId, majorOf, nameOf };
}

/** 期間 [from, to]（'YYYY-MM-DD'、両端含む）の取引 */
export function inRange(txs, from, to) {
  return txs.filter((t) => t.date >= from && t.date <= to);
}

export function summarize(txs) {
  let income = 0;
  let expense = 0;
  for (const t of txs) {
    if (!isCounted(t)) continue;
    if (t.type === 'income') income += t.amount;
    else expense += t.amount;
  }
  const balance = income - expense;
  return { income, expense, balance, savingsRate: income > 0 ? balance / income : null };
}

export function monthSummary(txs, ym) {
  return summarize(txs.filter((t) => periodOf(t.date) === ym));
}

/** 集計月ごとの収入・支出 Map<ym, {income, expense, balance, savingsRate}> */
export function byMonth(txs, months) {
  const set = new Set(months);
  const buckets = new Map(months.map((m) => [m, []]));
  for (const t of txs) {
    const ym = periodOf(t.date);
    if (set.has(ym)) buckets.get(ym).push(t);
  }
  return new Map(months.map((m) => [m, summarize(buckets.get(m))]));
}

/**
 * カテゴリ別集計。level: 'major'（大分類）| 'leaf'（登録されたカテゴリそのまま）
 * 返り値: [{categoryId, name, amount, count}] 金額の降順
 */
export function byCategory(txs, categories, { kind = 'expense', level = 'major' } = {}) {
  const idx = categoryIndex(categories);
  const m = new Map();
  for (const t of txs) {
    if (!isCounted(t) || t.type !== kind) continue;
    const c = level === 'major' ? idx.majorOf(t.categoryId) : idx.byId.get(t.categoryId);
    const key = c?.id ?? '__none';
    const cur = m.get(key) ?? { categoryId: c?.id ?? null, name: c?.name ?? '未分類', amount: 0, count: 0, costType: c?.costType ?? 'variable' };
    cur.amount += t.amount;
    cur.count += 1;
    m.set(key, cur);
  }
  return [...m.values()].sort((a, b) => b.amount - a.amount);
}

/** 固定費・変動費の内訳（大分類の costType で判定。未分類は変動費） */
export function fixedVariable(txs, categories) {
  const idx = categoryIndex(categories);
  let fixed = 0;
  let variable = 0;
  for (const t of txs) {
    if (!isCounted(t) || t.type !== 'expense') continue;
    if (idx.majorOf(t.categoryId)?.costType === 'fixed') fixed += t.amount;
    else variable += t.amount;
  }
  return { fixed, variable };
}

export function byPaymentMethod(txs, accounts) {
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const m = new Map();
  for (const t of txs) {
    if (!isCounted(t) || t.type !== 'expense') continue;
    const key = t.paymentMethod || ACCOUNT_TYPES[accById.get(t.accountId)?.type]?.method || 'その他';
    m.set(key, (m.get(key) ?? 0) + t.amount);
  }
  return [...m.entries()].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount);
}

// ---- 口座残高 ---------------------------------------------------------------

/** 取引が口座に与える増減（符号付き）を [{date, delta}] で返す */
function flowsByAccount(txs) {
  const m = new Map();
  const push = (id, date, delta, at) => {
    if (!m.has(id)) m.set(id, []);
    m.get(id).push({ date, delta, at });
  };
  for (const t of txs) {
    if (t.type === 'income') push(t.accountId, t.date, t.amount, t.createdAt);
    else if (t.type === 'expense') push(t.accountId, t.date, -t.amount, t.createdAt);
    else {
      push(t.accountId, t.date, -t.amount, t.createdAt);
      push(t.toAccountId, t.date, t.amount, t.createdAt);
    }
  }
  for (const arr of m.values()) arr.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return m;
}

/** 口座ごとの残高計算器。balanceAt(date) を高速に返す。 */
export function makeBalanceCalculator(accounts, txs, valuations) {
  const flows = flowsByAccount(txs);
  const vals = new Map();
  for (const v of valuations) {
    if (!vals.has(v.accountId)) vals.set(v.accountId, []);
    vals.get(v.accountId).push(v);
  }
  for (const arr of vals.values()) arr.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.updatedAt ?? '') < (b.updatedAt ?? '') ? -1 : 1));

  const calc = new Map();
  for (const a of accounts) {
    const f = flows.get(a.id) ?? [];
    const dates = f.map((x) => x.date);
    const prefix = new Array(f.length + 1);
    prefix[0] = 0;
    for (let i = 0; i < f.length; i++) prefix[i + 1] = prefix[i] + f[i].delta;
    const v = vals.get(a.id) ?? [];
    // date 以下の最後のインデックス+1（= date 以前の件数）
    const countLE = (arr, date, key = (x) => x) => {
      let lo = 0;
      let hi = arr.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (key(arr[mid]) <= date) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    // 残高修正（取引から計算する口座の valuations）は「修正した時点」の残高: 同じ日の取引のうち修正より後に入力したもの
    // （createdAt が修正の記録時刻より後）は修正後の残高に加える。評価額（snapshot）の口座は従来どおり「その日の終了時点」。
    const sameDayLate = (snap) => {
      const t0 = snap.createdAt ?? snap.updatedAt;
      if (a.valuation === 'snapshot' || !t0) return 0;
      let s = 0;
      for (let i = countLE(dates, snap.date) - 1; i >= 0 && f[i].date === snap.date; i--) if (f[i].at && f[i].at > t0) s += f[i].delta;
      return s;
    };
    calc.set(a.id, (date) => {
      const n = countLE(dates, date);
      const vi = countLE(v, date, (x) => x.date);
      if (vi > 0) {
        const snap = v[vi - 1];
        const k = countLE(dates, snap.date);
        return snap.value + sameDayLate(snap) + (prefix[n] - prefix[k]);
      }
      return (date >= a.openingDate ? a.openingBalance : 0) + prefix[n];
    });
  }
  return {
    balanceAt(accountId, date) {
      const fn = calc.get(accountId);
      return fn ? fn(date) : 0;
    },
  };
}

/** 資産・負債の集計。balances: Map<accountId, 符号付き残高> */
export function netWorthFrom(accounts, balanceOf) {
  const r = { assets: 0, liabilities: 0, net: 0, points: 0, groups: { cash: 0, invest: 0, other: 0, debt: 0 } };
  for (const a of accounts) {
    if (a.book === 'allowance') continue; // おこづかいの口座は家計の資産に含めない（js/core/books.js）
    const info = ACCOUNT_TYPES[a.type];
    // ポイントは資産・純資産に含めない（別枠。points に合計だけ返す）
    if (info.group === 'points') { r.points += balanceOf(a.id); continue; }
    if (!a.includeInNetWorth) continue;
    const b = balanceOf(a.id);
    if (info.cls === 'liability') {
      // 負債口座の残高は通常マイナス（=借入）。プラス（過払い）は資産として扱う。
      if (b < 0) r.liabilities += -b;
      else r.assets += b;
      r.groups.debt += -b;
    } else {
      if (b >= 0) r.assets += b;
      else r.liabilities += -b; // 当座貸越など
      r.groups[info.group] += b;
    }
  }
  r.net = r.assets - r.liabilities;
  return r;
}

export function netWorthAt(accounts, txs, valuations, date) {
  const calc = makeBalanceCalculator(accounts, txs, valuations);
  return netWorthFrom(accounts, (id) => calc.balanceAt(id, date));
}

/** 集計月の末日ごとの純資産推移 [{ym, date, assets, liabilities, net, groups}] */
export function netWorthSeries(accounts, txs, valuations, months, todayDate) {
  const calc = makeBalanceCalculator(accounts, txs, valuations);
  return months.map((ym) => {
    let date = periodEnd(ym);
    if (todayDate && date > todayDate && periodOf(todayDate) === ym) date = todayDate;
    return { ym, date, ...netWorthFrom(accounts, (id) => calc.balanceAt(id, date)) };
  });
}

export function lastMonths(endYm, n) {
  return ymRange(addMonths(endYm, -(n - 1)), endYm);
}

/** 増減率（前月比など）。基準が 0 なら null */
export function changeRate(cur, prev) {
  if (!prev) return null;
  return (cur - prev) / Math.abs(prev);
}
