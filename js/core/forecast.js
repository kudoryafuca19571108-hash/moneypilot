// 将来資産シミュレーション（月次ステップ、年次で集計）。
// 前提（README にも記載）:
//  - 投資資産は毎月 (1+成長率)^(1/12) で成長。配当は 評価額×利回り/12 を毎月受取、税率控除後。
//  - 再投資する場合は配当を投資資産に加算（元本には含めない＝運用益）。しない場合は現預金に加算。
//  - 毎月の積立は月初に投資、ボーナス投資は毎年6月・12月に半額ずつ。
//  - 年間収入・支出を入力した場合: 現預金 += 収入 − 支出 − 投資額（その年の）。入力しない（0）場合、
//    積立原資は収入から別途出ている前提で現預金は配当（再投資なし時）と大型支出のみ増減する。
//  - 大型支出は該当年の12月に現預金から差し引く。
//  - インフレ・税制変更・取り崩しは考慮しない。結果は将来を保証するものではない。

export function simulate(p, sc, startYear) {
  const years = Math.max(1, Math.min(60, Math.floor(p.years)));
  const mg = Math.pow(1 + sc.growth, 1 / 12) - 1;
  const taxKeep = 1 - (p.dividendTaxRate ?? 0);
  let invest = p.investAssets;
  let principal = p.investAssets; // 投資元本（初期評価額を元本とみなす）
  let cash = p.cashAssets;
  let income = p.annualIncome;
  let expense = p.annualExpense;
  let divTotal = 0;
  const rows = [{ year: startYear, invest: Math.round(invest), principal: Math.round(principal), cash: Math.round(cash), total: Math.round(invest + cash), dividend: 0, gain: Math.round(invest - principal) }];
  for (let i = 1; i <= years; i++) {
    let yearDiv = 0;
    let yearInvest = 0;
    for (let mo = 1; mo <= 12; mo++) {
      invest += p.monthlyInvest;
      principal += p.monthlyInvest;
      yearInvest += p.monthlyInvest;
      if (mo === 6 || mo === 12) {
        invest += p.bonusInvest / 2;
        principal += p.bonusInvest / 2;
        yearInvest += p.bonusInvest / 2;
      }
      invest *= 1 + mg;
      const div = ((invest * sc.dividendYield) / 12) * taxKeep;
      yearDiv += div;
      if (p.reinvest) invest += div;
      else cash += div;
    }
    if (income || expense) cash += income - expense - yearInvest;
    const y = startYear + i;
    for (const b of p.bigExpenses ?? []) if (Number(b.year) === y) cash -= Number(b.amount) || 0;
    divTotal += yearDiv;
    income *= 1 + (p.incomeGrowth ?? 0);
    expense *= 1 + (p.expenseGrowth ?? 0);
    rows.push({
      year: y,
      invest: Math.round(invest),
      principal: Math.round(principal),
      cash: Math.round(cash),
      total: Math.round(invest + cash),
      dividend: Math.round(yearDiv),
      gain: Math.round(invest - principal),
    });
  }
  return { rows, dividendTotal: Math.round(divTotal) };
}

export function simulateAll(p, startYear) {
  const out = {};
  for (const [k, sc] of Object.entries(p.scenarios)) out[k] = { ...sc, ...simulate(p, sc, startYear) };
  return out;
}
