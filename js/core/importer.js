// CSV インポート。行を共通形式に正規化 → プレビュー → commit 用 ops 生成、の 3 段階。
// 共通形式 NormRow: { line, date, amount(符号付き: +入金 / -出金), payee, memo, institution, major, minor,
//                    transfer(bool), excluded(bool), extId }
// 外部 AI が生成した JSON の取込（Phase 4）も、NormRow に変換すれば同じ経路で処理できる。

import { parseDateFlexible } from './dates.js';
import { parseAmount } from './money.js';
import { normHeader } from './csv.js';
import { newId } from './ids.js';
import { suggestCategory } from './suggest.js';
import { normalizeAccount } from './schema.js';

// マネーフォワード ME「入出金」CSV の列名（一般に知られている出力形式に基づく。実ファイル未検証のため、列順の差異に備え列名で照合する）
const MF_COLS = {
  counted: '計算対象', date: '日付', payee: '内容', amount: '金額円', institution: '保有金融機関',
  major: '大項目', minor: '中項目', memo: 'メモ', transfer: '振替', id: 'ID',
};

export function detectFormat(rows) {
  const h = (rows[0] ?? []).map(normHeader);
  if (['日付', '内容', '金額円', '大項目', '中項目'].every((k) => h.includes(k))) return 'moneyforward';
  return 'generic';
}

export function mfRows(rows) {
  const h = rows[0].map(normHeader);
  const col = Object.fromEntries(Object.entries(MF_COLS).map(([k, v]) => [k, h.indexOf(v)]));
  const out = [];
  const errors = [];
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const date = parseDateFlexible(r[col.date]);
    const amount = parseAmount(r[col.amount]);
    if (!date || amount == null || amount === 0) {
      if (!(amount === 0)) errors.push(`${line}行目: 日付または金額を読み取れません`);
      return;
    }
    out.push({
      line, date, amount,
      payee: (r[col.payee] ?? '').trim(),
      memo: col.memo >= 0 ? (r[col.memo] ?? '').trim() : '',
      institution: col.institution >= 0 ? (r[col.institution] ?? '').trim() : '',
      major: col.major >= 0 ? (r[col.major] ?? '').trim() : '',
      minor: col.minor >= 0 ? (r[col.minor] ?? '').trim() : '',
      transfer: col.transfer >= 0 && String(r[col.transfer]).trim() === '1',
      excluded: col.counted >= 0 && String(r[col.counted]).trim() === '0',
      extId: col.id >= 0 && r[col.id] ? `mf:${String(r[col.id]).trim()}` : null,
    });
  });
  return { rows: out, errors };
}

/**
 * 汎用 CSV（カード明細など）。map: { date, amount, outflow, inflow, payee, item, memo, category } は列番号（-1 = なし）
 * sign: 'expensePositive'（正の金額 = 支出。カード明細に多い）| 'signed'（負 = 支出）
 */
export function genericRows(rows, map, { hasHeader = true, sign = 'expensePositive' } = {}) {
  const out = [];
  const errors = [];
  const body = hasHeader ? rows.slice(1) : rows;
  body.forEach((r, i) => {
    const line = i + (hasHeader ? 2 : 1);
    const date = parseDateFlexible(r[map.date]);
    let amount = null;
    if (map.amount >= 0) {
      const a = parseAmount(r[map.amount]);
      if (a != null) amount = sign === 'expensePositive' ? -a : a;
    } else {
      const o = map.outflow >= 0 ? parseAmount(r[map.outflow]) : null;
      const n = map.inflow >= 0 ? parseAmount(r[map.inflow]) : null;
      if (o || n) amount = (n ?? 0) - (o ?? 0);
    }
    if (!date || !amount) {
      // 合計行・空行などは読み飛ばす（日付が読めない行）。金額だけ読めない行は報告。
      if (date) errors.push(`${line}行目: 金額を読み取れません`);
      return;
    }
    const catName = map.category >= 0 ? (r[map.category] ?? '').trim() : '';
    out.push({
      line, date, amount,
      payee: map.payee >= 0 ? (r[map.payee] ?? '').trim() : '',
      item: map.item >= 0 ? (r[map.item] ?? '').trim() : '',
      memo: map.memo >= 0 ? (r[map.memo] ?? '').trim() : '',
      institution: '', major: catName, minor: '', transfer: false, excluded: false,
      extId: null,
    });
  });
  return { rows: out, errors };
}

/** 汎用 CSV の列を見出しから推定 */
export function guessMapping(header) {
  const h = header.map(normHeader);
  const find = (...keys) => h.findIndex((x) => keys.some((k) => x.includes(k)));
  const outflow = find('出金', '支払金額', 'お支払', '引出');
  const inflow = find('入金', '預入');
  const amount = outflow >= 0 && inflow >= 0 ? -1 : find('利用金額', 'ご利用金額', '金額', '支払額', 'amount');
  return {
    date: find('利用日', 'ご利用日', '取引日', '日付', '年月日', 'date'),
    amount, outflow: amount >= 0 ? -1 : outflow, inflow: amount >= 0 ? -1 : inflow,
    payee: find('利用店', 'ご利用先', '利用先', '店名', '店舗', '取引先', '摘要', '内容', 'お取引内容', 'description', 'payee'),
    item: find('購入品', '品名', '商品名', 'item'),
    memo: find('メモ', '備考', 'memo'),
    category: find('カテゴリ', '分類', 'category'),
  };
}

const nameKey = (s) => String(s ?? '').normalize('NFKC').trim().toLowerCase();

/**
 * プレビューと ops を作る。
 * opts: { store, defaultAccountId, accountMap?: Map<institution, accountId>, now }
 */
export function planImport(normRows, { accounts, categories, txs, rules, defaultAccountId, createAccounts = true, createCategories = true }) {
  const ops = [];
  const accByName = new Map(accounts.map((a) => [nameKey(a.name), a]));
  const newAccounts = [];
  const getAccount = (inst) => {
    if (!inst) return defaultAccountId;
    const k = nameKey(inst);
    const hit = accByName.get(k);
    if (hit) return hit.id;
    if (!createAccounts) return defaultAccountId;
    const a = normalizeAccount({ id: newId('acc'), name: inst.slice(0, 60), type: /カード/.test(inst) ? 'credit_card' : /証券/.test(inst) ? 'securities' : /pay|ペイ|edy|suica|nanaco|waon/i.test(inst) ? 'emoney' : 'bank', order: accounts.length + newAccounts.length });
    accByName.set(k, a);
    newAccounts.push(a);
    ops.push({ store: 'accounts', put: a });
    return a.id;
  };

  const catByKey = new Map();
  for (const c of categories) {
    const parent = c.parentId ? categories.find((p) => p.id === c.parentId) : null;
    catByKey.set(`${c.kind}|${parent ? nameKey(parent.name) : ''}|${nameKey(c.name)}`, c);
    if (!c.parentId) catByKey.set(`${c.kind}|${nameKey(c.name)}|`, c);
  }
  const newCategories = [];
  const getCategory = (kind, major, minor) => {
    if (!major || major === '未分類') return null;
    let parent = catByKey.get(`${kind}|${nameKey(major)}|`);
    if (!parent) {
      if (!createCategories) return null;
      parent = { id: newId('cat'), kind, name: major.slice(0, 40), parentId: null, costType: kind === 'expense' ? 'variable' : null, order: 100 + newCategories.length, archived: false };
      catByKey.set(`${kind}|${nameKey(major)}|`, parent);
      newCategories.push(parent);
      ops.push({ store: 'categories', put: parent });
    }
    if (!minor || minor === '未分類') return parent.id;
    const key = `${kind}|${nameKey(major)}|${nameKey(minor)}`;
    let c = catByKey.get(key);
    if (!c) {
      if (!createCategories) return parent.id;
      c = { id: newId('cat'), kind, name: minor.slice(0, 40), parentId: parent.id, costType: parent.costType, order: 100 + newCategories.length, archived: false };
      catByKey.set(key, c);
      newCategories.push(c);
      ops.push({ store: 'categories', put: c });
    }
    return c.id;
  };

  const existingRefs = new Set(txs.map((t) => t.source?.ref).filter(Boolean));
  const fp = (date, amount, accountId, payee) => `${date}|${amount}|${accountId}|${nameKey(payee)}`;
  const existingFp = new Set();
  for (const t of txs) {
    if (t.type === 'transfer') continue;
    existingFp.add(fp(t.date, t.type === 'income' ? t.amount : -t.amount, t.accountId, t.payee));
  }

  const result = { ops, newAccounts, newCategories, added: [], duplicates: [], transfersPaired: 0, transfersUnpaired: 0 };

  // 振替行のペアリング（同日・金額が逆符号・別口座）
  const transferRows = normRows.filter((r) => r.transfer);
  const used = new Set();
  const pairs = [];
  for (let i = 0; i < transferRows.length; i++) {
    if (used.has(i)) continue;
    const a = transferRows[i];
    for (let j = i + 1; j < transferRows.length; j++) {
      if (used.has(j)) continue;
      const b = transferRows[j];
      if (b.date === a.date && b.amount === -a.amount && b.institution !== a.institution) {
        used.add(i); used.add(j);
        pairs.push(a.amount < 0 ? [a, b] : [b, a]);
        break;
      }
    }
  }
  let unknownAcc = null;
  const getUnknown = () => {
    if (unknownAcc) return unknownAcc;
    const hit = accByName.get(nameKey('振替先未設定'));
    if (hit) return (unknownAcc = hit.id);
    const a = normalizeAccount({ id: newId('acc'), name: '振替先未設定', type: 'other_asset', includeInNetWorth: false, note: 'CSV 取込で振替の相手口座が分からなかった取引の仮の口座です。', order: 999 });
    accByName.set(nameKey(a.name), a);
    newAccounts.push(a);
    ops.push({ store: 'accounts', put: a });
    return (unknownAcc = a.id);
  };

  const pushTx = (tx, row) => {
    if (tx.source.ref && existingRefs.has(tx.source.ref)) { result.duplicates.push({ row, reason: '取込済み（同じID）' }); return; }
    if (!tx.source.ref && tx.type !== 'transfer') {
      const k = fp(tx.date, tx.type === 'income' ? tx.amount : -tx.amount, tx.accountId, tx.payee);
      if (existingFp.has(k)) { result.duplicates.push({ row, reason: '同じ日付・金額・口座・内容の取引あり' }); return; }
      existingFp.add(k);
    }
    if (tx.source.ref) existingRefs.add(tx.source.ref);
    ops.push({ store: 'transactions', put: tx });
    result.added.push(tx);
  };

  const base = (row) => ({ id: newId('tx'), date: row.date, payee: row.payee.slice(0, 200), item: (row.item ?? '').slice(0, 200), memo: row.memo.slice(0, 2000), paymentMethod: '', excluded: row.excluded, tags: [] });

  for (const [out, inn] of pairs) {
    const ref = out.extId && inn.extId ? `${out.extId}+${inn.extId}` : out.extId;
    pushTx({ ...base(out), type: 'transfer', amount: -out.amount, categoryId: null, accountId: getAccount(out.institution), toAccountId: getAccount(inn.institution), excluded: false, source: { kind: 'csv', ref } }, out);
    result.transfersPaired += 1;
  }
  transferRows.forEach((row, i) => {
    if (used.has(i)) return;
    const acc = getAccount(row.institution);
    const other = getUnknown();
    const from = row.amount < 0 ? acc : other;
    const to = row.amount < 0 ? other : acc;
    if (from === to) return;
    pushTx({ ...base(row), type: 'transfer', amount: Math.abs(row.amount), categoryId: null, accountId: from, toAccountId: to, excluded: false, source: { kind: 'csv', ref: row.extId } }, row);
    result.transfersUnpaired += 1;
  });

  for (let row of normRows) {
    if (row.transfer) continue;
    const accountId = getAccount(row.institution);
    // 金額の符号で収入/支出を決める。支出カテゴリでのプラスは返金として「支出のマイナス」で記録（支出を減らす）。
    let type = row.amount > 0 ? 'income' : 'expense';
    let amount = Math.abs(row.amount);
    let categoryId = null;
    if (row.major) {
      // MF の収入は「大項目=収入 / 中項目=給与」形式。MoneyPilot の収入大分類（給与・一時所得…）に合わせる
      if (row.amount > 0 && row.major === '収入' && row.minor && row.minor !== '未分類') row = { ...row, major: row.minor, minor: '' };
      const asExpense = getCategoryIfExists(categories, newCategories, 'expense', row.major);
      if (asExpense && row.amount > 0) { type = 'expense'; amount = -row.amount; }
      categoryId = getCategory(type, row.major, row.minor);
    }
    if (!categoryId) {
      const s = suggestCategory(row.payee, { rules, txs, type, item: row.item });
      categoryId = s?.categoryId ?? null;
    }
    pushTx({ ...base(row), type, amount, categoryId, accountId, toAccountId: null, source: { kind: 'csv', ref: row.extId } }, row);
  }
  return result;
}

function getCategoryIfExists(categories, newCategories, kind, major) {
  const k = nameKey(major);
  return [...categories, ...newCategories].find((c) => c.kind === kind && !c.parentId && nameKey(c.name) === k);
}
