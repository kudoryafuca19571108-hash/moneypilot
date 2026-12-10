// おこづかい（帳簿の分離）と保険（契約メモ・添付・定期取引連携）。架空データのみ。
import test from 'node:test';
import assert from 'node:assert/strict';
import { bookView, bookOf, touchesBook, bookIndex } from '../../js/core/books.js';
import { summarize, netWorthAt, makeBalanceCalculator, byCategory } from '../../js/core/ledger.js';
import { annualPremium, annualPremiumTotal, insuranceRecurring, canLinkRecurring } from '../../js/core/insurance.js';
import { validateRecord, migrateData, DATA_SCHEMA_VERSION, STORES, normalizeAccount } from '../../js/core/schema.js';
import { Store } from '../../js/core/store.js';
import { MemoryBackend } from '../../js/core/db.js';
import { buildBackup, validateBackup } from '../../js/core/backup.js';
import { generateDue } from '../../js/core/recurring.js';

const acc = (id, book, extra = {}) => normalizeAccount({ id, name: id, type: 'cash', book, ...extra });
const ACCS = [acc('bank', undefined, { type: 'bank', openingBalance: 100000 }), acc('wallet', 'household'), acc('kozukai', 'allowance', { includeInNetWorth: false })];
const tx = (id, date, type, amount, accountId, extra = {}) => ({ id, date, type, amount, accountId, toAccountId: null, categoryId: null, ...extra });
const TXS = [
  tx('t1', '2026-12-01', 'income', 300000, 'bank', { categoryId: 'cat_i_salary_0' }),
  tx('t2', '2026-12-02', 'expense', 5000, 'wallet', { categoryId: 'cat_e_food_0' }),
  tx('t3', '2026-12-03', 'transfer', 30000, 'bank', { toAccountId: 'kozukai' }), // 家計 → おこづかい
  tx('t4', '2026-12-04', 'expense', 1200, 'kozukai', { categoryId: 'cat_e_hobby_2' }), // おこづかいの中の使い道
  tx('t5', '2026-12-05', 'transfer', 10000, 'bank', { toAccountId: 'wallet' }), // 家計の中の振替
  tx('t6', '2026-12-06', 'transfer', 2000, 'kozukai', { toAccountId: 'bank' }), // おこづかい → 家計（戻す）
];

test('帳簿: 口座の book で判定（未設定は家計）', () => {
  assert.equal(bookOf({}), 'household');
  assert.equal(bookOf({ book: 'allowance' }), 'allowance');
  assert.equal(normalizeAccount({ id: 'a', name: 'a', type: 'cash' }).book, 'household');
  assert.equal(normalizeAccount({ id: 'a', name: 'a', type: 'cash', book: 'allowance' }).book, 'allowance');
  assert.ok(validateRecord('accounts', { ...ACCS[0], book: 'x' }).length);
  assert.deepEqual(validateRecord('accounts', { ...ACCS[0], book: undefined }), []); // v0.9.0 以前の口座
  const of = bookIndex(ACCS);
  assert.ok(touchesBook(TXS[2], 'allowance', of) && touchesBook(TXS[2], 'household', of));
  assert.ok(!touchesBook(TXS[3], 'household', of));
});

test('帳簿: 家計から見ると、おこづかいへ渡した額は支出、おこづかいの中の使い道は含めない', () => {
  const hh = bookView(TXS, ACCS, 'household', { outCategoryId: 'cat_e_allowance', inCategoryId: 'cat_i_inother' });
  assert.deepEqual(hh.map((t) => t.id), ['t1', 't2', 't3', 't5', 't6']);
  const t3 = hh.find((t) => t.id === 't3');
  assert.equal(t3.type, 'expense');
  assert.equal(t3.categoryId, 'cat_e_allowance');
  assert.equal(t3.accountId, 'bank');
  assert.ok(t3.crossBook);
  assert.equal(hh.find((t) => t.id === 't6').type, 'income');
  assert.equal(hh.find((t) => t.id === 't6').accountId, 'bank');
  assert.equal(hh.find((t) => t.id === 't5').type, 'transfer');
  const s = summarize(hh);
  assert.deepEqual([s.income, s.expense, s.balance], [302000, 35000, 267000]);
  assert.equal(byCategory(hh, [{ id: 'cat_e_allowance', kind: 'expense', name: 'おこづかい', parentId: null }]).find((c) => c.categoryId === 'cat_e_allowance').amount, 30000);
  // 元の取引は変更しない
  assert.equal(TXS[2].type, 'transfer');
});

test('帳簿: おこづかいから見ると、受け取りは収入・使い道は支出・家計へ戻した額は支出', () => {
  const al = bookView(TXS, ACCS, 'allowance', { inCategoryId: 'cat_i_inother_1' });
  assert.deepEqual(al.map((t) => [t.id, t.type]), [['t3', 'income'], ['t4', 'expense'], ['t6', 'expense']]);
  assert.equal(al[0].accountId, 'kozukai');
  assert.equal(al[0].categoryId, 'cat_i_inother_1');
  const s = summarize(al);
  assert.deepEqual([s.income, s.expense], [30000, 3200]);
});

test('帳簿: 残高は実際のお金の動きで計算し、おこづかいの口座は純資産に含めない', () => {
  const calc = makeBalanceCalculator(ACCS, TXS, []);
  assert.equal(calc.balanceAt('kozukai', '2026-12-31'), 30000 - 1200 - 2000);
  assert.equal(calc.balanceAt('bank', '2026-12-31'), 100000 + 300000 - 30000 - 10000 + 2000);
  assert.equal(calc.balanceAt('wallet', '2026-12-31'), -5000 + 10000);
  const nw = netWorthAt(ACCS, TXS, [], '2026-12-31');
  assert.equal(nw.net, 362000 + 5000); // 家計の口座だけ
  // 「純資産に含める」がオンでも、おこづかいの口座は含めない
  const nw2 = netWorthAt([...ACCS.slice(0, 2), { ...ACCS[2], includeInNetWorth: true }], TXS, [], '2026-12-31');
  assert.equal(nw2.net, nw.net);
});

const INS = { id: 'ins_1', name: 'テスト医療保険', company: 'テスト生命', kind: 'medical', cycle: 'month', status: 'active', premium: 3000, payDay: 27, payMonth: null, accountId: 'bank', categoryId: 'cat_e_insurance_1', recurringId: null, startDate: '2020-04-01', endDate: '', policyNo: 'T-0001', contractor: '契約者テスト', insured: '被保険者テスト', beneficiary: '', coverage: '入院日額 5,000 円（架空）', agent: '', memo: '' };

test('保険: 検証と年間保険料', () => {
  assert.deepEqual(validateRecord('insurances', INS), []);
  assert.ok(validateRecord('insurances', { ...INS, kind: 'x' }).length);
  assert.ok(validateRecord('insurances', { ...INS, premium: -1 }).length);
  assert.ok(validateRecord('insurances', { ...INS, payDay: 32 }).length);
  assert.ok(validateRecord('insurances', { ...INS, name: '' }).length);
  assert.equal(annualPremium(INS), 36000);
  assert.equal(annualPremium({ ...INS, cycle: 'half' }), 6000);
  assert.equal(annualPremium({ ...INS, cycle: 'year' }), 3000);
  assert.equal(annualPremium({ ...INS, cycle: 'once' }), 0);
  assert.equal(annualPremiumTotal([INS, { ...INS, id: 'b', cycle: 'year', premium: 50000 }, { ...INS, id: 'c', status: 'ended' }]), 86000);
});

test('保険: 保険料の定期取引（明日以降から、支払日を変えなければ次回日を引き継ぐ）', () => {
  assert.ok(canLinkRecurring(INS));
  assert.ok(!canLinkRecurring({ ...INS, cycle: 'once' }));
  assert.ok(!canLinkRecurring({ ...INS, accountId: null }));
  assert.ok(!canLinkRecurring({ ...INS, cycle: 'year', payMonth: null }));
  const id = (p) => `${p}_new`;
  const r = insuranceRecurring(INS, null, '2026-12-27', id);
  assert.equal(r.id, 'rec_new');
  assert.equal(r.nextDate, '2027-01-27'); // 当日分はさかのぼらない
  assert.equal(r.template.amount, 3000);
  assert.equal(r.template.categoryId, 'cat_e_insurance_1');
  assert.equal(r.insuranceId, 'ins_1');
  assert.deepEqual(validateRecord('recurring', r), []);
  // 保険料だけ変えた → 次回日はそのまま
  const r2 = insuranceRecurring({ ...INS, premium: 3500 }, { ...r, nextDate: '2027-02-27' }, '2027-01-28', id);
  assert.equal(r2.id, 'rec_new');
  assert.equal(r2.nextDate, '2027-02-27');
  assert.equal(r2.template.amount, 3500);
  // 年払い 3/5
  assert.equal(insuranceRecurring({ ...INS, cycle: 'year', payMonth: 3, payDay: 5 }, null, '2026-12-10', id).nextDate, '2027-03-05');
  // 半年払い 6 月・12 月
  const h = insuranceRecurring({ ...INS, cycle: 'half', payMonth: 6, payDay: 15 }, null, '2026-12-10', id);
  assert.equal(h.nextDate, '2026-12-15');
  const { ops } = generateDue([h], [], '2027-06-30');
  assert.deepEqual(ops.filter((o) => o.store === 'transactions').map((o) => o.put.date), ['2026-12-15', '2027-06-15']);
  // 解約・満期 → 停止
  assert.equal(insuranceRecurring({ ...INS, status: 'ended' }, r, '2027-01-01', id).active, false);
});

test('保険: 添付の検証、スキーマ 2 → 3 の移行、バックアップの往復と参照整合性', async () => {
  assert.ok(DATA_SCHEMA_VERSION >= 3);
  assert.ok(STORES.includes('insurances'));
  const file = { id: 'att_1', ownerType: 'insurance', ownerId: 'ins_1', name: 'scan.jpg', mime: 'image/jpeg', size: 3, data: 'AAEC' };
  assert.deepEqual(validateRecord('attachments', file), []);
  assert.ok(validateRecord('attachments', { ...file, mime: 'text/html' }).length);
  assert.ok(validateRecord('attachments', { ...file, data: '<script>' }).length);
  assert.ok(validateRecord('attachments', { ...file, ownerType: 'x' }).length);
  assert.deepEqual(migrateData({ accounts: [], payslips: [] }, 2).insurances, []);

  const s = await new Store(new MemoryBackend()).init();
  const bank = s.list('accounts')[0].id;
  await s.commit([{ store: 'insurances', put: { ...INS, accountId: bank } }, { store: 'attachments', put: file }], { label: 't' });
  const old = buildBackup(s.dump());
  old.schemaVersion = 2;
  delete old.data.insurances;
  delete old.data.attachments;
  assert.deepEqual(validateBackup(JSON.parse(JSON.stringify(old))).data.insurances, []);
  const b = validateBackup(JSON.parse(JSON.stringify(buildBackup(s.dump()))));
  assert.equal(b.data.insurances[0].coverage, INS.coverage);
  assert.equal(b.data.attachments[0].data, 'AAEC');
  const bad = buildBackup(s.dump());
  bad.data.insurances = [];
  assert.throws(() => validateBackup(JSON.parse(JSON.stringify(bad))), /保険が存在しません/);
  // 新しいスキーマのバックアップは古い版では読まない
  const newer = buildBackup(s.dump());
  newer.schemaVersion = DATA_SCHEMA_VERSION + 1;
  assert.throws(() => validateBackup(newer), /より新しいバージョン/);
});
