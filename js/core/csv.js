// CSV の読み書き（RFC 4180 準拠。ダブルクォート・改行入りセル・CRLF 対応）。

/** バイト列を文字列に。BOM があれば UTF-8、UTF-8 として不正なら Shift_JIS とみなす。 */
export function decodeText(buf, encoding = 'auto') {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (encoding === 'utf-8' || encoding === 'shift_jis') return new TextDecoder(encoding).decode(bytes).replace(/^﻿/, '');
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('shift_jis').decode(bytes);
  }
}

export function parseCSV(text, { delimiter = 'auto', maxRows = 200000 } = {}) {
  const s = text.replace(/^﻿/, '');
  let d = delimiter;
  if (d === 'auto') {
    const first = s.slice(0, s.indexOf('\n') >>> 0 || 1000);
    d = (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? '\t' : ',';
  }
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === d) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      if (rows.length > maxRows) throw new Error(`行数が多すぎます（上限 ${maxRows} 行）`);
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

/** 表計算ソフトで開いたときに数式として解釈されないよう、文字列セルの先頭の = + - @ を無害化する。 */
function guard(v) {
  if (typeof v === 'number') return String(v);
  const s = String(v ?? '');
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

export function toCSV(rows) {
  return rows.map((r) => r.map((v) => {
    const s = guard(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\r\n');
}

export function normHeader(h) {
  return String(h ?? '').normalize('NFKC').replace(/\s/g, '').replace(/[()（）]/g, '');
}
