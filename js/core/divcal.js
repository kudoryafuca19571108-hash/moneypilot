// 配当カレンダー（別アプリ）のバックアップ JSON から保有銘柄を取り込む（純粋関数）。
//
// 対応形式（formatVersion 1。実際の出力ファイルの構造から確認した項目のみ使う）:
//   { app: '配当カレンダー', format: 'dividend-calendar-backup', formatVersion: 1, exportedAt, holdings: [
//     { code: '1234', name, shares, averageCost, account: 'nisa'|'tax', broker: 'rakuten'|'sbi'|'employee'|…,
//       payments: [[権利確定月, 支払月, 1株あたり配当], …], status, period, source } ] }
//   payments の各要素は [確定月, 支払月, 1株配当（円）] と解釈している（全件で 支払月 = 確定月 + 3 か月の関係を確認）。
//   1株配当は税引前として扱い、年間予想配当 = payments の合計。
//
// 取り込みのルール:
//   - 口座: 「証券会社 × 口座区分」（例: 楽天証券・NISA）ごとに、利用者が MoneyPilot の口座を選ぶ（新規作成も可）。
//   - 銘柄の対応: extKey（divcal:証券会社:区分:コード）で前回取り込んだ銘柄を更新。初回は同じ口座・同じコードの
//     手入力の銘柄（extKey なし）にひも付けて更新する（重複登録を避ける）。
//   - 更新する項目: 銘柄名・数量・平均取得単価・1株配当（年間）・口座・口座区分。
//     現在値・価格の日付・種類・業種・メモは配当カレンダーに無い／利用者の入力なので変更しない。
//   - 前回取り込んだが今回のファイルに無い銘柄は「削除候補」（売却済みの可能性）。削除するかは利用者が選ぶ。
//   - 手入力の銘柄（extKey なし）は、ひも付いたもの以外は一切変更しない。

export const DIVCAL_FORMAT = 'dividend-calendar-backup';
export const DIVCAL_VERSIONS = [1];
const MAX_HOLDINGS = 2000;

export const BROKER_LABEL = { rakuten: '楽天証券', sbi: 'SBI証券', employee: '持株会', monex: 'マネックス証券', matsui: '松井証券', au: 'auカブコム証券', smbc: 'SMBC日興証券', nomura: '野村證券', daiwa: '大和証券', mizuho: 'みずほ証券', other: 'その他' };
export const TAX_TYPE_LABEL = { nisa: 'NISA', taxable: '課税口座' };

export const brokerLabel = (b) => BROKER_LABEL[b] ?? (b || '証券会社未設定');
/** 配当カレンダーの account → MoneyPilot の taxType */
export const taxTypeOf = (account) => (account === 'nisa' ? 'nisa' : 'taxable');
export const groupKey = (broker, account) => `${broker || ''}:${taxTypeOf(account)}`;
export const groupLabel = (key) => {
  const [broker, tax] = key.split(':');
  return `${brokerLabel(broker)}・${TAX_TYPE_LABEL[tax]}`;
};
export const extKeyOf = (gkey, code) => `divcal:${gkey}:${code}`;

const round2 = (v) => Math.round(v * 100) / 100;
const isNonNegNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * JSON（オブジェクト）を検証して正規化する。形式が違えば例外。個々の不正な銘柄は skipped に理由を入れて除外。
 * 返り値: { exportedAt, holdings: [{ key, extKey, code, name, shares, avgCost, dividendPerShare, taxType, broker }], skipped: [string] }
 */
export function parseDividendCalendar(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('配当カレンダーの出力ファイルではありません。');
  if (obj.format !== DIVCAL_FORMAT) throw new Error('配当カレンダーの出力ファイルではありません（format が違います）。');
  if (!DIVCAL_VERSIONS.includes(obj.formatVersion)) throw new Error(`この形式のバージョン（${String(obj.formatVersion)}）には対応していません。MoneyPilot の更新が必要です。`);
  if (!Array.isArray(obj.holdings)) throw new Error('保有銘柄（holdings）がありません。');
  if (obj.holdings.length > MAX_HOLDINGS) throw new Error('銘柄数が多すぎます。');
  const skipped = [];
  const merged = new Map();
  obj.holdings.forEach((h, i) => {
    const where = `${i + 1}件目`;
    if (!h || typeof h !== 'object') { skipped.push(`${where}: 形式が不正`); return; }
    const code = String(h.code ?? '').normalize('NFKC').trim().toUpperCase();
    const name = String(h.name ?? '').normalize('NFKC').trim().slice(0, 80);
    if (!code || code.length > 20 || !/^[0-9A-Z.\-]+$/.test(code)) { skipped.push(`${where}: 証券コードが不正`); return; }
    if (!name) { skipped.push(`${where}（${code}）: 銘柄名がない`); return; }
    if (!isNonNegNum(h.shares)) { skipped.push(`${where}（${code}）: 数量が不正`); return; }
    const avg = h.averageCost == null || h.averageCost === '' ? 0 : h.averageCost;
    if (!isNonNegNum(avg)) { skipped.push(`${where}（${code}）: 平均取得単価が不正`); return; }
    const pays = Array.isArray(h.payments) ? h.payments : [];
    let dps = 0;
    for (const p of pays) {
      const amount = Array.isArray(p) ? p[2] : null;
      if (isNonNegNum(amount)) dps += amount;
    }
    const broker = typeof h.broker === 'string' ? h.broker.slice(0, 40) : '';
    const key = groupKey(broker, h.account);
    const extKey = extKeyOf(key, code);
    const prev = merged.get(extKey);
    if (prev) {
      // 同じ証券会社・区分・コードが複数行ある場合は合算（取得単価は数量で加重平均）
      const shares = prev.shares + h.shares;
      prev.avgCost = shares ? round2((prev.avgCost * prev.shares + avg * h.shares) / shares) : 0;
      prev.shares = shares;
      return;
    }
    merged.set(extKey, { key, extKey, code, name, shares: h.shares, avgCost: round2(avg), dividendPerShare: round2(dps), taxType: taxTypeOf(h.account), broker });
  });
  return { exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : '', holdings: [...merged.values()], skipped };
}

/** ファイル内の「証券会社 × 区分」の一覧 [{ key, label, count }] */
export function dividendCalendarGroups(parsed) {
  const m = new Map();
  for (const x of parsed.holdings) m.set(x.key, (m.get(x.key) ?? 0) + 1);
  return [...m.entries()].map(([key, count]) => ({ key, label: groupLabel(key), count }));
}

const FIELDS = [
  ['name', '銘柄名'], ['shares', '数量'], ['avgCost', '取得単価'], ['dividendPerShare', '1株配当'], ['accountId', '口座'], ['taxType', '口座区分'],
];

/**
 * 取り込み計画。accountOf(groupKey) → MoneyPilot の口座 ID。
 * 返り値: { add: [rec], update: [{ before, after, changes: [{field,label,from,to}] }], unchanged: [rec], remove: [rec] }
 * rec は保存するレコード（id は newId で採番。existing の id は維持）。
 */
export function planDividendCalendarImport(parsed, existing, accountOf, { newId }) {
  const byExt = new Map(existing.filter((x) => x.extKey).map((x) => [x.extKey, x]));
  const used = new Set();
  const add = [];
  const update = [];
  const unchanged = [];
  for (const x of parsed.holdings) {
    const accountId = accountOf(x.key) ?? null;
    let cur = byExt.get(x.extKey);
    if (!cur) {
      // 初回: 同じ口座・同じコードで、まだひも付いていない手入力の銘柄があればそれを使う
      cur = existing.find((e) => !e.extKey && !used.has(e.id) && e.code && e.code.toUpperCase() === x.code && e.accountId === accountId && (!e.taxType || e.taxType === x.taxType));
    }
    const vals = { name: x.name, shares: x.shares, avgCost: x.avgCost, dividendPerShare: x.dividendPerShare, accountId, taxType: x.taxType, extKey: x.extKey };
    if (!cur) {
      add.push({ id: newId('hold'), code: x.code, assetClass: 'stock_jp', price: 0, priceDate: '', sector: '', note: '', ...vals });
      continue;
    }
    used.add(cur.id);
    const after = { ...cur, ...vals };
    const changes = FIELDS.filter(([f]) => (cur[f] ?? null) !== (after[f] ?? null)).map(([field, label]) => ({ field, label, from: cur[field] ?? null, to: after[field] ?? null }));
    if (changes.length || cur.extKey !== x.extKey) update.push({ before: cur, after, changes });
    else unchanged.push(cur);
  }
  const keep = new Set(parsed.holdings.map((x) => x.extKey));
  const remove = existing.filter((e) => e.extKey && e.extKey.startsWith('divcal:') && !keep.has(e.extKey) && !used.has(e.id));
  return { add, update, unchanged, remove };
}
