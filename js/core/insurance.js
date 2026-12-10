// 保険の契約メモ。保険料の年額換算と、保険料を定期取引として記録するための定期取引レコードの作成。
import { addDays, parts } from './dates.js';
import { firstDate } from './recurring.js';

export const INSURANCE_KINDS = {
  life: '生命保険', medical: '医療保険', cancer: 'がん保険', income: '収入保障・就業不能', education: '学資保険',
  pension: '個人年金', auto: '自動車保険', fire: '火災・地震保険', accident: '傷害・賠償', other: 'その他',
};
export const PREMIUM_CYCLES = { month: '月払い', half: '半年払い', year: '年払い', once: '一時払い・払込済み' };
export const INSURANCE_STATUS = { active: '契約中', ended: '解約・満期' };

/** 添付できるファイル（スキャン画像・PDF） */
export const ATTACH_MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
export const ATTACH_MAX_BYTES = 8 * 1024 * 1024; // 1 ファイル（画像は縮小後）
export const ATTACH_TOTAL_MAX_BYTES = 50 * 1024 * 1024; // 添付の合計（バックアップの上限 100MB に収めるため）

/** 保険料の年額（一時払い・払込済みは 0） */
export function annualPremium(ins) {
  const p = Number.isSafeInteger(ins.premium) ? ins.premium : 0;
  return { month: p * 12, half: p * 2, year: p, once: 0 }[ins.cycle] ?? 0;
}

/** 契約中の保険の年間保険料の合計 */
export function annualPremiumTotal(list) {
  return list.filter((x) => x.status !== 'ended').reduce((s, x) => s + annualPremium(x), 0);
}

/** 定期取引と連携できるか（保険料・支払口座・周期がそろっている） */
export function canLinkRecurring(ins) {
  return ins.cycle !== 'once' && Number.isSafeInteger(ins.premium) && ins.premium > 0 && !!ins.accountId && Number.isInteger(ins.payDay) && ins.payDay >= 1 && ins.payDay <= 31
    && (ins.cycle === 'month' || (Number.isInteger(ins.payMonth) && ins.payMonth >= 1 && ins.payMonth <= 12));
}

/**
 * 保険料の定期取引レコード。prev（既存の連携先）があれば ID と次回日を引き継ぐ（支払日・周期を変えた場合だけ次回日を作り直す）。
 * 新しく作る・作り直すときは明日以降の最初の支払日から（今日以前の分をさかのぼって記録しない）。
 */
export function insuranceRecurring(ins, prev, today, newIdFn) {
  const frequency = ins.cycle === 'year' ? 'yearly' : 'monthly';
  const interval = ins.cycle === 'half' ? 6 : 1;
  const month = ins.cycle === 'month' ? null : ins.payMonth;
  const base = {
    id: prev?.id ?? newIdFn('rec'),
    name: `保険料: ${[ins.company, ins.name].filter(Boolean).join(' ')}`.slice(0, 80),
    active: ins.status !== 'ended',
    autoPost: prev?.autoPost ?? true,
    frequency, interval, dayOfMonth: ins.payDay, month,
    endDate: ins.endDate || null,
    isSubscription: false,
    insuranceId: ins.id,
    template: { type: 'expense', amount: ins.premium, categoryId: ins.categoryId ?? null, accountId: ins.accountId, toAccountId: null, payee: ins.company ?? '', memo: ins.name ?? '', paymentMethod: '', excluded: false },
  };
  const sameSchedule = prev && prev.frequency === frequency && prev.interval === interval && prev.dayOfMonth === ins.payDay && (prev.month ?? null) === month;
  if (sameSchedule) return { ...prev, ...base, startDate: prev.startDate, nextDate: prev.nextDate };
  const start = addDays(today, 1);
  const rec = { ...base, startDate: start };
  if (ins.cycle === 'half') {
    // 半年払い: payMonth と 6 か月後の 2 回。明日以降で最初に来る方から
    const { y } = parts(start);
    const cands = [];
    for (const yy of [y, y + 1]) for (const m of [ins.payMonth, ((ins.payMonth + 5) % 12) + 1]) cands.push(firstDate({ ...rec, frequency: 'yearly', month: m, startDate: `${yy}-01-01` }));
    rec.nextDate = cands.filter((d) => d >= start).sort()[0];
    rec.month = null;
  } else {
    rec.nextDate = firstDate(rec);
  }
  return rec;
}
