// 給与明細: 計算・集計と、PDF から取り出した文字の解析（DOM に依存しない純粋関数）。
//
// 保存形式（ストア payslips）:
//   { id, kind: 'salary'|'bonus', month: 'YYYY-MM'（明細の年月）, payDate, gross（総支給額）,
//     payMemo（支給内訳のメモ）, deductions: [{ name, amount }]（控除。名前は明細の表記のまま）,
//     net（差引支給額 = 振込額）, accountId, txId（連携した収入取引）, txAdopted（既存の取引を紐付けたか）, memo }
// 控除項目は名前で集計し、deductionGroup() で 社会保険料 / 税金 / その他 に分ける。

import { parseAmount } from './money.js';
import { parseDateFlexible, isValidYm, makeYm, parts, clampDate, ymOf } from './dates.js';

export const PAYSLIP_KINDS = { salary: '給与', bonus: '賞与' };
export const LABEL_CLASSES = {
  deduction: '控除',
  payment: '支給',
  gross: '総支給額',
  deductionTotal: '控除合計',
  net: '差引支給額',
  ignore: '対象外',
};
export const GROUP_LABEL = { social: '社会保険料', tax: '税金', other: 'その他の控除' };

const SOCIAL = /健康保険|健保|介護保険|厚生年金|年金保険|厚年|雇用保険|子ども・?子育て支援/;
const TAX = /所得税|住民税|市民税|県民税|都民税|府民税|道民税|町民税|村民税|区民税/;
// 小計・合計・勤怠・課税対象額など、控除そのものではない数値の項目名
const NOT_ITEM = /(小計|合計|累計|総額|計|日数|時間数?|回数)$|課税(対象|支給)|社会保険料?計|社保計/;

export const normalizeLabel = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, '').replace(/[:：]$/, '');

export function deductionGroup(name) {
  const n = normalizeLabel(name);
  if (SOCIAL.test(n)) return 'social';
  if (TAX.test(n)) return 'tax';
  return 'other';
}

export const sumDeductions = (deductions) => (deductions ?? []).reduce((s, d) => s + (d.amount || 0), 0);
export const computeNet = (gross, deductions) => (gross || 0) - sumDeductions(deductions);

/** 明細の金額の不整合（差引支給額 ≠ 総支給額 − 控除合計）。0 なら整合 */
export const netGap = (p) => p.net - computeNet(p.gross, p.deductions);

/** 前回の明細をもとに、翌月分の下書きを作る（金額・項目はそのまま。変わった所だけ直す運用） */
export function draftFromPrevious(prev, todayStr) {
  const base = prev?.month && isValidYm(prev.month) ? prev.month : ymOf(todayStr);
  const [y, m] = base.split('-').map(Number);
  const next = prev ? makeYm(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1) : base;
  const day = prev?.payDate ? parts(prev.payDate).d : 25;
  const [ny, nm] = next.split('-').map(Number);
  const deductions = (prev?.deductions ?? []).map((d) => ({ name: d.name, amount: d.amount }));
  const gross = prev?.gross ?? 0;
  return {
    kind: 'salary', month: next, payDate: clampDate(ny, nm, day), gross, payMemo: prev?.payMemo ?? '',
    deductions, net: computeNet(gross, deductions), accountId: prev?.accountId ?? null, memo: '',
  };
}

/** 年間集計（支給日の年で集計。源泉徴収票と同じ考え方） */
export function yearlyPayslipReport(payslips, year) {
  const list = payslips.filter((p) => p.payDate.startsWith(`${year}-`)).sort((a, b) => (a.payDate < b.payDate ? -1 : a.payDate > b.payDate ? 1 : 0));
  const byItem = new Map();
  const groups = { social: 0, tax: 0, other: 0 };
  const rows = list.map((p) => {
    const g = { social: 0, tax: 0, other: 0 };
    for (const d of p.deductions) {
      const grp = deductionGroup(d.name);
      g[grp] += d.amount;
      groups[grp] += d.amount;
      const k = normalizeLabel(d.name);
      const it = byItem.get(k) ?? { name: d.name, group: grp, total: 0, count: 0 };
      it.total += d.amount;
      it.count += 1;
      byItem.set(k, it);
    }
    return { id: p.id, kind: p.kind, month: p.month, payDate: p.payDate, gross: p.gross, ...g, deductionTotal: sumDeductions(p.deductions), net: p.net };
  });
  const order = { social: 0, tax: 1, other: 2 };
  return {
    rows,
    gross: rows.reduce((s, r) => s + r.gross, 0),
    deductionTotal: rows.reduce((s, r) => s + r.deductionTotal, 0),
    net: rows.reduce((s, r) => s + r.net, 0),
    groups,
    items: [...byItem.values()].sort((a, b) => order[a.group] - order[b.group] || b.total - a.total),
  };
}

// ---- PDF の文字の解析 ------------------------------------------------------
// 入力: [{ str, x, y, w, h }]（PDF 座標。y は上ほど大きい。pdf.js の getTextContent から作る）

const AMOUNT_RE = /^[△▲\-−]?[¥￥]?(\d{1,3}(,\d{3})+|\d+)円?$/;
const HEADER_RE = /^(支給|支給項目|支給の部|支給額|控除|控除項目|控除の部|控除額|勤怠|勤怠項目|勤怠の部)$/;

const isAmountText = (s) => AMOUNT_RE.test(s);
const amountOf = (s) => parseAmount(s.replace(/^−/, '-'));
const isLabelText = (s) => s.length >= 2 && s.length <= 24 && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}A-Za-z]/u.test(s) && !/\d{3,}/.test(s);

/** 文字片を「金額」と「文字」の単位に分ける（「健康保険 12,345」のような 1 片も分割する） */
export function tokenize(items) {
  const out = [];
  for (const it of items) {
    const raw = String(it.str ?? '').normalize('NFKC').trim();
    if (!raw) continue;
    const h = Math.max(it.h || 0, 1);
    const parts_ = raw.split(/\s+/);
    const total = raw.length;
    let offset = 0;
    for (const p of parts_) {
      const start = raw.indexOf(p, offset);
      offset = start + p.length;
      const x = it.x + (it.w || 0) * (start / total);
      const w = (it.w || 0) * (p.length / total);
      // 「健康保険12,345」のように文字と金額が続いている場合も分ける
      const m = p.match(/^(.*?[^\d,△▲¥￥\-−])([△▲\-−]?[¥￥]?\d[\d,]*円?)$/);
      if (m && !isAmountText(p) && isAmountText(m[2]) && isLabelText(m[1])) {
        const r = m[1].length / p.length;
        out.push({ text: m[1], x, y: it.y, w: w * r, h });
        out.push({ text: m[2], x: x + w * r, y: it.y, w: w * (1 - r), h });
      } else {
        out.push({ text: p, x, y: it.y, w, h });
      }
    }
  }
  return out.map((t) => ({ ...t, kind: isAmountText(t.text) ? 'num' : 'text', amount: isAmountText(t.text) ? amountOf(t.text) : null }));
}

const cy = (t) => t.y + t.h / 2;
const cx = (t) => t.x + t.w / 2;

/** 読み順（上から下、左から右）に並べた全文。年月・支給日の検出に使う */
export function readingText(tokens) {
  const rows = [];
  for (const t of [...tokens].sort((a, b) => cy(b) - cy(a))) {
    const row = rows.find((r) => Math.abs(r.y - cy(t)) < t.h * 0.5);
    if (row) row.items.push(t); else rows.push({ y: cy(t), items: [t] });
  }
  return rows.map((r) => r.items.sort((a, b) => a.x - b.x).map((t) => t.text).join(' ')).join('\n');
}

/**
 * 項目名と金額を組にする。金額ごとに「同じ行の左にある項目名」か「真上にある項目名」の近い方を選ぶ。
 * @returns {{label, amount, x, y}[]} 読み順
 */
export function pairLabels(tokens) {
  const nums = tokens.filter((t) => t.kind === 'num' && t.amount != null);
  const labels = tokens.filter((t) => t.kind === 'text' && isLabelText(t.text) && !HEADER_RE.test(t.text));
  const cand = [];
  for (const n of nums) {
    for (const l of labels) {
      const hh = Math.max(n.h, l.h);
      if (Math.abs(cy(n) - cy(l)) < hh * 0.6 && l.x + l.w <= n.x + hh * 0.5) {
        const dx = Math.max(0, n.x - (l.x + l.w));
        if (dx < hh * 40) cand.push({ n, l, score: dx });
      }
      const dy = cy(l) - cy(n);
      const overlap = Math.min(l.x + l.w, n.x + n.w) - Math.max(l.x, n.x);
      if (dy > hh * 0.6 && dy < hh * 3.5 && overlap > -hh * 0.5) cand.push({ n, l, score: dy + Math.abs(cx(l) - cx(n)) * 0.3 + hh * 0.5 });
    }
  }
  cand.sort((a, b) => a.score - b.score);
  const usedN = new Set();
  const usedL = new Set();
  const pairs = [];
  for (const c of cand) {
    if (usedN.has(c.n) || usedL.has(c.l)) continue;
    usedN.add(c.n);
    usedL.add(c.l);
    pairs.push({ label: c.l.text, amount: c.n.amount, x: c.l.x, y: c.l.y, h: c.l.h, w: c.l.w });
  }
  return pairs.sort((a, b) => (Math.abs(a.y - b.y) < a.h * 0.5 ? a.x - b.x : b.y - a.y));
}

/** 見出し（支給・控除・勤怠）の位置から、項目が属する欄を推定する */
function sectionOf(pair, headers) {
  let best = null;
  let bestScore = Infinity;
  for (const hd of headers) {
    const d = cy(hd) - (pair.y + pair.h / 2); // 正: 見出しが上
    if (d < -pair.h * 2) continue; // 見出しが項目より大きく下にあるものは別の欄
    // 左端に縦に並ぶ見出し（行の帯ごと）と、表の上に置かれた見出し（左右に並ぶ表）の両方に対応するため、
    // 縦の距離を主に、横の距離を補助的に使う
    const score = Math.abs(d) + Math.abs(cx(hd) - (pair.x + pair.w / 2)) * 0.2;
    if (score < bestScore) { bestScore = score; best = hd; }
  }
  if (!best) return null;
  if (/^支給/.test(best.text)) return 'payment';
  if (/^控除/.test(best.text)) return 'deduction';
  if (/^勤怠/.test(best.text)) return 'ignore';
  return null;
}

/** 項目名の分類。learned（利用者が以前に付けた分類）を最優先し、次に一般的な名称、最後に見出しの位置 */
export function classifyLabel(label, { learned = {}, section = null } = {}) {
  const n = normalizeLabel(label);
  if (learned[n] && LABEL_CLASSES[learned[n]]) return { cls: learned[n], by: 'learned' };
  if (/^(総支給額?|支給(額)?合計|総支給合計|支給総額)$/.test(n)) return { cls: 'gross', by: 'name' };
  if (/^(控除(額)?合計|控除総額|総控除額?)$/.test(n)) return { cls: 'deductionTotal', by: 'name' };
  if (/^(差引支給額?|差引(支給)?合計|差引額|差引振込額|手取り?額?|(銀行|口座)?振込(支給)?額|振込金額)$/.test(n)) return { cls: 'net', by: 'name' };
  if (NOT_ITEM.test(n)) return { cls: 'ignore', by: 'name' };
  if (SOCIAL.test(n) || TAX.test(n)) return { cls: 'deduction', by: 'name' };
  if (section) return { cls: section, by: 'section' };
  return { cls: 'ignore', by: 'unknown' };
}

/**
 * PDF の文字片から明細の候補を作る。
 * @returns {{ pairs:[{label, amount, cls, by}], kind, month, payDate, text }}
 */
export function parsePayslipItems(items, { learned = {} } = {}) {
  const tokens = tokenize(items);
  const headers = tokens.filter((t) => t.kind === 'text' && HEADER_RE.test(t.text));
  const pairs = pairLabels(tokens).map((p) => ({ ...p, ...classifyLabel(p.label, { learned, section: sectionOf(p, headers) }) }));
  const text = readingText(tokens);
  return { pairs, text, ...detectHeader(text) };
}

/** 全文から明細の種別・年月・支給日を探す */
export function detectHeader(text) {
  const t = String(text).normalize('NFKC').replace(/[ \t]+/g, '');
  const kind = /賞与|ボーナス/.test(t) ? 'bonus' : 'salary';
  let month = null;
  let m = t.match(/(\d{4})年(\d{1,2})月分?/);
  if (m) month = makeYm(Number(m[1]), Number(m[2]));
  if (!month && (m = t.match(/令和(\d{1,2}|元)年(\d{1,2})月/))) month = makeYm(2018 + (m[1] === '元' ? 1 : Number(m[1])), Number(m[2]));
  if (month && !isValidYm(month)) month = null;
  let payDate = null;
  const d = t.match(/支給日[^\d令R]{0,4}((\d{4}|令和(\d{1,2}|元)|R\d{1,2})[年/.\-]\d{1,2}[月/.\-]\d{1,2}日?)/);
  if (d) payDate = parseDateFlexible(d[1].replace('令和元', '令和1'));
  return { kind, month, payDate };
}

/** 分類済みの組から明細の下書きと検算結果を作る */
export function buildFromPairs(pairs) {
  const pick = (cls) => pairs.find((p) => p.cls === cls)?.amount ?? null;
  const payments = pairs.filter((p) => p.cls === 'payment');
  const deductions = pairs.filter((p) => p.cls === 'deduction').map((p) => ({ name: normalizeLabel(p.label), amount: p.amount }));
  const grossPrinted = pick('gross');
  const gross = grossPrinted ?? payments.reduce((s, p) => s + p.amount, 0);
  const dedPrinted = pick('deductionTotal');
  const netPrinted = pick('net');
  const dedSum = sumDeductions(deductions);
  const checks = [];
  if (dedPrinted != null) checks.push({ ok: dedPrinted === dedSum, msg: dedPrinted === dedSum ? `控除の合計 ${dedSum.toLocaleString()} 円が明細の控除合計と一致` : `控除の合計 ${dedSum.toLocaleString()} 円 ≠ 明細の控除合計 ${dedPrinted.toLocaleString()} 円（項目の分類を確認してください）` });
  if (grossPrinted != null && payments.length) {
    const ps = payments.reduce((s, p) => s + p.amount, 0);
    checks.push({ ok: ps === grossPrinted, msg: ps === grossPrinted ? '支給項目の合計が総支給額と一致' : `支給項目の合計 ${ps.toLocaleString()} 円 ≠ 総支給額 ${grossPrinted.toLocaleString()} 円` });
  }
  const net = netPrinted ?? gross - dedSum;
  if (netPrinted != null) checks.push({ ok: netPrinted === gross - dedSum, msg: netPrinted === gross - dedSum ? '総支給額 − 控除 = 差引支給額 で一致' : `総支給額 − 控除 = ${(gross - dedSum).toLocaleString()} 円 ≠ 差引支給額 ${netPrinted.toLocaleString()} 円` });
  if (grossPrinted == null && !payments.length) checks.push({ ok: false, msg: '総支給額が見つかりません' });
  const payMemo = payments.map((p) => `${normalizeLabel(p.label)} ${p.amount.toLocaleString()}`).join('\n');
  return { gross, deductions, net, payMemo, checks };
}
