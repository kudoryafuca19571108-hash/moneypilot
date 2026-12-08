// 金額はすべて「円の整数」で扱う。小数を持たないので浮動小数点誤差は発生しない。
// 割合・シミュレーションのように小数が避けられない計算は、表示・保存の直前に丸める。

const FULLWIDTH = /[０-９．，－＋]/g;
const FW_MAP = { '．': '.', '，': ',', '－': '-', '＋': '+' };

export function toHalfWidth(s) {
  return String(s).replace(FULLWIDTH, (c) => FW_MAP[c] ?? String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

/**
 * 文字列の金額を整数円に変換する。"1,234" "¥1,234" "△500" "(500)" "-1,234円" などに対応。
 * 解釈できなければ null。円未満は四捨五入（JPY では通常発生しない）。
 */
export function parseAmount(input) {
  if (typeof input === 'number') return Number.isFinite(input) ? Math.round(input) : null;
  if (input == null) return null;
  let s = toHalfWidth(String(input)).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/^[△▲]/.test(s)) { neg = true; s = s.slice(1); }
  s = s.replace(/[¥￥,\s円]/g, '');
  if (s.startsWith('-')) { neg = !neg; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const v = Math.round(Number(s));
  if (!Number.isSafeInteger(v)) return null;
  return neg ? -v : v;
}

export function isYen(v) {
  return Number.isSafeInteger(v);
}

const fmt = new Intl.NumberFormat('ja-JP');
export function formatYen(v, { sign = false, unit = true } = {}) {
  if (v == null || Number.isNaN(v)) return '—';
  const r = Math.round(v);
  const body = fmt.format(Math.abs(r));
  const pre = r < 0 ? '-' : sign && r > 0 ? '+' : '';
  return unit ? `${pre}¥${body}` : `${pre}${body}`;
}

/** 大きな金額を「1.2万」「3,456万」「1.23億」のように短く表示（グラフ軸用）。 */
export function formatYenShort(v) {
  const a = Math.abs(v);
  const s = v < 0 ? '-' : '';
  if (a >= 1e8) return `${s}${trim(a / 1e8, a >= 1e9 ? 1 : 2)}億`;
  if (a >= 1e4) return `${s}${trim(a / 1e4, a >= 1e6 ? 0 : 1)}万`;
  return `${s}${fmt.format(a)}`;
}
function trim(n, d) {
  return Number(n.toFixed(d)).toLocaleString('ja-JP', { maximumFractionDigits: d });
}

/** 比率（0〜1 以上もあり得る）。分母 0 は null。 */
export function ratio(num, den) {
  if (!den) return null;
  return num / den;
}

export function formatPct(r, digits = 1) {
  if (r == null || !Number.isFinite(r)) return '—';
  return `${(r * 100).toFixed(digits)}%`;
}

/** 整数の合計（安全整数の範囲を超えたら例外）。 */
export function sum(arr, f = (x) => x) {
  let t = 0;
  for (const x of arr) t += f(x);
  if (!Number.isSafeInteger(t)) throw new RangeError('金額の合計が扱える範囲を超えました');
  return t;
}

/** 比率で按分した金額を整数で返す（端数は最後の要素で調整し、合計を一致させる）。 */
export function allocate(total, weights) {
  const w = weights.reduce((a, b) => a + b, 0);
  if (!w) return weights.map(() => 0);
  const out = weights.map((x) => Math.floor((total * x) / w));
  const diff = total - out.reduce((a, b) => a + b, 0);
  out[out.length - 1] += diff;
  return out;
}
