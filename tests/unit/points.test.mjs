// ポイント（v0.13.0）: 資産・純資産に含めない別枠、残高修正の後に入力した同じ日の取引の反映
import test from 'node:test';
import assert from 'node:assert/strict';
import { netWorthFrom, netWorthAt, makeBalanceCalculator } from '../../js/core/ledger.js';
import { normalizeAccount, ACCOUNT_TYPES } from '../../js/core/schema.js';

const acc = (id, type, extra = {}) => normalizeAccount({ id, name: id, type, openingBalance: 0, openingDate: '2026-01-01', ...extra });

test('ポイント: 総資産・純資産に含めず、合計は points に返す（「集計に含める」の設定によらない）', () => {
  assert.equal(ACCOUNT_TYPES.points.group, 'points');
  const accounts = [acc('bank', 'bank'), acc('pt', 'points'), acc('pt2', 'points', { includeInNetWorth: false }), acc('card', 'credit_card')];
  const bal = { bank: 100000, pt: 1200, pt2: 300, card: -5000 };
  const r = netWorthFrom(accounts, (id) => bal[id]);
  assert.equal(r.assets, 100000);
  assert.equal(r.liabilities, 5000);
  assert.equal(r.net, 95000);
  assert.equal(r.points, 1500);
  assert.equal(r.groups.other, 0);
  // ポイントで支払っても純資産は変わらない（ポイント残高だけ減る）
  const txs = [{ id: 't1', type: 'expense', amount: 500, accountId: 'pt', date: '2026-02-01' }];
  const pts = [acc('pt', 'points', { openingBalance: 1200 })];
  assert.equal(netWorthAt(pts, txs, [], '2026-02-01').net, 0);
  assert.equal(netWorthAt(pts, txs, [], '2026-02-01').points, 700);
});

test('残高修正: 同じ日の取引のうち修正より後に入力したものは修正後の残高に反映（評価額の口座・時刻のない記録は従来どおり）', () => {
  const D = '2026-03-10';
  const val = { id: 'v1', accountId: 'pt', date: D, value: 5000, createdAt: '2026-03-10T03:00:00.000Z', updatedAt: '2026-03-10T03:00:00.000Z' };
  const txs = [
    { id: 'a', type: 'expense', amount: 100, accountId: 'pt', date: D, createdAt: '2026-03-10T01:00:00.000Z' }, // 修正の前に入力 → 修正に含まれる
    { id: 'b', type: 'expense', amount: 200, accountId: 'pt', date: D, createdAt: '2026-03-10T05:00:00.000Z' }, // 修正の後に入力 → 減らす
    { id: 'c', type: 'income', amount: 50, accountId: 'pt', date: '2026-03-11', createdAt: '2026-03-11T00:00:00.000Z' },
    { id: 'd', type: 'expense', amount: 70, accountId: 'pt', date: '2026-03-09', createdAt: '2026-03-12T00:00:00.000Z' }, // 前日の取引 → 修正に含まれる
  ];
  const flow = makeBalanceCalculator([acc('pt', 'points')], txs, [val]);
  assert.equal(flow.balanceAt('pt', D), 4800);
  assert.equal(flow.balanceAt('pt', '2026-03-11'), 4850);
  assert.equal(flow.balanceAt('pt', '2026-03-09'), -70); // 修正より前の日は取引から計算（開始残高 0）
  // 評価額の口座（株式など）は「その日の終了時点」のまま
  const snap = makeBalanceCalculator([acc('pt', 'stock_jp', { valuation: 'snapshot' })], txs, [val]);
  assert.equal(snap.balanceAt('pt', D), 5000);
  // 時刻のない記録（古いデータ）は従来どおり
  const old = makeBalanceCalculator([acc('pt', 'points')], txs.map(({ createdAt, ...t }) => t), [{ ...val, createdAt: undefined, updatedAt: undefined }]);
  assert.equal(old.balanceAt('pt', D), 5000);
  // 振替で入ってくる側も同じ
  const tr = [{ id: 'e', type: 'transfer', amount: 300, accountId: 'bank', toAccountId: 'pt', date: D, createdAt: '2026-03-10T04:00:00.000Z' }];
  assert.equal(makeBalanceCalculator([acc('bank', 'bank'), acc('pt', 'points')], tr, [val]).balanceAt('pt', D), 5300);
});

test('ポイント併用: 2 件の取引（支払元 = 総額 − ポイント、ポイントの口座 = ポイント）で残高・収支が合う', async () => {
  const { buildSplit, splitParts, splitError, pairPartner } = await import('../../js/core/split.js');
  const { summarize } = await import('../../js/core/ledger.js');
  const accounts = [acc('wallet', 'cash', { openingBalance: 5000 }), acc('pt', 'points', { openingBalance: 1000 }), acc('apt', 'points', { book: 'allowance' })];
  const of = (id) => accounts.find((a) => a.id === id);
  const base = { id: 'm1', date: '2026-05-01', type: 'expense', amount: 1000, accountId: 'wallet', categoryId: 'food', payee: 'スーパー', item: '牛乳', memo: '', paymentMethod: '現金', excluded: false, recurringId: 'rec1' };
  const [main, pt] = buildSplit(base, { points: 300, pointsAccountId: 'pt', pointsId: 'p1', pairId: 'pair_1' });
  assert.deepEqual([main.id, main.accountId, main.amount, main.pairId], ['m1', 'wallet', 700, 'pair_1']);
  assert.deepEqual([pt.id, pt.accountId, pt.amount, pt.pairId, pt.paymentMethod, pt.payee, pt.item, pt.categoryId], ['p1', 'pt', 300, 'pair_1', 'ポイント', 'スーパー', '牛乳', 'food']);
  assert.equal(pt.recurringId, undefined); // 定期取引の記録は支払元の 1 件だけ
  const txs = [main, pt];
  const calc = makeBalanceCalculator(accounts, txs, []);
  assert.equal(calc.balanceAt('wallet', '2026-05-31'), 4300);
  assert.equal(calc.balanceAt('pt', '2026-05-31'), 700);
  assert.equal(summarize(txs).expense, 1000); // 収支には総額（ポイント分も含む）
  assert.equal(pairPartner(main, txs).id, 'p1');
  assert.deepEqual(Object.fromEntries(Object.entries(splitParts(pt, txs, of)).map(([k, v]) => [k, v.id])), { main: 'm1', points: 'p1' });
  assert.equal(splitParts({ ...main, pairId: 'none' }, txs, of), null);
  // 入力チェック
  const W = of('wallet');
  const P = of('pt');
  assert.equal(splitError({ total: 1000, points: 300, mainAccount: W, pointsAccount: P }), null);
  assert.match(splitError({ total: 1000, points: 1000, mainAccount: W, pointsAccount: P }), /少なく/);
  assert.match(splitError({ total: 1000, points: 0, mainAccount: W, pointsAccount: P }), /使ったポイント/);
  assert.match(splitError({ total: 1000, points: 300, mainAccount: P, pointsAccount: P }), /ポイント以外/);
  assert.match(splitError({ total: 1000, points: 300, mainAccount: W, pointsAccount: of('apt') }), /同じ帳簿/);
  assert.match(splitError({ total: 1000, points: 300, mainAccount: W, pointsAccount: W }), /ポイントの口座/);
});

test('ポイント: v0.15.0 からポイントの口座の収入・支出は家計の収支に含める（資産・純資産には含めない）', async () => {
  const { bookView } = await import('../../js/core/books.js');
  const { summarize } = await import('../../js/core/ledger.js');
  const accounts = [acc('wallet', 'cash'), acc('pt', 'points')];
  const txs = [
    { id: 'e1', type: 'expense', amount: 1000, accountId: 'wallet', date: '2026-04-01' },
    { id: 'e2', type: 'expense', amount: 300, accountId: 'pt', date: '2026-04-02' },
    { id: 'i1', type: 'income', amount: 120, accountId: 'pt', date: '2026-04-03' },
  ];
  const s = summarize(bookView(txs, accounts, 'household'));
  assert.equal(s.expense, 1300);
  assert.equal(s.income, 120);
});
