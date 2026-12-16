// データモデル定義・既定値・検証・マイグレーション。
// 保存形式を変更するときは DATA_SCHEMA_VERSION を上げ、MIGRATIONS に変換関数を追加する。
// 既存のフィールドは削除・意味変更しない（追加のみ）ことを原則とする。

import { isValidDate, isValidYm } from './dates.js';
import { INSURANCE_KINDS, PREMIUM_CYCLES, ATTACH_MIME, ATTACH_MAX_BYTES } from './insurance.js';

export const DATA_SCHEMA_VERSION = 3;
export const BACKUP_FORMAT = 'moneypilot-backup';
export const BACKUP_FORMAT_ENCRYPTED = 'moneypilot-backup-encrypted';

/** IndexedDB のオブジェクトストア。順序はバックアップ出力順にも使う。 */
export const STORES = [
  'accounts', 'categories', 'transactions', 'recurring', 'templates', 'budgets',
  'valuations', 'holdings', 'dividends', 'bonuses', 'rules', 'attachments',
  'payslips', // v0.3.0（スキーマ 2）で追加
  'insurances', // v0.10.0（スキーマ 3）で追加
];

export const TX_TYPES = ['income', 'expense', 'transfer'];
export const TX_TYPE_LABEL = { income: '収入', expense: '支出', transfer: '振替' };

/** 口座種別。group: cash=現預金, invest=投資, other=その他資産, debt=負債, points=ポイント（v0.13.0。資産・純資産に含めない別枠） */
export const ACCOUNT_TYPES = {
  cash: { label: '現金', cls: 'asset', group: 'cash', method: '現金' },
  bank: { label: '銀行預金', cls: 'asset', group: 'cash', method: '口座振替' },
  emoney: { label: '電子マネー', cls: 'asset', group: 'cash', method: '電子マネー' },
  securities: { label: '証券口座', cls: 'asset', group: 'invest', method: '口座振替', valuation: 'snapshot' },
  stock_jp: { label: '国内株式', cls: 'asset', group: 'invest', method: '口座振替', valuation: 'snapshot' },
  stock_foreign: { label: '海外株式', cls: 'asset', group: 'invest', method: '口座振替', valuation: 'snapshot' },
  fund: { label: '投資信託', cls: 'asset', group: 'invest', method: '口座振替', valuation: 'snapshot' },
  points: { label: 'ポイント', cls: 'asset', group: 'points', method: 'ポイント' },
  other_asset: { label: 'その他資産', cls: 'asset', group: 'other', method: 'その他' },
  credit_card: { label: 'クレジットカード', cls: 'liability', group: 'debt', method: 'クレジットカード' },
  mortgage: { label: '住宅ローン', cls: 'liability', group: 'debt', method: '口座振替' },
  auto_loan: { label: '自動車ローン', cls: 'liability', group: 'debt', method: '口座振替' },
  other_loan: { label: 'その他借入金', cls: 'liability', group: 'debt', method: 'その他' },
};

export const ACCOUNT_GROUP_LABEL = { cash: '現預金', invest: '投資', other: 'その他資産', debt: '負債', points: 'ポイント' };

export const PAYMENT_METHODS = ['現金', 'クレジットカード', 'デビットカード', '電子マネー', 'QR決済', '口座振替', '振込', 'ポイント', 'その他'];

export const HOLDING_CLASSES = {
  stock_jp: '国内株式', stock_foreign: '海外株式', fund: '投資信託', etf: 'ETF', reit: 'REIT', bond: '債券', other: 'その他',
};

export const BONUS_ALLOC_KEYS = {
  invest: '投資', saving: '貯蓄', household: '家計', special: '特別支出', free: '自由使用', other: 'その他',
};

export const DASHBOARD_WIDGETS = [
  ['summary', '今月の収支（収入・支出・収支・貯蓄率）'],
  ['budget', '月間予算の消化率'],
  ['networth', '総資産・総負債・純資産'],
  ['compare', '前月比・前年同月比'],
  ['recent', '直近の取引'],
  ['category', 'カテゴリ別支出割合'],
  ['monthly', '月間収支推移'],
  ['assetTrend', '資産推移'],
];

export function defaultSettings() {
  return {
    theme: 'system',
    dashboardWidgets: DASHBOARD_WIDGETS.map(([id]) => ({ id, on: true })),
    backupRemindDays: 30,
    dividendGoalAnnual: 0,
    payslipLabels: {}, // 給与明細 PDF の項目名 → 分類（deduction / payment / gross / deductionTotal / net / ignore）。読み取り時に学習
    payslipTemplates: [], // 給与明細の書式テンプレート（項目名が画像の PDF 用。欄の位置 → 分類・項目名）。js/core/payslip.js
    defaultAccountId: null,
    dividendCalendarAccounts: {}, // 配当カレンダー取り込み時の「証券会社:口座区分」→ 口座 ID。js/core/divcal.js
    allowance: { categoryId: null }, // おこづかい: 家計からおこづかいへ渡した額を家計の支出として数えるカテゴリ。js/core/books.js
    monthStartDay: 1, // 集計月の開始日（1〜28）。25 → 11/25〜12/24 を 12 月として集計。js/core/dates.js
    recentMonths: 12,
    forecast: defaultForecast(),
  };
}

export function defaultForecast() {
  return {
    years: 20,
    investAssets: null, // null = 現在の投資資産を自動取得
    cashAssets: null, // null = 現在の現預金等を自動取得
    monthlyInvest: 50000,
    bonusInvest: 300000,
    dividendTaxRate: 0.20315,
    reinvest: true,
    annualIncome: 0,
    incomeGrowth: 0.01,
    annualExpense: 0,
    expenseGrowth: 0.01,
    bigExpenses: [], // { year: 2030, amount: 3000000, label: '車の買い替え' }
    scenarios: {
      optimistic: { label: '楽観', growth: 0.06, dividendYield: 0.03 },
      standard: { label: '標準', growth: 0.04, dividendYield: 0.025 },
      conservative: { label: '慎重', growth: 0.01, dividendYield: 0.02 },
    },
  };
}

// ---- 既定カテゴリ（マネーフォワード ME の分類に近い構成。移行時に名前で対応付けしやすくするため）
const EXPENSE_DEFAULTS = [
  ['food', '食費', 'variable', ['食料品', '外食', 'カフェ', 'その他食費']],
  ['daily', '日用品', 'variable', ['日用品', 'ドラッグストア', 'その他日用品']],
  ['hobby', '趣味・娯楽', 'variable', ['アウトドア', '旅行', '本', '映画・音楽・ゲーム', 'その他趣味・娯楽']],
  ['social', '交際費', 'variable', ['プレゼント', '飲み会', '冠婚葬祭', 'その他交際費']],
  ['transport', '交通費', 'variable', ['電車', 'バス', 'タクシー', '飛行機', 'その他交通費']],
  ['fashion', '衣服・美容', 'variable', ['衣服', 'クリーニング', '美容院・理髪', '化粧品', 'その他衣服・美容']],
  ['health', '健康・医療', 'variable', ['医療費', '薬', 'フィットネス', 'その他健康・医療']],
  ['car', '自動車', 'variable', ['ガソリン', '駐車場', '自動車保険', '自動車税', '車検・整備', 'その他自動車']],
  ['education', '教養・教育', 'fixed', ['学費', '習いごと', '書籍', 'その他教養・教育']],
  ['special', '特別な支出', 'variable', ['家具・家電', '住宅・リフォーム', 'その他特別な支出']],
  ['cashcard', '現金・カード', 'variable', ['ATM引き出し', 'カード年会費', 'その他現金・カード']],
  ['utility', '水道・光熱費', 'fixed', ['電気代', 'ガス・灯油代', '水道代']],
  ['telecom', '通信費', 'fixed', ['携帯電話', 'インターネット', '放送視聴料', '情報サービス', 'その他通信費']],
  ['housing', '住宅', 'fixed', ['家賃・地代', 'ローン返済（利息）', '管理費・積立金', 'その他住宅']],
  ['tax', '税・社会保障', 'fixed', ['所得税・住民税', '年金保険料', '健康保険', 'その他税・社会保障']],
  ['insurance', '保険', 'fixed', ['生命保険', '医療保険', 'その他保険']],
  ['kids', '子ども', 'variable', ['養育費', '保育・学童', '部活・クラブ', 'その他子ども']],
  ['other', 'その他', 'variable', ['仕送り', '寄付金', '使途不明金', '雑費']],
  ['uncat', '未分類', 'variable', []],
];
const INCOME_DEFAULTS = [
  ['salary', '給与', ['給与', '賞与']],
  ['temp', '一時所得', ['臨時収入', '還付金']],
  ['side', '事業・副業', []],
  ['pension', '年金', []],
  ['dividend', '配当所得', ['配当金', '分配金']],
  ['realestate', '不動産所得', []],
  ['unknown', '不明な入金', []],
  ['inother', 'その他入金', ['ポイント還元', 'お小遣い', 'その他入金']],
];

export function defaultCategories(now) {
  const out = [];
  EXPENSE_DEFAULTS.forEach(([key, name, costType, subs], i) => {
    const id = `cat_e_${key}`;
    out.push({ id, kind: 'expense', name, parentId: null, costType, order: i, archived: false, createdAt: now, updatedAt: now });
    subs.forEach((s, j) => out.push({ id: `${id}_${j}`, kind: 'expense', name: s, parentId: id, costType, order: j, archived: false, createdAt: now, updatedAt: now }));
  });
  INCOME_DEFAULTS.forEach(([key, name, subs], i) => {
    const id = `cat_i_${key}`;
    out.push({ id, kind: 'income', name, parentId: null, costType: null, order: i, archived: false, createdAt: now, updatedAt: now });
    subs.forEach((s, j) => out.push({ id: `${id}_${j}`, kind: 'income', name: s, parentId: id, costType: null, order: j, archived: false, createdAt: now, updatedAt: now }));
  });
  return out;
}

/** 配当・賞与の連携取引で使う既定カテゴリ ID（存在しなければ親カテゴリ→null の順に代替） */
export const CAT_DIVIDEND = 'cat_i_dividend_0';
export const CAT_BONUS = 'cat_i_salary_1';
export const CAT_SALARY = 'cat_i_salary_0';

export function defaultAccounts(now) {
  return [
    { id: 'acc_cash', name: '財布', type: 'cash' },
    { id: 'acc_bank', name: 'メイン銀行', type: 'bank' },
  ].map((a, i) => normalizeAccount({ ...a, order: i, createdAt: now, updatedAt: now }));
}

export function normalizeAccount(a) {
  const t = ACCOUNT_TYPES[a.type] ? a.type : 'other_asset';
  return {
    id: a.id,
    name: String(a.name ?? '').slice(0, 60),
    type: t,
    institution: a.institution ?? '',
    openingBalance: Number.isSafeInteger(a.openingBalance) ? a.openingBalance : 0,
    openingDate: isValidDate(a.openingDate) ? a.openingDate : '2000-01-01',
    valuation: a.valuation === 'snapshot' || a.valuation === 'flow' ? a.valuation : ACCOUNT_TYPES[t].valuation ?? 'flow',
    book: a.book === 'allowance' ? 'allowance' : 'household', // v0.10.0。未設定は家計
    card: t === 'credit_card' ? { closingDay: 31, paymentDay: 27, paymentAccountId: null, ...(a.card ?? {}) } : null,
    includeInNetWorth: a.includeInNetWorth !== false,
    archived: !!a.archived,
    order: Number.isFinite(a.order) ? a.order : 0,
    note: a.note ?? '',
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

// ---- 検証 ---------------------------------------------------------------
const isStr = (v, max = 500) => typeof v === 'string' && v.length <= max;
const isOptStr = (v, max = 500) => v == null || isStr(v, max);
const isInt = (v) => Number.isSafeInteger(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 80 && /^[A-Za-z0-9_\-:.]+$/.test(v);

/** レコード単体の型検証。エラーメッセージの配列を返す（空なら OK）。 */
export function validateRecord(store, r) {
  const e = [];
  const req = (cond, msg) => { if (!cond) e.push(msg); };
  if (!r || typeof r !== 'object' || Array.isArray(r)) return ['レコードがオブジェクトではありません'];
  req(isId(r.id), 'id が不正');
  switch (store) {
    case 'accounts':
      req(isStr(r.name, 60) && r.name.length > 0, '口座名が不正');
      req(!!ACCOUNT_TYPES[r.type], '口座種別が不正');
      req(isInt(r.openingBalance), '開始残高が整数ではありません');
      req(isValidDate(r.openingDate), '開始日が不正');
      req(r.valuation === 'flow' || r.valuation === 'snapshot', '評価方法が不正');
      req(r.book == null || r.book === 'household' || r.book === 'allowance', '帳簿が不正');
      break;
    case 'categories':
      req(isStr(r.name, 40) && r.name.length > 0, 'カテゴリ名が不正');
      req(r.kind === 'income' || r.kind === 'expense', 'カテゴリ種別が不正');
      req(r.parentId == null || isId(r.parentId), '親カテゴリが不正');
      break;
    case 'transactions':
      req(isValidDate(r.date), `日付が不正 (${r.date})`);
      req(TX_TYPES.includes(r.type), '取引種別が不正');
      req(isInt(r.amount) && r.amount !== 0, '金額が 0 以外の整数ではありません');
      req(r.type !== 'transfer' || r.amount > 0, '振替の金額は正の整数');
      req(isId(r.accountId), '口座が不正');
      req(r.type !== 'transfer' || (isId(r.toAccountId) && r.toAccountId !== r.accountId), '振替先口座が不正');
      req(r.categoryId == null || isId(r.categoryId), 'カテゴリが不正');
      req(isOptStr(r.payee, 200) && isOptStr(r.item, 200) && isOptStr(r.memo, 2000) && isOptStr(r.paymentMethod, 40), '文字列項目が不正');
      req(r.tags == null || (Array.isArray(r.tags) && r.tags.every((t) => isStr(t, 40))), 'タグが不正');
      req(r.pairId == null || isId(r.pairId), 'ポイント併用の対応 ID が不正');
      break;
    case 'recurring':
      req(isStr(r.name, 80), '名称が不正');
      req(['monthly', 'yearly', 'weekly'].includes(r.frequency), '周期が不正');
      req(isInt(r.interval) && r.interval >= 1 && r.interval <= 24, '間隔が不正');
      req(isValidDate(r.nextDate), '次回日付が不正');
      req(r.endDate == null || r.endDate === '' || isValidDate(r.endDate), '終了日が不正');
      req(r.template && TX_TYPES.includes(r.template.type) && isInt(r.template.amount), 'テンプレート内容が不正');
      break;
    case 'templates':
      req(isStr(r.name, 80), '名称が不正');
      req(r.template && TX_TYPES.includes(r.template.type), 'テンプレート内容が不正');
      break;
    case 'budgets':
      req(r.period === 'month' || r.period === 'year', '予算期間が不正');
      req(isId(r.categoryId) || r.categoryId === '*', 'カテゴリが不正');
      req(r.key === 'default' || isValidYm(r.key) || /^\d{4}$/.test(r.key), '予算キーが不正');
      req(isInt(r.amount) && r.amount >= 0, '予算額が不正');
      break;
    case 'valuations':
      req(isId(r.accountId), '口座が不正');
      req(isValidDate(r.date), '日付が不正');
      req(isInt(r.value), '評価額が整数ではありません');
      break;
    case 'holdings':
      req(isStr(r.name, 80), '銘柄名が不正');
      req(isOptStr(r.code, 20), '証券コードが不正');
      req(isNum(r.shares) && isNum(r.price ?? 0) && isNum(r.avgCost ?? 0), '数量・価格が不正');
      req(r.taxType == null || r.taxType === 'nisa' || r.taxType === 'taxable', '口座区分が不正');
      req(isOptStr(r.extKey, 120), '取り込み元の識別子が不正');
      break;
    case 'dividends':
      req(isValidDate(r.date), '入金日が不正');
      req(isStr(r.name, 80), '銘柄名が不正');
      req(isInt(r.gross) && isInt(r.tax) && isInt(r.net), '配当金額が整数ではありません');
      break;
    case 'bonuses':
      req(isStr(r.title, 80), '名称が不正');
      req(isValidDate(r.payDate), '支給日が不正');
      req(Array.isArray(r.allocations), '配分が不正');
      req(r.payslipId == null || isId(r.payslipId), '賞与明細の参照が不正');
      break;
    case 'rules':
      req(isStr(r.pattern, 100) && r.pattern.length > 0, 'パターンが不正');
      req(['contains', 'equals', 'startsWith'].includes(r.match), '一致条件が不正');
      req(isId(r.categoryId), 'カテゴリが不正');
      break;
    case 'attachments':
      req(r.ownerType === 'insurance' && isId(r.ownerId), '添付の参照先が不正');
      req(isStr(r.name, 200), 'ファイル名が不正');
      req(ATTACH_MIME.includes(r.mime), 'ファイルの種類が不正');
      req(isInt(r.size) && r.size > 0 && r.size <= ATTACH_MAX_BYTES, 'ファイルの大きさが不正');
      req(typeof r.data === 'string' && r.data.length <= Math.ceil(ATTACH_MAX_BYTES / 3) * 4 && /^[A-Za-z0-9+/]*={0,2}$/.test(r.data), 'ファイルの内容が不正');
      break;
    case 'insurances':
      req(isStr(r.name, 80) && r.name.length > 0, '保険の名称が不正');
      req(!!INSURANCE_KINDS[r.kind], '保険の種類が不正');
      req(!!PREMIUM_CYCLES[r.cycle], '払込方法が不正');
      req(r.status === 'active' || r.status === 'ended', '契約の状態が不正');
      req(isInt(r.premium) && r.premium >= 0, '保険料が不正');
      req((r.startDate == null || r.startDate === '' || isValidDate(r.startDate)) && (r.endDate == null || r.endDate === '' || isValidDate(r.endDate)), '日付が不正');
      req(r.payDay == null || (isInt(r.payDay) && r.payDay >= 1 && r.payDay <= 31), '支払日が不正');
      req(r.payMonth == null || (isInt(r.payMonth) && r.payMonth >= 1 && r.payMonth <= 12), '支払月が不正');
      req([r.company, r.policyNo, r.contractor, r.insured, r.beneficiary, r.agent].every((v) => isOptStr(v, 200)) && isOptStr(r.coverage, 4000) && isOptStr(r.memo, 2000), '文字列項目が不正');
      req((r.accountId == null || isId(r.accountId)) && (r.categoryId == null || isId(r.categoryId)) && (r.recurringId == null || isId(r.recurringId)), '参照が不正');
      break;
    case 'payslips':
      req(r.kind === 'salary' || r.kind === 'bonus', '明細の種別が不正');
      req(isValidYm(r.month), '明細の年月が不正');
      req(isValidDate(r.payDate), '支給日が不正');
      req(isInt(r.gross) && r.gross >= 0, '総支給額が不正');
      req(isInt(r.net), '差引支給額が不正');
      req(Array.isArray(r.deductions) && r.deductions.length <= 100
        && r.deductions.every((d) => d && isStr(d.name, 40) && d.name.length > 0 && isInt(d.amount)), '控除項目が不正');
      req(isOptStr(r.payMemo, 4000) && isOptStr(r.memo, 2000), '文字列項目が不正');
      req(r.accountId == null || isId(r.accountId), '入金口座が不正');
      req(r.txId == null || isId(r.txId), '連携取引が不正');
      break;
    default:
      e.push(`未知のストア: ${store}`);
  }
  return e;
}

/** ストア間の参照整合性を検査（バックアップ復元・インポート時）。 */
export function validateReferences(data) {
  const errors = [];
  const acc = new Set((data.accounts ?? []).map((a) => a.id));
  const cat = new Set((data.categories ?? []).map((c) => c.id));
  for (const c of data.categories ?? []) if (c.parentId && !cat.has(c.parentId)) errors.push(`カテゴリ「${c.name}」の親が存在しません`);
  for (const t of data.transactions ?? []) {
    if (!acc.has(t.accountId)) errors.push(`取引 ${t.date} の口座が存在しません`);
    if (t.type === 'transfer' && !acc.has(t.toAccountId)) errors.push(`振替 ${t.date} の振替先口座が存在しません`);
    if (t.categoryId && !cat.has(t.categoryId)) errors.push(`取引 ${t.date} のカテゴリが存在しません`);
    if (errors.length > 50) break;
  }
  for (const v of data.valuations ?? []) if (!acc.has(v.accountId)) errors.push(`評価額記録 ${v.date} の口座が存在しません`);
  for (const p of data.payslips ?? []) if (p.accountId && !acc.has(p.accountId)) errors.push(`給与明細 ${p.month} の入金口座が存在しません`);
  const ins = new Set((data.insurances ?? []).map((x) => x.id));
  for (const x of data.insurances ?? []) if (x.accountId && !acc.has(x.accountId)) errors.push(`保険「${x.name}」の支払口座が存在しません`);
  for (const f of data.attachments ?? []) if (f.ownerType === 'insurance' && !ins.has(f.ownerId)) errors.push(`添付「${f.name}」の保険が存在しません`);
  return errors;
}

// ---- マイグレーション -------------------------------------------------------
// MIGRATIONS[n] は schemaVersion n → n+1 への変換。data は { accounts:[], ..., meta:{} } 形式。
export const MIGRATIONS = {
  // 1 → 2（v0.3.0）: 給与明細ストアを追加。既存データは変更しない
  1: (data) => ({ ...data, payslips: data.payslips ?? [] }),
  // 2 → 3（v0.10.0）: 保険ストアを追加。既存データは変更しない（口座の帳簿は未設定 = 家計）
  2: (data) => ({ ...data, insurances: data.insurances ?? [] }),
};

export function migrateData(data, fromVersion) {
  if (!Number.isInteger(fromVersion) || fromVersion < 1) throw new Error('スキーマバージョンが不正です');
  if (fromVersion > DATA_SCHEMA_VERSION) {
    throw new Error(`このデータはより新しいバージョンの MoneyPilot（スキーマ ${fromVersion}）で作成されています。アプリを更新してください。`);
  }
  let v = fromVersion;
  let d = data;
  while (v < DATA_SCHEMA_VERSION) {
    const fn = MIGRATIONS[v];
    if (!fn) throw new Error(`スキーマ ${v} からの移行処理がありません`);
    d = fn(d);
    v += 1;
  }
  return d;
}
