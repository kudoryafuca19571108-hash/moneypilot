import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../../js/core/store.js';
import { MemoryBackend } from '../../js/core/db.js';
import { parseCSV, toCSV, decodeText } from '../../js/core/csv.js';
import { detectFormat, mfRows, planImport, genericRows, guessMapping } from '../../js/core/importer.js';
import { buildBackup, validateBackup, encryptBackup, decryptBackup } from '../../js/core/backup.js';
import { summarize } from '../../js/core/ledger.js';

async function newStore() {
  const s = new Store(new MemoryBackend());
  await s.init();
  return s;
}

test('初回起動で既定データ、commit と元に戻す', async () => {
  const s = await newStore();
  assert.ok(s.list('categories').length > 50);
  assert.equal(s.list('accounts').length, 2);
  const tx = { id: 'tx_1', date: '2026-12-01', type: 'expense', amount: 500, accountId: 'acc_cash', categoryId: 'cat_e_food_0' };
  await s.commit([{ store: 'transactions', put: tx }], { label: '追加' });
  assert.equal(s.list('transactions').length, 1);
  await s.commit([{ store: 'transactions', put: { ...s.get('transactions', 'tx_1'), amount: 700 } }], { label: '編集' });
  assert.equal(s.get('transactions', 'tx_1').amount, 700);
  await s.undo();
  assert.equal(s.get('transactions', 'tx_1').amount, 500);
  await s.commit([{ store: 'transactions', del: 'tx_1' }], { label: '削除' });
  assert.equal(s.list('transactions').length, 0);
  await s.undo();
  assert.equal(s.get('transactions', 'tx_1').amount, 500);
  await s.undo();
  assert.equal(s.list('transactions').length, 0);
});

test('不正なレコードは保存されず、保存失敗時はメモリも変わらない', async () => {
  const s = await newStore();
  await assert.rejects(s.commit([{ store: 'transactions', put: { id: 'x', date: '2026-13-01', type: 'expense', amount: 1, accountId: 'acc_cash' } }]));
  s.backend.failNext = true;
  await assert.rejects(s.commit([{ store: 'transactions', put: { id: 'x', date: '2026-12-01', type: 'expense', amount: 1, accountId: 'acc_cash' } }]));
  assert.equal(s.list('transactions').length, 0);
});

test('再読み込みでデータが残る（同じバックエンド）', async () => {
  const be = new MemoryBackend();
  const s = new Store(be);
  await s.init();
  await s.commit([{ store: 'transactions', put: { id: 'tx_a', date: '2026-12-01', type: 'income', amount: 1000, accountId: 'acc_bank' } }]);
  await s.updateSettings({ theme: 'dark' });
  const s2 = new Store(be);
  await s2.init();
  assert.equal(s2.list('transactions').length, 1);
  assert.equal(s2.settings.theme, 'dark');
  assert.equal(s2.list('accounts').length, 2); // 再シードしない
});

test('バックアップ → 復元の往復で同一データ、改ざん・不正形式は拒否', async () => {
  const s = await newStore();
  await s.commit([{ store: 'transactions', put: { id: 'tx_a', date: '2026-12-01', type: 'expense', amount: 1234, accountId: 'acc_bank', categoryId: 'cat_e_food_0', payee: '<img src=x onerror=alert(1)>' } }]);
  const b = buildBackup(s.dump());
  const json = JSON.stringify(b);
  const { data, summary } = validateBackup(JSON.parse(json));
  assert.equal(summary.transactions, 1);
  const s2 = await newStore();
  await s2.replaceAll(data);
  assert.deepEqual(s2.list('transactions'), s.list('transactions'));
  assert.equal(s2.list('categories').length, s.list('categories').length);

  const bad = JSON.parse(json);
  bad.data.transactions[0].amount = 1.5;
  assert.throws(() => validateBackup(bad), /内容に問題/);
  const bad2 = JSON.parse(json);
  bad2.data.transactions[0].accountId = 'nope';
  assert.throws(() => validateBackup(bad2), /口座が存在しません/);
  assert.throws(() => validateBackup({ format: 'other' }), /バックアップファイルではありません/);
  const future = JSON.parse(json);
  future.schemaVersion = 999;
  assert.throws(() => validateBackup(future), /より新しいバージョン/);
  const extraMeta = JSON.parse(json);
  extraMeta.data.meta.evil = 'x';
  assert.equal(validateBackup(extraMeta).data.meta.evil, undefined);
});

test('暗号化バックアップ', async () => {
  const obj = { format: 'moneypilot-backup', exportedAt: 'x', data: { a: 1 } };
  const enc = await encryptBackup(obj, 'correct horse', { iterations: 100000 });
  assert.ok(!JSON.stringify(enc).includes('"a":1'));
  assert.deepEqual(await decryptBackup(enc, 'correct horse'), obj);
  await assert.rejects(decryptBackup(enc, 'wrong password'), /パスワードが違う/);
  await assert.rejects(encryptBackup(obj, 'short'), /8 文字以上/);
});

test('CSV パースと出力（クォート・改行・数式無害化）', () => {
  const rows = parseCSV('a,b,c\r\n"x,1","he said ""hi""","multi\nline"\r\n\r\n');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['x,1', 'he said "hi"', 'multi\nline']]);
  const out = toCSV([['=SUM(A1)', -100, 'a"b']]);
  assert.equal(out, `'=SUM(A1),-100,"a""b"`);
});

test('Shift_JIS 自動判定', () => {
  // 「日付」を Shift_JIS で
  const sjis = new Uint8Array([0x93, 0xfa, 0x95, 0x74]);
  assert.equal(decodeText(sjis), '日付');
  assert.equal(decodeText(new TextEncoder().encode('日付')), '日付');
});

const MF_CSV = [
  '"計算対象","日付","内容","金額（円）","保有金融機関","大項目","中項目","メモ","振替","ID"',
  '"1","2026/11/30","ライフ","-3,280","三井住友カード","食費","食料品","","0","id001"',
  '"1","2026/11/25","給与 カ）サンプル","350000","サンプル銀行","収入","給与","","0","id002"',
  '"1","2026/11/27","カード引落","-45000","サンプル銀行","未分類","未分類","","1","id003"',
  '"1","2026/11/27","カード引落","45000","三井住友カード","未分類","未分類","","1","id004"',
  '"0","2026/11/20","立替","-2000","サンプル銀行","交際費","飲み会","","0","id005"',
  '"1","2026/11/21","返品","1500","三井住友カード","食費","食料品","","0","id006"',
  '"1","2026/11/22","ATM","-10000","サンプル銀行","未分類","未分類","","1","id007"',
].join('\r\n');

test('マネーフォワード CSV: 振替ペアリング・返金・対象外・重複防止', async () => {
  const s = await newStore();
  const rows = parseCSV(MF_CSV);
  assert.equal(detectFormat(rows), 'moneyforward');
  const { rows: norm, errors } = mfRows(rows);
  assert.equal(errors.length, 0);
  const ctx = () => ({ accounts: s.list('accounts'), categories: s.list('categories'), txs: s.list('transactions'), rules: [], defaultAccountId: 'acc_cash' });
  const plan = planImport(norm, ctx());
  assert.equal(plan.transfersPaired, 1);
  assert.equal(plan.transfersUnpaired, 1);
  assert.equal(plan.added.length, 6);
  await s.commit(plan.ops);
  const txs = s.list('transactions');
  const sum = summarize(txs);
  assert.equal(sum.income, 350000);
  assert.equal(sum.expense, 3280 - 1500); // 返金は支出のマイナス、対象外は除く
  const t = txs.find((x) => x.payee === 'カード引落');
  assert.equal(t.type, 'transfer');
  const card = s.list('accounts').find((a) => a.name === '三井住友カード');
  assert.equal(card.type, 'credit_card');
  assert.equal(t.toAccountId, card.id);
  const food = txs.find((x) => x.payee === 'ライフ');
  assert.equal(food.categoryId, 'cat_e_food_0'); // 既定カテゴリに名前で対応付け
  const sal = txs.find((x) => x.type === 'income');
  assert.equal(sal.categoryId, 'cat_i_salary'); // 大項目「収入」/中項目「給与」→ 収入の大分類「給与」
  // 2回目は全件重複
  const plan2 = planImport(mfRows(parseCSV(MF_CSV)).rows, ctx());
  assert.equal(plan2.added.length, 0);
  assert.equal(plan2.duplicates.length, 6);
});

test('汎用 CSV（カード明細）', () => {
  const rows = parseCSV('利用日,利用店名,利用金額\n2026/12/01,コンビニ,580\n2026/12/02,書店,1200\n,合計,1780\n');
  const map = guessMapping(rows[0]);
  assert.equal(map.date, 0);
  assert.equal(map.payee, 1);
  assert.equal(map.amount, 2);
  const { rows: norm } = genericRows(rows, map, { sign: 'expensePositive' });
  assert.equal(norm.length, 2);
  assert.equal(norm[0].amount, -580);
});
