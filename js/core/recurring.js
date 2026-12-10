// 定期取引。nextDate（次回予定日）を持ち、今日までに到来した分を取引として生成する。
// 生成した取引には source.ref = '<定期ID>:<日付>' を付け、二重生成を防止する。

import { parts, clampDate, addMonths, ymParts, addDays, makeYm, periodOf } from './dates.js';
import { newId } from './ids.js';

/** rec の nextDate の次の予定日 */
export function advance(rec, date) {
  const { y, m } = parts(date);
  if (rec.frequency === 'weekly') return addDays(date, 7 * rec.interval);
  if (rec.frequency === 'yearly') {
    const ny = y + rec.interval;
    return clampDate(ny, rec.month ?? m, rec.dayOfMonth ?? parts(date).d);
  }
  const ym = addMonths(makeYm(y, m), rec.interval);
  const p = ymParts(ym);
  return clampDate(p.y, p.m, rec.dayOfMonth ?? parts(date).d);
}

/** 最初の予定日（startDate 以降で条件に合う最初の日） */
export function firstDate(rec) {
  const { y, m, d } = parts(rec.startDate);
  if (rec.frequency === 'weekly') return rec.startDate;
  if (rec.frequency === 'yearly') {
    const mm = rec.month ?? m;
    let c = clampDate(y, mm, rec.dayOfMonth ?? d);
    if (c < rec.startDate) c = clampDate(y + 1, mm, rec.dayOfMonth ?? d);
    return c;
  }
  let c = clampDate(y, m, rec.dayOfMonth ?? d);
  if (c < rec.startDate) {
    const p = ymParts(addMonths(makeYm(y, m), 1));
    c = clampDate(p.y, p.m, rec.dayOfMonth ?? d);
  }
  return c;
}

export function txFromTemplate(tpl, date, extra = {}) {
  return {
    id: newId('tx'),
    date,
    type: tpl.type,
    amount: tpl.amount,
    categoryId: tpl.type === 'transfer' ? null : tpl.categoryId ?? null,
    accountId: tpl.accountId,
    toAccountId: tpl.type === 'transfer' ? tpl.toAccountId : null,
    paymentMethod: tpl.paymentMethod ?? '',
    payee: tpl.payee ?? '',
    item: tpl.type === 'transfer' ? '' : tpl.item ?? '',
    memo: tpl.memo ?? '',
    excluded: !!tpl.excluded,
    tags: [],
    source: { kind: 'manual', ref: null },
    ...extra,
  };
}

/**
 * 到来済みの定期取引を生成。
 * @returns {{ops: Array, count: number}}
 */
export function generateDue(recurrings, existingTxs, today, { maxPerRec = 400 } = {}) {
  const refs = new Set(existingTxs.map((t) => t.source?.ref).filter(Boolean));
  const ops = [];
  let count = 0;
  for (const rec of recurrings) {
    if (!rec.active || !rec.autoPost) continue;
    let next = rec.nextDate;
    let n = 0;
    let changed = false;
    while (next <= today && (!rec.endDate || next <= rec.endDate) && n++ < maxPerRec) {
      const ref = `${rec.id}:${next}`;
      if (!refs.has(ref)) {
        ops.push({ store: 'transactions', put: txFromTemplate(rec.template, next, { recurringId: rec.id, source: { kind: 'recurring', ref } }) });
        refs.add(ref);
        count += 1;
      }
      next = advance(rec, next);
      changed = true;
    }
    if (changed) ops.push({ store: 'recurring', put: { ...rec, nextDate: next } });
  }
  return { ops, count };
}

/** 集計月 ym 内の予定日（from より後のもの）。予算の着地予測・予定一覧に使用。 */
export function occurrencesInMonth(rec, ym, afterDate = '') {
  const out = [];
  if (!rec.active) return out;
  let d = rec.nextDate;
  let guard = 0;
  while (periodOf(d) < ym && guard++ < 1000) d = advance(rec, d);
  while (periodOf(d) === ym && guard++ < 1000) {
    if (d > afterDate && (!rec.endDate || d <= rec.endDate)) out.push(d);
    d = advance(rec, d);
  }
  return out;
}

/** 月額換算（サブスク一覧用） */
export function monthlyEquivalent(rec) {
  const a = rec.template.amount;
  if (rec.frequency === 'weekly') return Math.round((a * 52) / 12 / rec.interval);
  if (rec.frequency === 'yearly') return Math.round(a / 12 / rec.interval);
  return Math.round(a / rec.interval);
}
