// 購入品名（取引の item。v0.11.0）
import test from 'node:test';
import assert from 'node:assert/strict';
import { itemCandidates, payeeCandidates, suggestCategory, itemTokens } from '../../js/core/suggest.js';
import { validateRecord } from '../../js/core/schema.js';
import { txFromTemplate } from '../../js/core/recurring.js';
import { genericRows, guessMapping, planImport } from '../../js/core/importer.js';

const base = { id: 'a', date: '2026-01-01', type: 'expense', amount: 100, accountId: 'b' };

test('購入品名: 検証（任意・200 文字まで。item がない既存データもそのまま通る）', () => {
  assert.deepEqual(validateRecord('transactions', base), []);
  assert.deepEqual(validateRecord('transactions', { ...base, item: '牛乳' }), []);
  assert.ok(validateRecord('transactions', { ...base, item: 'x'.repeat(201) }).length);
  assert.ok(validateRecord('transactions', { ...base, item: 3 }).length);
});

test('購入品名: 候補は利用回数順・表記ゆれをまとめ、店舗を指定するとその店舗の購入品だけ', () => {
  const txs = [
    { payee: 'スーパーA', item: '牛乳', date: '2026-01-01' },
    { payee: 'スーパーA', item: '牛乳 ', date: '2026-01-02' },
    { payee: 'スーパーA', item: 'パン', date: '2026-01-03' },
    { payee: '本屋', item: '文庫本', date: '2026-01-04' },
    { payee: '本屋', item: '', date: '2026-01-05' },
  ];
  assert.deepEqual(itemCandidates(txs, ''), ['牛乳 ', '文庫本', 'パン']); // 同数なら最近使った順
  assert.deepEqual(itemCandidates(txs, '', 8, { payee: '本屋' }), ['文庫本']);
  assert.deepEqual(itemCandidates(txs, 'パ'), ['パン']);
  assert.deepEqual(payeeCandidates(txs, ''), ['スーパーA', '本屋']); // 店舗名の候補は従来どおり
});

test('購入品名: 定期取引・お気に入りから作る取引に引き継ぐ（振替には付けない）', () => {
  const tpl = { type: 'expense', amount: 500, categoryId: 'c', accountId: 'a1', payee: 'ジム', item: '月会費', memo: '' };
  assert.equal(txFromTemplate(tpl, '2026-01-01').item, '月会費');
  assert.equal(txFromTemplate({ ...tpl, type: 'transfer', toAccountId: 'a2' }, '2026-01-01').item, '');
  assert.equal(txFromTemplate({ ...tpl, item: undefined }, '2026-01-01').item, ''); // 旧テンプレート
});

test('購入品名: 汎用 CSV の「購入品名」列を取り込む（MoneyPilot の CSV 出力の末尾列）', () => {
  const rows = [
    ['日付', '金額', '店舗・取引先', 'メモ', '購入品名'],
    ['2026/01/05', '980', 'スーパーA', '', '牛乳・パン'],
  ];
  const map = guessMapping(rows[0]);
  assert.equal(map.item, 4);
  const { rows: norm } = genericRows(rows, map);
  assert.equal(norm[0].item, '牛乳・パン');
  assert.equal(norm[0].payee, 'スーパーA');
  const plan = planImport(norm, { accounts: [{ id: 'acc1', name: '財布', type: 'cash' }], categories: [], txs: [], rules: [], defaultAccountId: 'acc1' });
  assert.equal(plan.added[0].item, '牛乳・パン');
  assert.equal(guessMapping(['日付', '金額', '内容']).item, -1);
});

test('購入品名からのカテゴリ推定: 購入品の例があれば店舗名より優先、なければ従来どおり店舗名', () => {
  const txs = [
    { type: 'expense', payee: 'ドラッグストアA', item: '洗剤', categoryId: 'daily', accountId: 'a1', date: '2026-01-01' },
    { type: 'expense', payee: 'ドラッグストアA', item: 'ティッシュ', categoryId: 'daily', accountId: 'a1', date: '2026-01-02' },
    { type: 'expense', payee: 'スーパーB', item: '牛乳', categoryId: 'food', accountId: 'a1', date: '2026-01-03' },
    { type: 'expense', payee: 'ドラッグストアA', item: '目薬', categoryId: 'medical', accountId: 'a1', date: '2026-01-04' },
    { type: 'expense', payee: 'コンビニC', item: '目薬', categoryId: 'daily', accountId: 'a1', date: '2026-01-05' },
    { type: 'income', payee: 'フリマ', item: '牛乳', categoryId: 'inother', accountId: 'a1', date: '2026-01-06' },
  ];
  const rules = [{ pattern: 'ドラッグストア', categoryId: 'daily', active: true }];
  // 店舗名だけなら従来どおり（ルール → 過去の取引）
  assert.equal(suggestCategory('ドラッグストアA', { txs, rules }).categoryId, 'daily');
  assert.equal(suggestCategory('ドラッグストアA', { txs }).categoryId, 'daily');
  // 購入品名の例があれば優先（別の店舗の例でもよい）
  const s = suggestCategory('ドラッグストアA', { txs, rules, item: '牛乳' });
  assert.equal(s.categoryId, 'food');
  assert.match(s.reason, /購入品「牛乳」/);
  // 同じ店舗・同じ購入品の取引があればそちらを優先（目薬: ドラッグストアA では医療、コンビニC では日用品）
  assert.equal(suggestCategory('ドラッグストアA', { txs, item: '目薬' }).categoryId, 'medical');
  assert.match(suggestCategory('ドラッグストアA', { txs, item: '目薬' }).reason, /同じ店舗/);
  assert.equal(suggestCategory('コンビニC', { txs, item: '目薬' }).categoryId, 'daily');
  // 「牛乳・食パン」は品目ごとに照合して「牛乳」に一致。表記ゆれ（全角・半角）も同じ扱い
  assert.equal(suggestCategory('スーパーD', { txs, item: '牛乳・食パン' }).categoryId, 'food');
  assert.equal(suggestCategory('', { txs, item: 'ﾃｨｯｼｭ' }).categoryId, 'daily');
  // 種別が違う取引（収入の「牛乳」）は使わない
  assert.equal(suggestCategory('', { txs, type: 'income', item: '牛乳' }).categoryId, 'inother');
  // 購入品名の例がなければ店舗名で推定
  assert.equal(suggestCategory('ドラッグストアA', { txs, rules, item: 'はじめての品' }).categoryId, 'daily');
  assert.equal(suggestCategory('', { txs, item: 'はじめての品' }), null);
  assert.deepEqual(itemTokens('牛乳・食パン、卵 / バター'), ['牛乳', '食パン', '卵', 'バタ']); // 「ー」は表記ゆれとして除く（店舗名と同じ）
});
