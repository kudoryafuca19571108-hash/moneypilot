// テスト・画面確認用の架空データ（実在の口座・個人情報は含まない）を生成し、バックアップ形式で出力する。
// 使い方: node tests/fixtures/make-demo.mjs [出力先] [基準日 YYYY-MM-DD]
import fs from 'node:fs';
import { defaultCategories, normalizeAccount, defaultSettings } from '../../js/core/schema.js';
import { buildBackup } from '../../js/core/backup.js';
import { ymRange, addMonths, clampDate, ymParts, ymOf } from '../../js/core/dates.js';

export function makeDemo(today = '2026-12-08') {
  let seed = 42;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const now = '2026-01-01T00:00:00.000Z';
  const accounts = [
    { id: 'acc_cash', name: '財布', type: 'cash', openingBalance: 30000 },
    { id: 'acc_bank', name: 'サンプル銀行', type: 'bank', openingBalance: 1800000 },
    { id: 'acc_card', name: 'サンプルカード', type: 'credit_card', openingBalance: 0, card: { closingDay: 15, paymentDay: 10, paymentMonthOffset: 1, paymentAccountId: 'acc_bank' } },
    { id: 'acc_sec', name: 'サンプル証券', type: 'securities', openingBalance: 3000000 },
    { id: 'acc_pt', name: 'ポイント', type: 'points', openingBalance: 5000 },
    { id: 'acc_loan', name: '住宅ローン', type: 'mortgage', openingBalance: -25000000 },
  ].map((a, i) => normalizeAccount({ ...a, order: i, openingDate: '2025-10-01', createdAt: now, updatedAt: now }));
  const categories = defaultCategories(now);
  const txs = [];
  let n = 0;
  const tx = (o) => txs.push({ id: `tx_demo_${n++}`, tags: [], memo: '', paymentMethod: '', excluded: false, toAccountId: null, source: { kind: 'manual', ref: null }, createdAt: now, updatedAt: now, ...o });
  const months = ymRange('2025-10', ymOf(today));
  for (const ym of months) {
    const { y, m } = ymParts(ym);
    const d = (day) => clampDate(y, m, day);
    const lim = (date) => date <= today;
    if (lim(d(25))) tx({ date: d(25), type: 'income', amount: 420000, categoryId: 'cat_i_salary_0', accountId: 'acc_bank', payee: '給与' });
    if (lim(d(27))) tx({ date: d(27), type: 'transfer', amount: 98000, accountId: 'acc_bank', toAccountId: 'acc_loan', payee: '住宅ローン返済（元金）' });
    if (lim(d(27))) tx({ date: d(27), type: 'expense', amount: 12000, categoryId: 'cat_e_housing_1', accountId: 'acc_bank', payee: '住宅ローン利息' });
    if (lim(d(5))) tx({ date: d(5), type: 'expense', amount: 9800 + Math.round(rnd() * 4000), categoryId: 'cat_e_utility_0', accountId: 'acc_card', payee: '電力会社' });
    if (lim(d(8))) tx({ date: d(8), type: 'expense', amount: 7600, categoryId: 'cat_e_telecom_0', accountId: 'acc_card', payee: '携帯電話' });
    if (lim(d(1))) tx({ date: d(1), type: 'transfer', amount: 50000, accountId: 'acc_bank', toAccountId: 'acc_sec', payee: '積立投資' });
    for (let i = 0; i < 14; i++) {
      const day = 1 + Math.floor(rnd() * 28);
      if (!lim(d(day))) continue;
      const pick = rnd();
      if (pick < 0.45) tx({ date: d(day), type: 'expense', amount: 800 + Math.round(rnd() * 6000), categoryId: 'cat_e_food_0', accountId: rnd() < 0.7 ? 'acc_card' : 'acc_cash', payee: ['スーパーA', 'スーパーB', '青果店'][Math.floor(rnd() * 3)] });
      else if (pick < 0.6) tx({ date: d(day), type: 'expense', amount: 1500 + Math.round(rnd() * 8000), categoryId: 'cat_e_food_1', accountId: 'acc_card', payee: ['定食屋', 'カフェC', '回転寿司'][Math.floor(rnd() * 3)] });
      else if (pick < 0.75) tx({ date: d(day), type: 'expense', amount: 300 + Math.round(rnd() * 3000), categoryId: 'cat_e_daily_0', accountId: 'acc_card', payee: 'ドラッグストアD' });
      else if (pick < 0.85) tx({ date: d(day), type: 'expense', amount: 1000 + Math.round(rnd() * 12000), categoryId: 'cat_e_hobby_4', accountId: 'acc_card', payee: '書店E' });
      else if (pick < 0.93) tx({ date: d(day), type: 'expense', amount: 300 + Math.round(rnd() * 2000), categoryId: 'cat_e_transport_0', accountId: 'acc_cash', payee: '電車' });
      else tx({ date: d(day), type: 'expense', amount: 2000 + Math.round(rnd() * 5000), categoryId: 'cat_e_kids_2', accountId: 'acc_bank', payee: 'クラブ会費' });
    }
  }
  // カード引き落とし: 前月16日〜当月15日の利用を翌月10日に
  for (const ym of months) {
    const { y, m } = ymParts(ym);
    const pay = clampDate(y, m, 10);
    if (pay > today) continue;
    const prev = ymParts(addMonths(ym, -2));
    const p1 = ymParts(addMonths(ym, -1));
    const from = clampDate(prev.y, prev.m, 16);
    const to = clampDate(p1.y, p1.m, 15);
    const amt = txs.filter((t) => t.accountId === 'acc_card' && t.type === 'expense' && t.date >= from && t.date <= to).reduce((s, t) => s + t.amount, 0);
    if (amt) tx({ date: pay, type: 'transfer', amount: amt, accountId: 'acc_bank', toAccountId: 'acc_card', payee: 'サンプルカード 引き落とし' });
  }
  const valuations = [
    { id: 'val_1', accountId: 'acc_sec', date: '2025-12-31', value: 3250000 },
    { id: 'val_2', accountId: 'acc_sec', date: '2026-06-30', value: 3700000 },
    { id: 'val_3', accountId: 'acc_sec', date: '2026-11-30', value: 4150000 },
  ].map((v) => ({ ...v, note: '', createdAt: now, updatedAt: now }));
  const holdings = [
    { id: 'hold_1', code: '0001', name: 'サンプル電機', assetClass: 'stock_jp', accountId: 'acc_sec', shares: 300, avgCost: 2400, price: 2950, priceDate: '2026-11-30', dividendPerShare: 80 },
    { id: 'hold_2', code: '0002', name: 'サンプル商事', assetClass: 'stock_jp', accountId: 'acc_sec', shares: 200, avgCost: 3800, price: 4300, priceDate: '2026-11-30', dividendPerShare: 150 },
    { id: 'hold_3', code: '', name: '全世界株式インデックス（架空）', assetClass: 'fund', accountId: 'acc_sec', shares: 1200000, avgCost: 1.9, price: 2.3, priceDate: '2026-11-30', dividendPerShare: 0 },
  ].map((x) => ({ ...x, sector: '', note: '', createdAt: now, updatedAt: now }));
  const dividends = [
    { id: 'div_1', holdingId: 'hold_1', code: '0001', name: 'サンプル電機', accountId: 'acc_sec', date: '2026-06-20', gross: 12000, tax: 2437, net: 9563, reinvest: '', note: '', txId: 'tx_div_1' },
    { id: 'div_2', holdingId: 'hold_2', code: '0002', name: 'サンプル商事', accountId: 'acc_sec', date: '2026-06-25', gross: 15000, tax: 3046, net: 11954, reinvest: '同銘柄', note: '', txId: null },
    { id: 'div_3', holdingId: 'hold_1', code: '0001', name: 'サンプル電機', accountId: 'acc_sec', date: '2026-12-05', gross: 12000, tax: 2437, net: 9563, reinvest: '', note: '', txId: null },
  ].map((x) => ({ ...x, createdAt: now, updatedAt: now }));
  tx({ id: 'tx_div_1', date: '2026-06-20', type: 'income', amount: 9563, categoryId: 'cat_i_dividend_0', accountId: 'acc_sec', payee: 'サンプル電機', paymentMethod: '振込', source: { kind: 'dividend', ref: null }, linkId: { kind: 'dividend', id: 'div_1' } });
  const budgets = [
    ['cat_e_food', 70000], ['cat_e_daily', 10000], ['cat_e_hobby', 15000], ['cat_e_utility', 15000], ['cat_e_telecom', 8000], ['cat_e_transport', 8000], ['cat_e_kids', 10000], ['cat_e_housing', 13000],
  ].map(([categoryId, amount], i) => ({ id: `bud_${i}`, categoryId, period: 'month', key: 'default', amount, createdAt: now, updatedAt: now }));
  const recurring = [
    { id: 'rec_1', name: '動画配信サービス', active: true, autoPost: true, frequency: 'monthly', interval: 1, dayOfMonth: 20, month: null, startDate: '2026-12-01', endDate: null, nextDate: '2026-12-20', isSubscription: true, template: { type: 'expense', amount: 1490, categoryId: 'cat_e_telecom_3', accountId: 'acc_card', toAccountId: null, payee: '動画配信サービス', memo: '', paymentMethod: '', excluded: false } },
    { id: 'rec_2', name: '自動車保険', active: true, autoPost: true, frequency: 'yearly', interval: 1, dayOfMonth: 15, month: 4, startDate: '2026-01-01', endDate: null, nextDate: '2027-04-15', isSubscription: false, template: { type: 'expense', amount: 62000, categoryId: 'cat_e_car_2', accountId: 'acc_bank', toAccountId: null, payee: '保険会社', memo: '', paymentMethod: '', excluded: false } },
  ].map((x) => ({ ...x, createdAt: now, updatedAt: now }));
  const bonuses = [{
    id: 'bonus_1', title: '2026年夏のボーナス', payDate: '2026-06-30', plannedGross: 900000, plannedNet: 700000, actualGross: 920000, actualNet: 712345, accountId: 'acc_bank', note: '', txId: null,
    allocations: [['invest', '投資', 300000, 300000], ['saving', '貯蓄', 200000, 200000], ['household', '家計', 100000, 120000], ['special', '特別支出', 50000, 40000], ['free', '自由使用', 50000, 30000]].map(([key, label, planned, actual], i) => ({ id: `al_${i}`, key, label, planned, actual })),
    createdAt: now, updatedAt: now,
  }];
  const dump = { accounts, categories, transactions: txs, recurring, templates: [{ id: 'tpl_1', name: 'スーパーA', order: 0, useCount: 3, template: { type: 'expense', amount: 0, categoryId: 'cat_e_food_0', accountId: 'acc_card', toAccountId: null, payee: 'スーパーA', memo: '', paymentMethod: '', excluded: false }, createdAt: now, updatedAt: now }], budgets, valuations, holdings, dividends, bonuses, rules: [], attachments: [], meta: { settings: { ...defaultSettings(), dividendGoalAnnual: 60000 }, createdAt: now, lastBackupAt: '2026-12-01T00:00:00.000Z' } };

  return buildBackup(dump, `${today}T09:00:00.000Z`);
}

if (process.argv[1] && process.argv[1].endsWith('make-demo.mjs')) {
  const out = process.argv[2] ?? 'demo-backup.json';
  fs.writeFileSync(out, JSON.stringify(makeDemo(process.argv[3] ?? '2026-12-08'), null, 1));
  console.log('wrote', out);
}
