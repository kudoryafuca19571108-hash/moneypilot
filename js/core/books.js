// 帳簿（家計／おこづかい）。どちらの帳簿かは口座の book で決まる（未設定は家計）。
// 家計の収支・予算・レポート・純資産は家計の帳簿だけで計算し、おこづかいの中での使い道は含めない。
// 帳簿をまたぐ振替（家計 → おこづかい など）は、出ていく帳簿では支出、入ってくる帳簿では収入として数える。
// 口座の残高は帳簿に関係なく実際のお金の動き（振替のまま）で計算する（ledger.js の makeBalanceCalculator）。
// ポイントの口座（種別 points）の収入・支出（ポイントの獲得・ポイント払い）は、ほかの口座と同じく収支に含める
// （v0.15.0。v0.14.0 では含めていなかった）。ポイントは資産・純資産には含めない（ledger.js の netWorthFrom）。

export const BOOKS = { household: '家計', allowance: 'おこづかい' };

export const bookOf = (a) => (a && a.book === 'allowance' ? 'allowance' : 'household');

/** ポイントの口座か（schema.js ACCOUNT_TYPES の group 'points' は種別 points だけ） */
export const isPointsAccount = (a) => !!a && a.type === 'points';

/** 口座 ID → 帳簿 */
export function bookIndex(accounts) {
  const m = new Map(accounts.map((a) => [a.id, bookOf(a)]));
  return (id) => m.get(id) ?? 'household';
}

/** 取引がその帳簿の口座に関係するか（一覧の表示用。元の取引のまま扱う） */
export function touchesBook(t, book, of) {
  return of(t.accountId) === book || (t.type === 'transfer' && of(t.toAccountId) === book);
}

/**
 * 帳簿から見た取引（集計用）。
 *  - 帳簿の中の収入・支出・振替: そのまま
 *  - 帳簿から出ていく振替: 支出（categoryId = outCategoryId）
 *  - 帳簿に入ってくる振替: 収入（accountId = 入金先、categoryId = inCategoryId）
 *  - 帳簿に関係しない取引: 含めない
 * 変換したものには crossBook: true を付ける。編集・削除には使わない（元の取引を ID で引く）。
 */
export function bookView(txs, accounts, book, { outCategoryId = null, inCategoryId = null } = {}) {
  const of = bookIndex(accounts);
  const out = [];
  for (const t of txs) {
    const from = of(t.accountId);
    if (t.type !== 'transfer') {
      if (from === book) out.push(t);
      continue;
    }
    const to = of(t.toAccountId);
    if (from === book && to === book) out.push(t);
    else if (from === book) out.push({ ...t, type: 'expense', toAccountId: null, categoryId: outCategoryId, crossBook: true });
    else if (to === book) out.push({ ...t, type: 'income', accountId: t.toAccountId, toAccountId: null, categoryId: inCategoryId, crossBook: true });
  }
  return out;
}
