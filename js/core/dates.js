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
