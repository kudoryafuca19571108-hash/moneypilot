import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, formatYen, allocate, formatYenShort } from '../../js/core/money.js';
import { daysInMonth, addMonths, clampDate, parseDateFlexible, isValidDate, addMonthsToDate, ymRange, addDays } from '../../js/core/dates.js';
import { summarize, byCategory, netWorthAt, netWorthSeries, makeBalanceCalculator } from '../../js/core/ledger.js';
import { defaultCategories, normalizeAccount, validateRecord } from '../../js/core/schema.js';
import { advance, firstDate, generateDue, occurrencesInMonth } from '../../js/core/recurring.js';
import { monthBudget, monthlyBudgetReport, yearlyBudgetReport } from '../../js/core/budget.js';
import { simulate } from '../../js/core/forecast.js';
import { suggestCategory, payeeCandidates } from '../../js/core/suggest.js';

test('金額の解析', () => {
  assert.equal(parseAmount('1,234'), 1234);
  assert.equal(parseAmount('¥1,234円'), 1234);
  assert.equal(parseAmount('-1,234'), -1234);
  assert.equal(parseAmount('△500'), -500);
  assert.equal(parseAmount('(500)'), -500);
  assert.equal(parseAmount('１２３４'), 1234);
  assert.equal(parseAmount('abc'), null);
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('12.5'), 13);
  assert.equal(formatYen(-1234567), '-¥1,234,567');
  assert.equal(formatYen(1000, { sign: true }), '+¥1,000');
  assert.equal(formatYenShort(12345678), '1,235万');
  assert.equal(formatYenShort(123456789), '1.23億');
});

test('按分は合計が一致する', () => {
  const r = allocate(100, [1, 1, 1]);
  assert.deepEqual(r, [33, 33, 34]);
  assert.equal(r.reduce((a, b) => a + b), 100);
});

test('浮動小数点誤差が出ない（整数円）', () => {
  const txs = Array.from({ length: 1000 }, (_, i) => ({ id: `t${i}`, date: '2026-01-05', type: 'expense', amount: 333, accountId: 'a' }));
  assert.equal(summarize(txs).expense, 333000);
});

test('日付: うるう年・月末・年跨ぎ', () => {
  assert.equal(daysInMonth(2024, 2), 29);
  assert.equal(daysInMonth(2026, 2), 28);
  assert.equal(daysInMonth(2000, 2), 29);
  assert.equal(daysInMonth(1900, 2), 28);
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(addMonths('2026-03', -14), '2025-01');
  assert.equal(clampDate(2026, 2, 31), '2026-02-28');
  assert.equal(addMonthsToDate('2024-01-31', 1), '2024-02-29');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2024-03-01', -1), '2024-02-29');
  assert.equal(parseDateFlexible('2026/1/5'), '2026-01-05');
  assert.equal(parseDateFlexible('2026年12月31日'), '2026-12-31');
  assert.equal(parseDateFlexible('20260229'), null);
  assert.equal(parseDateFlexible('R8.1.5'), '2026-01-05');
  assert.equal(parseDateFlexible('2026/01/05 12:34'), '2026-01-05');
  assert.equal(isValidDate('2026-02-29'), false);
  assert.deepEqual(ymRange('2025-11', '2026-02'), ['2025-11', '2025-12', '2026-01', '2026-02']);
});

const acc = (o) => normalizeAccount({ openingDate: '2026-01-01', ...o });

test('振替・カード引き落としは収支に計上されず、残高だけ動く', () => {
  const accounts = [
    acc({ id: 'bank', name: '銀行', type: 'bank', openingBalance: 500000 }),
    acc({ id: 'card', name: 'カード', type: 'credit_card', openingBalance: 0 }),
    acc({ id: 'sec', name: '証券', type: 'securities', openingBalance: 0, valuation: 'snapshot' }),
  ];
  const txs = [
    { id: '1', date: '2026-01-25', type: 'income', amount: 300000, accountId: 'bank', categoryId: 'x' },
    { id: '2', date: '2026-01-10', type: 'expense', amount: 12000, accountId: 'card', categoryId: 'x' },
    { id: '3', date: '2026-01-15', type: 'expense', amount: 8000, accountId: 'card', categoryId: 'x' },
    { id: '4', date: '2026-02-27', type: 'transfer', amount: 20000, accountId: 'bank', toAccountId: 'card' }, // 引き落とし
    { id: '5', date: '2026-01-26', type: 'transfer', amount: 100000, accountId: 'bank', toAccountId: 'sec' },
    { id: '6', date: '2026-01-20', type: 'expense', amount: 5000, accountId: 'bank', excluded: true },
  ];
  const s = summarize(txs);
  assert.equal(s.income, 300000);
  assert.equal(s.expense, 20000); // 集計対象外 5000 と振替は含まない
  assert.equal(s.balance, 280000);
  const jan = netWorthAt(accounts, txs, [], '2026-01-31');
  assert.equal(jan.liabilities, 20000);
  assert.equal(jan.assets, 500000 + 300000 - 100000 - 5000 + 100000);
  assert.equal(jan.net, 775000);
  const feb = netWorthAt(accounts, txs, [], '2026-02-28');
  assert.equal(feb.liabilities, 0);
  assert.equal(feb.net, 775000); // 引き落としで純資産は変わらない
  // 評価額: 1/31 に 110,000（評価益 10,000）。純資産は増えるが収支は変わらない
  const vals = [{ id: 'v1', accountId: 'sec', date: '2026-01-31', value: 110000 }];
  assert.equal(netWorthAt(accounts, txs, vals, '2026-01-31').net, 785000);
  // 評価日より後の入金は評価額に加算
  const txs2 = [...txs, { id: '7', date: '2026-02-05', type: 'transfer', amount: 50000, accountId: 'bank', toAccountId: 'sec' }];
  const calc = makeBalanceCalculator(accounts, txs2, vals);
  assert.equal(calc.balanceAt('sec', '2026-02-28'), 160000);
  assert.equal(calc.balanceAt('sec', '2026-01-30'), 100000);
  const series = netWorthSeries(accounts, txs, vals, ['2025-12', '2026-01', '2026-02']);
  assert.equal(series[0].net, 0); // 開始日前
  assert.equal(series[1].groups.invest, 110000);
});

test('カテゴリ別集計は大分類にまとめる', () => {
  const cats = defaultCategories('now');
  const txs = [
    { id: '1', date: '2026-01-01', type: 'expense', amount: 1000, accountId: 'a', categoryId: 'cat_e_food_0' },
    { id: '2', date: '2026-01-02', type: 'expense', amount: 2000, accountId: 'a', categoryId: 'cat_e_food_1' },
    { id: '3', date: '2026-01-03', type: 'expense', amount: 500, accountId: 'a', categoryId: 'cat_e_daily' },
    { id: '4', date: '2026-01-03', type: 'expense', amount: -300, accountId: 'a', categoryId: 'cat_e_food_1' }, // 返金
  ];
  const r = byCategory(txs, cats);
  assert.equal(r[0].name, '食費');
  assert.equal(r[0].amount, 2700);
  assert.equal(r[1].amount, 500);
});

test('定期取引: 月末日指定・うるう年・二重生成防止', () => {
  const rec = { id: 'r1', name: '家賃', active: true, autoPost: true, frequency: 'monthly', interval: 1, dayOfMonth: 31, startDate: '2024-01-15', nextDate: '', template: { type: 'expense', amount: 80000, accountId: 'bank', categoryId: 'cat_e_housing_0' } };
  rec.nextDate = firstDate(rec);
  assert.equal(rec.nextDate, '2024-01-31');
  assert.equal(advance(rec, '2024-01-31'), '2024-02-29');
  assert.equal(advance(rec, '2024-02-29'), '2024-03-31');
  const g = generateDue([rec], [], '2024-04-30');
  assert.equal(g.count, 4);
  const updated = g.ops.find((o) => o.store === 'recurring').put;
  assert.equal(updated.nextDate, '2024-05-31');
  const existing = g.ops.filter((o) => o.store === 'transactions').map((o) => o.put);
  const g2 = generateDue([rec], existing, '2024-04-30');
  assert.equal(g2.count, 0); // 同じ ref は生成しない
  const yearly = { ...rec, frequency: 'yearly', month: 2, dayOfMonth: 29, startDate: '2024-01-01' };
  yearly.nextDate = firstDate(yearly);
  assert.equal(yearly.nextDate, '2024-02-29');
  assert.equal(advance(yearly, '2024-02-29'), '2025-02-28');
  assert.deepEqual(occurrencesInMonth({ ...rec, nextDate: '2024-01-31' }, '2024-03', '2024-03-10'), ['2024-03-31']);
  const weekly = { ...rec, frequency: 'weekly', nextDate: '2026-12-28' };
  assert.equal(advance(weekly, '2026-12-28'), '2027-01-04');
});

test('予算: 月の個別設定 > 既定、着地予測、年間', () => {
  const cats = defaultCategories('now');
  const budgets = [
    { id: 'b1', categoryId: 'cat_e_food', period: 'month', key: 'default', amount: 60000 },
    { id: 'b2', categoryId: 'cat_e_food', period: 'month', key: '2026-12', amount: 80000 },
    { id: 'b3', categoryId: 'cat_e_utility', period: 'month', key: 'default', amount: 20000 },
  ];
  assert.equal(monthBudget(budgets, 'cat_e_food', '2026-11'), 60000);
  assert.equal(monthBudget(budgets, 'cat_e_food', '2026-12'), 80000);
  const txs = [
    { id: '1', date: '2026-12-01', type: 'expense', amount: 10000, accountId: 'a', categoryId: 'cat_e_food_0' },
    { id: '2', date: '2026-12-05', type: 'expense', amount: 20000, accountId: 'a', categoryId: 'cat_e_food_1' },
  ];
  const recurring = [{ id: 'r', active: true, frequency: 'monthly', interval: 1, dayOfMonth: 26, nextDate: '2026-12-26', template: { type: 'expense', amount: 15000, categoryId: 'cat_e_utility_0' } }];
  const r = monthlyBudgetReport({ ym: '2026-12', today: '2026-12-10', txs, categories: cats, budgets, recurring });
  const food = r.rows.find((x) => x.name === '食費');
  assert.equal(food.actual, 30000);
  assert.equal(food.budget, 80000);
  assert.equal(food.remaining, 50000);
  // 変動費: 21日 × (w*3000 + (1-w)*80000/31), w=10/31
  const w = 10 / 31;
  assert.equal(food.landing, 30000 + Math.round(21 * (w * 3000 + (1 - w) * (80000 / 31))));
  const util = r.rows.find((x) => x.name === '水道・光熱費');
  assert.equal(util.landing, 15000); // 固定費: 実績0 + 予定 15,000
  assert.equal(r.total.budget, 100000);
  const y = yearlyBudgetReport({ year: 2026, today: '2026-12-10', txs, categories: cats, budgets });
  assert.equal(y.rows.find((x) => x.name === '食費').budget, 60000 * 11 + 80000);
});

test('シミュレーション: 利回り0なら元本どおり、再投資の有無', () => {
  const p = { years: 2, investAssets: 1000000, cashAssets: 500000, monthlyInvest: 10000, bonusInvest: 100000, dividendTaxRate: 0, reinvest: true, annualIncome: 0, annualExpense: 0, bigExpenses: [{ year: 2028, amount: 200000 }] };
  const r = simulate(p, { growth: 0, dividendYield: 0 }, 2026);
  assert.equal(r.rows[2].invest, 1000000 + 2 * (120000 + 100000));
  assert.equal(r.rows[2].principal, r.rows[2].invest);
  assert.equal(r.rows[2].cash, 300000);
  const r2 = simulate({ ...p, reinvest: false }, { growth: 0, dividendYield: 0.12 }, 2026);
  assert.ok(r2.rows[1].cash > 500000);
  assert.equal(r2.rows[1].gain, 0);
  const r3 = simulate(p, { growth: 0.05, dividendYield: 0.02 }, 2026);
  assert.ok(r3.rows[2].gain > 0);
});

test('カテゴリ推定: ルール優先、次に履歴', () => {
  const rules = [{ id: 'r', pattern: 'ｾﾌﾞﾝ', match: 'contains', categoryId: 'c_conv' }];
  assert.equal(suggestCategory('セブンイレブン 梅田店', { rules }).categoryId, 'c_conv');
  const txs = [
    { type: 'expense', payee: 'ライフ', categoryId: 'food', date: '2026-01-01' },
    { type: 'expense', payee: 'ライフ ', categoryId: 'food', date: '2026-01-02' },
    { type: 'expense', payee: 'ﾗｲﾌ', categoryId: 'daily', date: '2026-01-03' },
  ];
  assert.equal(suggestCategory('ライフ', { txs }).categoryId, 'food');
  assert.equal(suggestCategory('不明', { txs }), null);
  assert.deepEqual(payeeCandidates(txs, 'ラ'), ['ﾗｲﾌ']); // 表記ゆれは1件にまとめ、最新の表記を返す
});

test('レコード検証', () => {
  assert.deepEqual(validateRecord('transactions', { id: 'a', date: '2026-01-01', type: 'expense', amount: 100, accountId: 'b' }), []);
  assert.ok(validateRecord('transactions', { id: 'a', date: '2026-02-30', type: 'expense', amount: 100, accountId: 'b' }).length);
  assert.ok(validateRecord('transactions', { id: 'a', date: '2026-01-01', type: 'expense', amount: 1.5, accountId: 'b' }).length);
  assert.ok(validateRecord('transactions', { id: 'a', date: '2026-01-01', type: 'transfer', amount: 100, accountId: 'b', toAccountId: 'b' }).length);
  assert.ok(validateRecord('transactions', { id: '<script>', date: '2026-01-01', type: 'expense', amount: 1, accountId: 'b' }).length);
});
