// 入力支援: 店舗名からのカテゴリ推定、よく使うカテゴリ、入力候補。外部への送信は一切しない。

export function normPayee(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/[・･.\-_ー]/g, '');
}

function ruleMatches(rule, payeeN) {
  const p = normPayee(rule.pattern);
  if (!p) return false;
  if (rule.match === 'equals') return payeeN === p;
  if (rule.match === 'startsWith') return payeeN.startsWith(p);
  return payeeN.includes(p);
}

/**
 * カテゴリ推定。優先順: ①ユーザー定義ルール（priority 昇順）②同じ店舗名の過去取引で最も多いカテゴリ
 * @returns {{categoryId, accountId?, reason}|null}
 */
export function suggestCategory(payee, { rules = [], txs = [], type = 'expense' } = {}) {
  const pn = normPayee(payee);
  if (!pn) return null;
  const sorted = [...rules].filter((r) => r.active !== false).sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
  for (const r of sorted) {
    if (ruleMatches(r, pn) && (!r.type || r.type === type)) return { categoryId: r.categoryId, accountId: r.accountId ?? null, reason: `ルール「${r.pattern}」` };
  }
  const counts = new Map();
  let latest = null;
  for (const t of txs) {
    if (t.type !== type || !t.categoryId || normPayee(t.payee) !== pn) continue;
    counts.set(t.categoryId, (counts.get(t.categoryId) ?? 0) + 1);
    if (!latest || t.date > latest.date) latest = t;
  }
  if (!counts.size) return null;
  let best = null;
  for (const [id, c] of counts) if (!best || c > best[1] || (c === best[1] && id === latest.categoryId)) best = [id, c];
  return { categoryId: best[0], accountId: latest?.accountId ?? null, reason: `過去の取引（${best[1]}件）` };
}

/** よく使うカテゴリ（直近 days 日の利用回数順） */
export function frequentCategories(txs, type, { limit = 8, today, days = 90 } = {}) {
  const from = today ? shift(today, -days) : '0000';
  const m = new Map();
  for (const t of txs) {
    if (t.type !== type || !t.categoryId || t.date < from) continue;
    m.set(t.categoryId, (m.get(t.categoryId) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([id]) => id);
}

function shift(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** 店舗名の候補（利用回数順、前方一致・部分一致） */
export function payeeCandidates(txs, query, limit = 8) {
  return textCandidates(txs, 'payee', query, limit);
}

/** 購入品名の候補（利用回数順、部分一致）。payee を指定するとその店舗での購入品だけ */
export function itemCandidates(txs, query, limit = 8, { payee = '' } = {}) {
  const p = normPayee(payee);
  return textCandidates(p ? txs.filter((t) => normPayee(t.payee) === p) : txs, 'item', query, limit);
}

function textCandidates(txs, key, query, limit) {
  const q = normPayee(query);
  const m = new Map();
  for (const t of txs) {
    const v = t[key];
    if (!v) continue;
    const n = normPayee(v);
    if (q && !n.includes(q)) continue;
    const cur = m.get(n) ?? { value: v, count: 0, last: '' };
    cur.count += 1;
    if (t.date > cur.last) { cur.last = t.date; cur.value = v; }
    m.set(n, cur);
  }
  return [...m.values()].sort((a, b) => b.count - a.count || (a.last < b.last ? 1 : -1)).slice(0, limit).map((x) => x.value);
}
