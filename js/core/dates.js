// 日付は端末ローカル時刻の 'YYYY-MM-DD' 文字列で保存する（タイムゾーンずれを避けるため Date のまま保存しない）。
// 年月は 'YYYY-MM'。

import { toHalfWidth } from './money.js';

const pad = (n, w = 2) => String(n).padStart(w, '0');

export function fmtDate(y, m, d) {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

export function today(now = new Date()) {
  return fmtDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function isLeapYear(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y, m) {
  return [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

export function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  return y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

export function isValidYm(s) {
  return typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
}

export function parts(s) {
  const [y, m, d] = s.split('-').map(Number);
  return { y, m, d };
}

export function ymOf(date) {
  return date.slice(0, 7);
}

export function yearOf(date) {
  return Number(date.slice(0, 4));
}

export function ymParts(ym) {
  const [y, m] = ym.split('-').map(Number);
  return { y, m };
}

export function makeYm(y, m) {
  return `${pad(y, 4)}-${pad(m)}`;
}

export function addMonths(ym, n) {
  const { y, m } = ymParts(ym);
  const idx = y * 12 + (m - 1) + n;
  return makeYm(Math.floor(idx / 12), (idx % 12) + 1);
}

/** 月末を超える日は月末に丸める（31日指定 → 2月は28/29日）。 */
export function clampDate(y, m, d) {
  return fmtDate(y, m, Math.min(d, daysInMonth(y, m)));
}

export function addDays(date, n) {
  const { y, m, d } = parts(date);
  const dt = new Date(y, m - 1, d + n);
  return fmtDate(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
}

export function addMonthsToDate(date, n, anchorDay) {
  const { d } = parts(date);
  const ym = addMonths(ymOf(date), n);
  const { y, m } = ymParts(ym);
  return clampDate(y, m, anchorDay ?? d);
}

export function monthStart(ym) {
  return `${ym}-01`;
}

export function monthEnd(ym) {
  const { y, m } = ymParts(ym);
  return fmtDate(y, m, daysInMonth(y, m));
}

// ---- 集計期間（月の開始日） ----
// 家計の集計（収支・予算・レポート・取引一覧・純資産推移）は「集計月」単位で行う。
// 開始日 s = 1 なら暦月。s > 1 なら「前月 s 日〜当月 s-1 日」を当月とする（例: s=25 → 11/25〜12/24 が 12 月）。
// 土日祝でも開始日は前後にずらさない。給与明細の対象月・カードの締め日・配当の年集計は暦のまま（ymOf を使う）。
let periodStartDay = 1;

/** 開始日として有効な値（1〜28 の整数）に丸める。29〜31 日は存在しない月があるため受け付けない。 */
export function normalizeStartDay(n) {
  const v = Number(n);
  return Number.isInteger(v) && v >= 1 && v <= 28 ? v : 1;
}

export function setPeriodStartDay(n) {
  periodStartDay = normalizeStartDay(n);
}

export function getPeriodStartDay() {
  return periodStartDay;
}

/** 日付が属する集計月 'YYYY-MM' */
export function periodOf(date, s = periodStartDay) {
  const ym = date.slice(0, 7);
  return s > 1 && Number(date.slice(8, 10)) >= s ? addMonths(ym, 1) : ym;
}

/** 集計月の初日 */
export function periodStart(ym, s = periodStartDay) {
  if (s <= 1) return monthStart(ym);
  const { y, m } = ymParts(addMonths(ym, -1));
  return fmtDate(y, m, s);
}

/** 集計月の最終日 */
export function periodEnd(ym, s = periodStartDay) {
  if (s <= 1) return monthEnd(ym);
  const { y, m } = ymParts(ym);
  return fmtDate(y, m, s - 1);
}

/** 集計月の日数 */
export function periodDays(ym, s = periodStartDay) {
  return diffDays(periodStart(ym, s), periodEnd(ym, s)) + 1;
}

/** 「11/25〜12/24」。暦月なら空文字 */
export function periodRangeJa(ym, s = periodStartDay) {
  if (s <= 1) return '';
  const a = parts(periodStart(ym, s));
  const b = parts(periodEnd(ym, s));
  return `${a.m}/${a.d}〜${b.m}/${b.d}`;
}

/** 集計期間の表示。暦月なら「2026年12月」、開始日ありなら「2026年12月（11/25〜12/24）」 */
export function formatPeriodJa(ym, s = periodStartDay) {
  return s <= 1 ? formatYmJa(ym) : `${formatYmJa(ym)}（${periodRangeJa(ym, s)}）`;
}

/** from〜to（両端含む）の年月リスト */
export function ymRange(fromYm, toYm) {
  const out = [];
  let cur = fromYm;
  let guard = 0;
  while (cur <= toYm && guard++ < 1200) {
    out.push(cur);
    cur = addMonths(cur, 1);
  }
  return out;
}

export function compareDate(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 2つの日付の差（日数） b - a */
export function diffDays(a, b) {
  const pa = parts(a);
  const pb = parts(b);
  const ta = Date.UTC(pa.y, pa.m - 1, pa.d);
  const tb = Date.UTC(pb.y, pb.m - 1, pb.d);
  return Math.round((tb - ta) / 86400000);
}

/**
 * いろいろな表記の日付を 'YYYY-MM-DD' に変換。対応: 2026/1/5, 2026-01-05, 2026.1.5,
 * 2026年1月5日, 20260105, R8.1.5（令和）。解釈できなければ null。
 */
export function parseDateFlexible(input) {
  if (input == null) return null;
  let s = toHalfWidth(String(input)).trim();
  if (!s) return null;
  s = s.replace(/\s.*$/, ''); // 時刻部分を除去
  let m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
  if (!m) {
    const c = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (c) m = c;
  }
  if (!m) {
    const r = s.match(/^[RrＲ令和]+(\d{1,2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
    if (r) m = [r[0], String(2018 + Number(r[1])), r[2], r[3]];
  }
  if (!m) return null;
  const out = fmtDate(Number(m[1]), Number(m[2]), Number(m[3]));
  return isValidDate(out) ? out : null;
}

export function formatDateJa(date, { year = false, weekday = true } = {}) {
  if (!isValidDate(date)) return date ?? '';
  const { y, m, d } = parts(date);
  const wd = '日月火水木金土'[new Date(y, m - 1, d).getDay()];
  return `${year ? `${y}/` : ''}${m}/${d}${weekday ? `(${wd})` : ''}`;
}

export function formatYmJa(ym) {
  const { y, m } = ymParts(ym);
  return `${y}年${m}月`;
}
