// ポイント併用の支払い（v0.15.0）。
// 1 回の支払いを「支払元の口座の支出（総額 − ポイント）」と「ポイントの口座の支出（使ったポイント）」の 2 件の取引で記録し、
// 同じ pairId で結ぶ。どちらも普通の取引なので、残高・収支・予算・分析・CSV は既存の計算のまま正しくなる
// （古い版で開いても 2 件の取引として扱える）。編集・削除は入力画面・deleteTransactions で 2 件まとめて行う。
import { isPointsAccount } from './books.js';

/** 同じ pairId の相手の取引（なければ null） */
export function pairPartner(t, txs) {
  if (!t?.pairId) return null;
  return txs.find((x) => x.pairId === t.pairId && x.id !== t.id) ?? null;
}

/**
 * ポイント併用の 2 件から { main, points } を返す。成り立たない組（支出でない・ポイントの口座が片方だけでない）は null。
 * accountOf: (id) => 口座
 */
export function splitParts(t, txs, accountOf) {
  const p = pairPartner(t, txs);
  if (!p || t.type !== 'expense' || p.type !== 'expense') return null;
  const tp = isPointsAccount(accountOf(t.accountId));
  const pp = isPointsAccount(accountOf(p.accountId));
  if (tp === pp) return null;
  return tp ? { main: p, points: t } : { main: t, points: p };
}

/** 入力のチェック。問題があればメッセージ、なければ null */
export function splitError({ total, points, mainAccount, pointsAccount }) {
  if (!pointsAccount || !isPointsAccount(pointsAccount)) return 'ポイントの口座を選択してください';
  if (isPointsAccount(mainAccount)) return 'ポイントを併用するときは、支払元にポイント以外の口座を選んでください';
  if (!Number.isSafeInteger(points) || points <= 0) return '使ったポイントを入力してください（1 以上の整数）';
  if (points >= total) return '使ったポイントは支払総額より少なくしてください（全額ポイントなら支払元にポイントの口座を選びます）';
  if ((mainAccount.book ?? 'household') !== (pointsAccount.book ?? 'household')) return 'ポイントの口座は支払元と同じ帳簿（家計／おこづかい）のものを選んでください';
  return null;
}

/**
 * 2 件の取引を作る。base は支払元の取引（amount は総額）。
 * opts: { points, pointsAccountId, pointsId, pairId, pointsCreatedAt }
 */
export function buildSplit(base, { points, pointsAccountId, pointsId, pairId, pointsCreatedAt }) {
  const main = { ...base, amount: base.amount - points, pairId };
  const pt = {
    ...base, id: pointsId, accountId: pointsAccountId, amount: points, paymentMethod: 'ポイント', pairId,
    recurringId: undefined, linkId: undefined, createdAt: pointsCreatedAt,
  };
  for (const k of ['recurringId', 'linkId', 'createdAt']) if (pt[k] === undefined) delete pt[k];
  return [main, pt];
}
