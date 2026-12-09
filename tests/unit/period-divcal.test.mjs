// 月の開始日（集計期間）と配当カレンダー取り込みのテスト。データはすべて架空。
import test from 'node:test';
import assert from 'node:assert/strict';
import { periodOf, periodStart, periodEnd, periodDays, periodRangeJa, formatPeriodJa, normalizeStartDay, setPeriodStartDay } from '../../js/core/dates.js';
import { byMonth, monthSummary, netWorthSeries } from '../../js/core/ledger.js';
import { monthlyBudgetReport, yearlyBudgetReport } from '../../js/core/budget.js';
import { occurrencesInMonth } from '../../js/core/recurring.js';
import { defaultCategories, normalizeAccount, validateRecord } from '../../js/core/schema.js';
import { parseDividendCalendar, dividendCalendarGroups, planDividendCalendarImport } from '../../js/core/divcal.js';

const tx = (date, amount, type = 'expense', extra = {}) => ({ id: `t${date}${amount}`, date, amount, type, accountId: 'a1', categoryId: null, excluded: false, ...extra });

test('集計月: 開始日 25 → 11/25〜12/24 を 12 月とし、土日祝でもずらさない', () => {
  assert.equal(periodOf('2026-11-24', 25), '2026-11');
  assert.equal(periodOf('2026-11-25', 25), '2026-12'); // 2026-11-25 は水曜
  assert.equal(periodOf('2026-12-24', 25), '2026-12');
  assert.equal(periodOf('2026-12-25', 25), '2027-01'); // 年またぎ
  assert.equal(periodOf('2027-04-25', 25), '2027-05'); // 2027-04-25 は日曜でも前倒ししない
  assert.equal(periodStart('2027-01', 25), '2026-12-25');
  assert.equal(periodEnd('2026-12', 25), '2026-12-24');
  assert.equal(periodDays('2026-03', 25), 28); // 2/25〜3/24（2026 年は平年）
  assert.equal(periodRangeJa('2026-12', 25), '11/25〜12/24');
  assert.equal(formatPeriodJa('2026-12', 25), '2026年12月（11/25〜12/24）');
  // 開始日 1 は暦月（従来どおり）
  assert.equal(periodOf('2026-12-31', 1), '2026-12');
  assert.equal(periodEnd('2026-02', 1), '2026-02-28');
  assert.equal(formatPeriodJa('2026-12', 1), '2026年12月');
  // 29〜31 は受け付けない
  assert.equal(normalizeStartDay(29), 1);
  assert.equal(normalizeStartDay('25'), 25);
  assert.equal(normalizeStartDay(0), 1);
});

test('集計月: 収支・純資産推移・予算・定期取引が開始日に従う', () => {
  setPeriodStartDay(25);
  try {
    const txs = [tx('2026-11-24', 1000), tx('2026-11-25', 2000), tx('2026-12-24', 3000), tx('2026-12-25', 4000), tx('2026-11-25', 300000, 'income')];
    assert.equal(monthSummary(txs, '2026-12').expense, 5000);
    assert.equal(monthSummary(txs, '2026-12').income, 300000);
    const bm = byMonth(txs, ['2026-11', '2026-12', '2027-01']);
    assert.deepEqual([...bm.values()].map((x) => x.expense), [1000, 5000, 4000]);
    // 純資産は集計月の末日（12/24）時点
    const acc = [normalizeAccount({ id: 'a1', name: '財布', type: 'cash' })];
    const s = netWorthSeries(acc, txs, [], ['2026-11', '2026-12'], '2027-01-10');
    assert.deepEqual(s.map((x) => x.date), ['2026-11-24', '2026-12-24']);
    assert.deepEqual(s.map((x) => x.net), [-1000, 300000 - 6000]);
    // 予算: 12 月 = 11/25〜12/24（30 日）。12/08 時点の経過日数は 14 日
    const cats = defaultCategories();
    const r = monthlyBudgetReport({ ym: '2026-12', today: '2026-12-08', txs, categories: cats, budgets: [], recurring: [] });
    assert.equal(r.total.dim, 30);
    assert.equal(r.total.elapsed, 14);
    // 年間: 2026 年 = 2025/12/25〜2026/12/24
    const y = yearlyBudgetReport({ year: 2027, today: '2026-12-25', txs, categories: cats, budgets: [] });
    assert.ok(y.total.elapsedRatio > 0 && y.total.elapsedRatio < 0.01);
    // 定期取引: 毎月 27 日 → 12 月（11/25〜12/24）は 11/27 の 1 回
    const rec = { active: true, nextDate: '2026-11-27', frequency: 'monthly', interval: 1, dayOfMonth: 27, endDate: null };
    assert.deepEqual(occurrencesInMonth(rec, '2026-12'), ['2026-11-27']);
  } finally {
    setPeriodStartDay(1);
  }
});

const calFile = (holdings, extra = {}) => ({ app: '配当カレンダー', format: 'dividend-calendar-backup', formatVersion: 1, storageKey: 'dividend-v1', exportedAt: '2026-12-09T04:28:00.000Z', holdings, ...extra });
const H = (code, name, shares, averageCost, account, broker, payments) => ({ code, name, shares, averageCost, account, broker, status: 'forecast', payments, source: '', period: '' });
const SAMPLE = () => calFile([
  H('9901', 'テスト電機', 100, 1234.5, 'nisa', 'rakuten', [[3, 6, 20], [9, 12, 25.5]]),
  H('9901', 'テスト電機', 200, 1500, 'tax', 'rakuten', [[3, 6, 20], [9, 12, 25.5]]),
  H('9902', 'テスト商事', 50, 800, 'tax', 'sbi', [[12, 3, 30]]),
  H('9903', 'テスト食品', 10, 2000, 'tax', 'employee', []),
]);

test('配当カレンダー: 形式の検証と正規化（年間配当 = 支払予定の合計、区分・証券会社ごとに分ける）', () => {
  const p = parseDividendCalendar(SAMPLE());
  assert.equal(p.holdings.length, 4);
  const nisa = p.holdings.find((x) => x.taxType === 'nisa');
  assert.equal(nisa.dividendPerShare, 45.5);
  assert.equal(nisa.avgCost, 1234.5);
  assert.equal(nisa.extKey, 'divcal:rakuten:nisa:9901');
  assert.deepEqual(dividendCalendarGroups(p).map((g) => g.label), ['楽天証券・NISA', '楽天証券・課税口座', 'SBI証券・課税口座', '持株会・課税口座']);
  assert.throws(() => parseDividendCalendar({ format: 'other' }), /配当カレンダーの出力ファイルではありません/);
  assert.throws(() => parseDividendCalendar(calFile([], { formatVersion: 2 })), /バージョン（2）/);
  assert.throws(() => parseDividendCalendar([]), /配当カレンダー/);
  // 不正な行は除外して理由を返す
  const q = parseDividendCalendar(calFile([H('', 'x', 1, 1, 'tax', 'sbi', []), H('9904', 'テスト', -1, 1, 'tax', 'sbi', []), H('9905', '<b>テスト</b>', 5, 100, 'tax', 'sbi', [[3, 6, 'x']])]));
  assert.equal(q.holdings.length, 1);
  assert.equal(q.holdings[0].dividendPerShare, 0);
  assert.equal(q.skipped.length, 2);
  // 同じ証券会社・区分・コードの重複行は合算（取得単価は加重平均）
  const m = parseDividendCalendar(calFile([H('9906', 'テスト', 100, 1000, 'tax', 'sbi', []), H('9906', 'テスト', 100, 2000, 'tax', 'sbi', [])]));
  assert.equal(m.holdings.length, 1);
  assert.equal(m.holdings[0].shares, 200);
  assert.equal(m.holdings[0].avgCost, 1500);
});

test('配当カレンダー: 取り込み計画（追加 → 再取り込みで更新・変更なし・削除候補、手入力の銘柄へのひも付け）', () => {
  let n = 0;
  const newId = (p) => `${p}_${++n}`;
  const accountOf = (k) => `acc_${k}`;
  // 手入力の銘柄（同じ口座・同じコード）にはひも付けて重複させない。現在値・メモは維持
  const manual = { id: 'hold_manual', code: '9902', name: '手入力', assetClass: 'stock_jp', accountId: 'acc_sbi:taxable', shares: 10, avgCost: 700, price: 900, priceDate: '2026-12-01', dividendPerShare: 0, note: 'メモ' };
  const other = { id: 'hold_other', code: '9999', name: '別の銘柄', accountId: 'acc_x', shares: 1, price: 1 };
  const p1 = planDividendCalendarImport(parseDividendCalendar(SAMPLE()), [manual, other], accountOf, { newId });
  assert.equal(p1.add.length, 3);
  assert.equal(p1.update.length, 1);
  assert.equal(p1.update[0].after.id, 'hold_manual');
  assert.equal(p1.update[0].after.price, 900);
  assert.equal(p1.update[0].after.note, 'メモ');
  assert.equal(p1.update[0].after.shares, 50);
  assert.deepEqual(p1.remove, []);
  for (const r of [...p1.add, p1.update[0].after]) assert.deepEqual(validateRecord('holdings', r), []);
  // 再取り込み: 数量変更 1・削除 1
  const stored = [...p1.add, p1.update[0].after, other];
  const next = SAMPLE();
  next.holdings[1].shares = 300;
  next.holdings.splice(3, 1);
  const p2 = planDividendCalendarImport(parseDividendCalendar(next), stored, accountOf, { newId });
  assert.equal(p2.add.length, 0);
  assert.equal(p2.update.length, 1);
  assert.deepEqual(p2.update[0].changes.map((c) => [c.field, c.from, c.to]), [['shares', 200, 300]]);
  assert.equal(p2.unchanged.length, 2);
  assert.deepEqual(p2.remove.map((x) => x.code), ['9903']); // 手入力の別銘柄は削除候補にしない
});
