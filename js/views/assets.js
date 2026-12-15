// 資産・負債。口座残高（取引から計算 + 評価額で補正）、推移・構成比・月別増減、保有銘柄。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, kpi, openSheet, field, moneyInput, select, toggle, toast, confirmDialog, empty, segmented, badge, iconButton, table } from '../ui/components.js';
import { lineChart, barChart, donut } from '../ui/charts.js';
import { app, txs, householdTxs, accountOptions, undoAction, currentYm } from '../services.js';
import { makeBalanceCalculator, netWorthFrom, netWorthSeries, lastMonths, byMonth } from '../core/ledger.js';
import { ACCOUNT_TYPES, ACCOUNT_GROUP_LABEL, HOLDING_CLASSES, normalizeAccount } from '../core/schema.js';
import { parseDividendCalendar, dividendCalendarGroups, planDividendCalendarImport, brokerLabel, TAX_TYPE_LABEL } from '../core/divcal.js';
import { pickFile } from '../ui/dom.js';
import { parseJsonFile } from '../core/backup.js';
import { formatYen, formatPct, parseAmount } from '../core/money.js';
import { formatYmJa, ymParts, formatDateJa, clampDate, parts, addMonths, isValidDate } from '../core/dates.js';
import { newId } from '../core/ids.js';

const view = { range: 12 };

// 保有銘柄は取得額（数量 × 平均取得単価）で管理する。現在値（時価）は使わない（保存済みの値は残す）。
export function holdingCost(hd) {
  return Math.round((hd.shares || 0) * (hd.avgCost || 0));
}
const holdingDividend = (hd) => Math.round((hd.shares || 0) * (hd.dividendPerShare || 0));

function render() {
  const store = app.store;
  const today = app.today();
  // 家計の口座だけ（おこづかいの口座は「おこづかい」画面。js/core/books.js）
  const accounts = store.list('accounts').filter((a) => a.book !== 'allowance');
  const all = householdTxs();
  const vals = store.list('valuations');
  const calc = makeBalanceCalculator(accounts, all, vals);
  const bal = (id) => calc.balanceAt(id, today);
  const nw = netWorthFrom(accounts, bal);
  const root = h('div', { class: 'page' });
  root.append(pageHeader('資産', { actions: [
    h('a', { class: 'btn btn-small', href: '#/accounts?new=1' }, icon('plus', { size: 16 }), '口座を追加'),
  ] }));

  const investTotal = nw.groups.invest;
  const cashTotal = nw.groups.cash;
  root.append(h('div', { class: 'kpi-row kpi-4' },
    kpi('総資産', formatYen(nw.assets)),
    kpi('総負債', formatYen(nw.liabilities), { tone: nw.liabilities ? 'neg' : '' }),
    kpi('純資産', formatYen(nw.net), { tone: nw.net >= 0 ? 'pos' : 'neg' }),
    kpi('現預金 : 投資', cashTotal + investTotal > 0 ? `${formatPct(cashTotal / (cashTotal + investTotal), 0)} : ${formatPct(investTotal / (cashTotal + investTotal), 0)}` : '—', { sub: `${formatYen(cashTotal)} / ${formatYen(investTotal)}` })));

  // 保有銘柄の取得額がまだ口座の残高に反映されていない口座（v0.9.0 より前に取り込んだデータなど）
  const hs = store.list('holdings');
  const unsynced = accounts.filter((a) => !a.archived && ACCOUNT_TYPES[a.type].group === 'invest'
    && hs.some((x) => x.accountId === a.id)
    && !vals.some((v) => v.accountId === a.id && v.source === 'holdings-cost')
    && bal(a.id) !== accountHoldingCost(a.id, hs));
  if (unsynced.length) {
    root.append(h('div', { class: 'notice notice-warn', id: 'holdings-sync-notice' }, icon('alert', { size: 18 }),
      h('span', null, `保有銘柄の取得額が、口座の残高に反映されていません（${unsynced.map((a) => a.name).join('、')}）。`),
      h('button', { type: 'button', class: 'btn btn-small', id: 'btn-holdings-sync', onclick: () => syncHoldingAccounts(unsynced) }, '残高に反映')));
  }
  const unlinked = hs.filter((x) => !x.accountId || !accounts.some((a) => a.id === x.accountId)).length;
  if (unlinked) {
    root.append(h('div', { class: 'notice notice-info' }, icon('alert', { size: 18 }),
      h('span', null, `証券口座が未設定の銘柄が ${unlinked} 件あります。銘柄を開いて証券口座を選ぶと、その口座の残高に取得額が反映されます。`)));
  }

  // 口座一覧（グループ別）
  const groups = ['cash', 'invest', 'other', 'debt'];
  const listCard = h('div', { class: 'acc-groups' });
  for (const g of groups) {
    const list = accounts.filter((a) => !a.archived && ACCOUNT_TYPES[a.type].group === g).sort((a, b) => a.order - b.order);
    if (!list.length) continue;
    const total = list.filter((a) => a.includeInNetWorth).reduce((s, a) => s + bal(a.id), 0);
    listCard.append(h('div', { class: 'acc-group' },
      h('div', { class: 'acc-group-head' }, h('h3', null, ACCOUNT_GROUP_LABEL[g]), h('span', { class: ['amount', g === 'debt' && total < 0 && 'tone-neg'] }, formatYen(g === 'debt' ? -total : total))),
      h('ul', { class: 'acc-list' }, list.map((a) => {
        const b = bal(a.id);
        const lastVal = vals.filter((v) => v.accountId === a.id).sort((x, y) => (x.date < y.date ? 1 : -1))[0];
        return h('li', null, h('button', { type: 'button', class: 'acc-row', onclick: () => accountSheet(a) },
          h('span', { class: 'acc-icon' }, icon(g === 'debt' ? 'card' : g === 'invest' ? 'trend' : a.type === 'bank' ? 'bank' : 'wallet', { size: 18 })),
          h('span', { class: 'acc-name' }, a.name, h('small', null, ACCOUNT_TYPES[a.type].label, lastVal ? ` ・ 評価 ${formatDateJa(lastVal.date)}` : '', !a.includeInNetWorth ? ' ・ 資産集計外' : '')),
          h('span', { class: ['amount', b < 0 && 'tone-neg'] }, g === 'debt' ? formatYen(-b) : formatYen(b)),
          icon('right', { size: 16 })));
      }))));
  }
  // ポイント（資産・純資産に含めない別枠。v0.13.0）
  const points = accounts.filter((a) => !a.archived && ACCOUNT_TYPES[a.type].group === 'points').sort((a, b) => a.order - b.order);
  const hasMain = accounts.some((a) => !a.archived && ACCOUNT_TYPES[a.type].group !== 'points');
  root.append(card('口座・資産', hasMain || !points.length ? listCard : empty('口座がありません', h('a', { class: 'btn', href: '#/accounts?new=1' }, '口座を追加')), { action: h('a', { href: '#/accounts', class: 'link-more' }, '管理', icon('right', { size: 16 })) }));
  if (points.length) {
    root.append(card('ポイント（資産に含めない）', h('div', { class: 'acc-groups', id: 'points-list' },
      h('div', { class: 'acc-group' },
        h('div', { class: 'acc-group-head' }, h('h3', null, '合計'), h('span', { class: 'amount' }, formatYen(nw.points))),
        h('ul', { class: 'acc-list' }, points.map((a) => {
          const b = bal(a.id);
          const lastVal = vals.filter((v) => v.accountId === a.id).sort((x, y) => (x.date < y.date ? 1 : -1))[0];
          return h('li', null, h('button', { type: 'button', class: 'acc-row', onclick: () => accountSheet(a) },
            h('span', { class: 'acc-icon' }, icon('wallet', { size: 18 })),
            h('span', { class: 'acc-name' }, a.name, h('small', null, ACCOUNT_TYPES[a.type].label, lastVal ? ` ・ 残高修正 ${formatDateJa(lastVal.date)}` : '')),
            h('span', { class: ['amount', b < 0 && 'tone-neg'] }, formatYen(b)),
            icon('right', { size: 16 })));
        }))),
      h('p', { class: 'small muted' }, '1 ポイント = 1 円として記録します。総資産・純資産・推移・資産構成には含めません。ポイントで支払った分は、入力画面の「支払元」でポイントの口座を選ぶと残高から減ります。'))));
  }

  // 推移
  const ym = currentYm();
  const months = lastMonths(ym, view.range);
  const series = netWorthSeries(accounts, all, vals, months, today);
  const labels = months.map((m) => (view.range > 24 ? `${String(ymParts(m).y).slice(2)}/${ymParts(m).m}` : `${ymParts(m).m}月`));
  const titles = months.map(formatYmJa);
  const rangeSeg = segmented([{ value: 12, label: '1年' }, { value: 24, label: '2年' }, { value: 60, label: '5年' }], view.range, (v) => { view.range = v; root.replaceWith(render()); }, { name: '期間' });
  root.append(h('div', { class: 'section-tools' }, rangeSeg));
  root.append(h('div', { class: 'grid-2' },
    card('総資産・純資産の推移', lineChart({ labels, titles, series: [
      { name: '総資産', cls: 's-assets', values: series.map((x) => x.assets) },
      { name: '純資産', cls: 's-net', values: series.map((x) => x.net) },
      { name: '負債', cls: 's-debt', values: series.map((x) => x.liabilities), dash: true },
    ] })),
    card('資産構成比', donut({ items: [
      { name: '現預金', value: Math.max(0, nw.groups.cash) },
      { name: '投資', value: Math.max(0, nw.groups.invest) },
      { name: 'その他資産', value: Math.max(0, nw.groups.other) },
    ], centerLabel: '総資産', centerValue: formatYen(nw.assets) }))));

  // 月別資産増減 = 収支 + その他（評価損益・集計対象外の取引など）
  const prevMonths = [addMonths(months[0], -1), ...months];
  const prevSeries = netWorthSeries(accounts, all, vals, [prevMonths[0]], today);
  const bm = byMonth(all, months);
  const changes = months.map((m, i) => (series[i].net - (i ? series[i - 1].net : prevSeries[0].net)));
  const cash = months.map((m) => bm.get(m).balance);
  const other = changes.map((c, i) => c - cash[i]);
  root.append(card('月別資産増減（純資産）', h('div', null,
    barChart({ labels, titles, stacked: true, series: [{ name: '収支', cls: 's-balance-bar', values: cash }, { name: '評価損益・その他', cls: 's-valuation', values: other }], line: { name: '純資産の増減', cls: 's-net', values: changes } }),
    h('p', { class: 'small muted' }, '「評価損益・その他」は、評価額の変動・集計対象外の取引・残高調整など、収支以外の要因による増減です。資産評価額の変動は収入・支出には含めません。'))));

  // 保有銘柄
  root.append(holdingsCard(accounts));
  return root;
}

function holdingsCard(accounts) {
  const store = app.store;
  const hs = store.list('holdings').sort((a, b) => holdingCost(b) - holdingCost(a));
  const cost = hs.reduce((s, x) => s + holdingCost(x), 0);
  const expDiv = hs.reduce((s, x) => s + holdingDividend(x), 0);
  const body = hs.length ? h('div', null,
    h('div', { class: 'kpi-row kpi-3' },
      kpi('取得額合計', formatYen(cost), { sub: '数量 × 平均取得単価' }),
      kpi('予想年間配当', formatYen(expDiv), { sub: '税引前' }),
      kpi('取得利回り', cost ? formatPct(expDiv / cost, 2) : '—', { sub: '予想配当 ÷ 取得額' })),
    table(['銘柄', '数量', '取得額', '予想配当', '利回り'], hs.map((x) => {
      const c = holdingCost(x);
      const d = holdingDividend(x);
      return { cells: [
        h('span', null, h('button', { type: 'button', class: 'link-btn', onclick: () => holdingSheet(x) }, x.code ? `${x.code} ` : '', x.name), x.taxType === 'nisa' ? [' ', badge('NISA', 'info')] : null),
        x.shares.toLocaleString('ja-JP'), formatYen(c), formatYen(d), c ? formatPct(d / c, 2) : '—',
      ] };
    }), { numeric: [1, 2, 3, 4] }),
    h('div', { class: 'form-actions' }, [...new Set(hs.map((x) => x.accountId).filter(Boolean))].map((accId) => {
      const a = store.get('accounts', accId);
      return a && h('button', { type: 'button', class: 'btn btn-small', onclick: () => recordFromHoldings(a) }, icon('check', { size: 16 }), `${a.name} の残高を取得額で記録`);
    }))) : empty('保有銘柄はまだありません。「配当カレンダーから読み込む」で取り込むと、取得額と予想配当を集計できます。');
  return card('保有銘柄（株式・投資信託）', h('div', null, body,
    h('div', { class: 'form-actions' }, h('button', { type: 'button', class: 'btn btn-small', id: 'btn-divcal-import', onclick: importDividendCalendar }, icon('upload', { size: 16 }), '配当カレンダーから読み込む'))),
  { action: h('button', { type: 'button', class: 'btn btn-small', onclick: () => holdingSheet(null) }, icon('plus', { size: 16 }), '銘柄を追加') });
}

/** 口座の保有銘柄の取得額の合計 */
const accountHoldingCost = (accountId, holdings) => holdings.filter((x) => x.accountId === accountId).reduce((s, x) => s + holdingCost(x), 0);

/** その日の評価額記録（取得額）を作る。同じ日に記録済みなら置き換える（1 日 1 件） */
function costValuationOp(accountId, value, note) {
  const today = app.today();
  const same = app.store.list('valuations').find((v) => v.accountId === accountId && v.date === today && v.source === 'holdings-cost');
  return { store: 'valuations', put: { ...(same ?? {}), id: same?.id ?? newId('val'), accountId, date: today, value, note, source: 'holdings-cost' } };
}

/** 保有銘柄の変更後に、関係する口座の本日の残高を取得額の合計で記録する操作（同じ commit に入れて、元に戻すも一緒に戻す） */
function costSyncOps(accountIds, holdingsAfter, note) {
  const accounts = app.store.list('accounts');
  return [...new Set(accountIds)].filter((id) => id && accounts.some((a) => a.id === id && ACCOUNT_TYPES[a.type].group === 'invest'))
    .map((id) => costValuationOp(id, accountHoldingCost(id, holdingsAfter), note));
}

/** 保有銘柄を変更したときの、変更後の保有銘柄一覧 */
function holdingsAfter(put, delId) {
  const m = new Map(app.store.list('holdings').map((x) => [x.id, x]));
  if (put) m.set(put.id, put);
  if (delId) m.delete(delId);
  return [...m.values()];
}

async function syncHoldingAccounts(list) {
  const hs = app.store.list('holdings');
  const ok = await confirmDialog('次の口座の本日の残高を、保有銘柄の取得額の合計で記録しますか？', {
    title: '保有銘柄を口座の残高に反映', confirmText: '反映する',
    detail: `${list.map((a) => `${a.name}: ${formatYen(accountHoldingCost(a.id, hs))}`).join('\n')}\n\n以後は、銘柄の追加・編集・削除と配当カレンダーの取り込みのたびに自動で反映します。口座内の現金（買付余力）は含みません。`,
  });
  if (!ok) return;
  await app.store.commit(list.map((a) => costValuationOp(a.id, accountHoldingCost(a.id, hs), '保有銘柄の取得額')), { label: '保有銘柄を残高に反映' });
  toast('口座の残高に反映しました', { action: undoAction });
}

async function recordFromHoldings(a) {
  const v = accountHoldingCost(a.id, app.store.list('holdings'));
  const ok = await confirmDialog(`${a.name} の本日の残高を ${formatYen(v)}（保有銘柄の取得額の合計）として記録しますか？`, { detail: '口座内の現金（買付余力）がある場合は、記録後に評価額を修正してください。' });
  if (!ok) return;
  await app.store.commit([costValuationOp(a.id, v, '保有銘柄の取得額')], { label: '評価額の記録' });
  toast('残高を記録しました', { action: undoAction });
}

export function holdingSheet(x) {
  const isNew = !x;
  const d = x ?? { id: newId('hold'), code: '', name: '', assetClass: 'stock_jp', accountId: null, shares: 0, avgCost: 0, price: 0, priceDate: app.today(), dividendPerShare: 0, sector: '', note: '' };
  const num = (v, attrs = {}) => h('input', { class: 'input', type: 'text', inputmode: 'decimal', value: v ? String(v) : '', ...attrs });
  const code = h('input', { class: 'input', value: d.code, maxlength: 20, placeholder: '例: 7203' });
  const name = h('input', { class: 'input', value: d.name, maxlength: 80, placeholder: '銘柄名' });
  const cls = select(Object.entries(HOLDING_CLASSES).map(([value, label]) => ({ value, label })), d.assetClass);
  const taxType = select([{ value: '', label: '（未設定）' }, ...Object.entries(TAX_TYPE_LABEL).map(([value, label]) => ({ value, label }))], d.taxType ?? '');
  const acc = select([{ value: '', label: '（未設定）' }, ...accountOptions({ filter: (a) => ACCOUNT_TYPES[a.type].group === 'invest' })], d.accountId ?? '');
  const shares = num(d.shares);
  const avg = num(d.avgCost);
  const dps = num(d.dividendPerShare);
  const note = h('input', { class: 'input', value: d.note ?? '', maxlength: 200 });
  const toNum = (el) => { const v = Number(String(el.value).normalize('NFKC').replace(/,/g, '')); return Number.isFinite(v) && v >= 0 ? v : NaN; };
  openSheet(isNew ? '銘柄を追加' : '銘柄を編集', h('div', null,
    h('div', { class: 'grid-2' }, field('証券コード', code), field('銘柄名', name)),
    h('div', { class: 'grid-2' }, field('種類', cls), field('証券口座', acc, { hint: '保存すると、この口座の本日の残高を保有銘柄の取得額の合計で記録します' })),
    field('口座区分', taxType, { hint: d.extKey ? '配当カレンダーから取り込んだ銘柄です。次回の取り込みで数量・取得単価・配当・口座は上書きされます' : '' }),
    h('div', { class: 'grid-2' }, field('保有数量（株・口）', shares), field('平均取得単価（円）', avg, { hint: '取得額 = 数量 × 平均取得単価 で管理します' })),
    field('1株あたり年間配当（円・税引前）', dps), field('メモ', note)), {
    actions: [
      !isNew && { label: '削除', danger: true, onClick: async () => {
        const sync = costSyncOps([x.accountId], holdingsAfter(null, d.id), '保有銘柄の削除（取得額）');
        await app.store.commit([{ store: 'holdings', del: d.id }, ...sync], { label: '銘柄の削除' });
        toast(sync.length ? '銘柄を削除しました（口座の残高も更新）' : '銘柄を削除しました', { action: undoAction });
      } },
      { label: 'キャンセル' },
      { label: '保存', primary: true, onClick: async () => {
        const rec = { ...d, code: code.value.trim(), name: name.value.trim(), assetClass: cls.value, accountId: acc.value || null, taxType: taxType.value || null, shares: toNum(shares), avgCost: toNum(avg) || 0, dividendPerShare: toNum(dps) || 0, note: note.value };
        if (!rec.name) { toast('銘柄名を入力してください', { type: 'error' }); return false; }
        if (!Number.isFinite(rec.shares)) { toast('保有数量を正しく入力してください', { type: 'error' }); return false; }
        const sync = costSyncOps([x?.accountId, rec.accountId], holdingsAfter(rec), isNew ? '保有銘柄の追加（取得額）' : '保有銘柄の編集（取得額）');
        try { await app.store.commit([{ store: 'holdings', put: rec }, ...sync], { label: isNew ? '銘柄の追加' : '銘柄の編集' }); } catch (e) { toast(e.message, { type: 'error' }); return false; }
        toast(sync.length ? '保存しました（口座の残高も取得額で更新）' : '保存しました', { action: undoAction });
        return true;
      } },
    ].filter(Boolean),
  });
}

function accountSheet(a) {
  const store = app.store;
  const today = app.today();
  const calc = makeBalanceCalculator(store.list('accounts'), txs(), store.list('valuations'));
  const b = calc.balanceAt(a.id, today);
  const isDebt = ACCOUNT_TYPES[a.type].cls === 'liability';
  const vals = store.list('valuations').filter((v) => v.accountId === a.id).sort((x, y) => (x.date < y.date ? 1 : -1));
  const content = h('div', null,
    h('div', { class: 'kpi-row kpi-2' }, kpi(isDebt ? '現在の残高（負債）' : '現在の残高', formatYen(isDebt ? -b : b), { tone: b < 0 && !isDebt ? 'neg' : '' }), kpi('種別', ACCOUNT_TYPES[a.type].label, { sub: a.institution })),
    a.type === 'credit_card' && cardInfo(a, calc),
    h('div', { class: 'form-actions' },
      h('a', { class: 'btn btn-small', href: `#/tx?account=${encodeURIComponent(a.id)}` }, icon('list', { size: 16 }), '取引を見る'),
      h('button', { type: 'button', class: 'btn btn-small', onclick: () => valuationSheet(a, b) }, icon('edit', { size: 16 }), a.valuation === 'snapshot' ? '評価額を記録' : '残高を修正'),
      h('a', { class: 'btn btn-small', href: `#/accounts?id=${encodeURIComponent(a.id)}` }, icon('settings', { size: 16 }), '口座の設定')),
    vals.length ? h('div', null, h('h3', { class: 'sub-title' }, a.valuation === 'snapshot' ? '評価額の記録' : '残高修正の記録'),
      h('ul', { class: 'plain-list' }, vals.slice(0, 24).map((v) => h('li', null, h('span', null, formatDateJa(v.date, { year: true })), h('span', { class: 'amount' }, formatYen(isDebt ? -v.value : v.value)), v.note && h('span', { class: 'muted small' }, v.note),
        iconButton('trash', '削除', async () => {
          await store.commit([{ store: 'valuations', del: v.id }], { label: '評価額の削除' });
          toast('削除しました', { action: undoAction });
          sh.close();
        }))))) : null,
    h('p', { class: 'small muted' }, a.valuation === 'snapshot'
      ? '評価額（時価）を記録した日以降の残高は「評価額 + その後の入出金」で計算します。評価額の変動は収支に含めません。'
      : '残高は「開始残高 + 取引」で計算しています。実際の残高とずれた場合は「残高を修正」で合わせられます（収支には影響しません）。'));
  const sh = openSheet(a.name, content, { wide: true });
}

function cardInfo(a, calc) {
  const c = a.card ?? {};
  const today = app.today();
  const { y, m, d } = parts(today);
  // 直近の締め日と、その締め分の支払日
  let close = clampDate(y, m, c.closingDay ?? 31);
  if (close >= today) { const p = ymParts(addMonths(`${y}-${String(m).padStart(2, '0')}`, -1)); close = clampDate(p.y, p.m, c.closingDay ?? 31); }
  const cy = parts(close);
  const payYm = addMonths(`${cy.y}-${String(cy.m).padStart(2, '0')}`, c.paymentMonthOffset ?? 1);
  const pp = ymParts(payYm);
  const payDate = clampDate(pp.y, pp.m, c.paymentDay ?? 27);
  const billed = -calc.balanceAt(a.id, close);
  const paid = txs().some((t) => t.type === 'transfer' && t.toAccountId === a.id && t.date > close && t.date <= payDate);
  const payFrom = c.paymentAccountId && app.store.get('accounts', c.paymentAccountId);
  return h('div', { class: 'notice notice-info' }, icon('card', { size: 18 }), h('div', null,
    h('div', null, `${formatDateJa(close)}締め分の請求見込み: `, h('strong', null, formatYen(Math.max(0, billed))), ` → ${formatDateJa(payDate)} 引き落とし`, paid ? badge('引き落とし登録済み', 'info') : null),
    h('div', { class: 'small muted' }, '締め日時点の利用残高から計算した見込みです。実際の請求額はカード会社の明細で確認してください。'),
    !paid && billed > 0 && h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => payCard(a, payFrom, billed, payDate) }, '引き落としを振替として登録')));
}

function payCard(card, from, amount, date) {
  const amt = moneyInput(amount);
  const dt = h('input', { type: 'date', class: 'input', value: date });
  const acc = select(accountOptions({ filter: (x) => x.id !== card.id }), from?.id ?? '');
  openSheet('カード引き落としの登録', h('div', null, field('引き落とし口座', acc), field('金額', amt), field('引き落とし日', dt),
    h('p', { class: 'small muted' }, '口座 → カードの「振替」として記録します。支出はカード利用時に計上済みのため、二重に計上されません。')), {
    actions: [{ label: 'キャンセル' }, { label: '登録', primary: true, onClick: async () => {
      const v = amt.getAmount();
      if (!v || v <= 0 || !acc.value || !isValidDate(dt.value)) { toast('入力内容を確認してください', { type: 'error' }); return false; }
      await app.store.commit([{ store: 'transactions', put: { id: newId('tx'), date: dt.value, type: 'transfer', amount: v, accountId: acc.value, toAccountId: card.id, categoryId: null, payee: `${card.name} 引き落とし`, memo: '', paymentMethod: '', excluded: false, tags: [], source: { kind: 'card-payment', ref: null } } }], { label: 'カード引き落としの登録' });
      toast('引き落としを登録しました', { action: undoAction });
      return true;
    } }],
  });
}

function valuationSheet(a, current) {
  const isDebt = ACCOUNT_TYPES[a.type].cls === 'liability';
  const amt = moneyInput(isDebt ? -current : current);
  const dt = h('input', { type: 'date', class: 'input', value: app.today() });
  const note = h('input', { class: 'input', maxlength: 200 });
  openSheet(a.valuation === 'snapshot' ? '評価額を記録' : '残高を修正', h('div', null,
    field(a.valuation === 'snapshot' ? (isDebt ? 'その日の終了時点の残高（借入額）' : 'その日の終了時点の残高・評価額') : (isDebt ? '現在の残高（借入額）' : '現在の残高'), amt), field('日付', dt), field('メモ', note),
    h('p', { class: 'small muted' }, a.valuation === 'snapshot'
      ? '記録した金額がその日の残高になります。差額は収入・支出には計上されません。'
      : '記録した金額が修正した時点の残高になります。この後に入力した取引は（同じ日付でも）修正後の残高に反映します。差額は収入・支出には計上されません。')), {
    actions: [{ label: 'キャンセル' }, { label: '記録', primary: true, onClick: async () => {
      const v = parseAmount(amt.value);
      if (v == null || !isValidDate(dt.value)) { toast('金額と日付を入力してください', { type: 'error' }); return false; }
      await app.store.commit([{ store: 'valuations', put: { id: newId('val'), accountId: a.id, date: dt.value, value: isDebt ? -v : v, note: note.value } }], { label: '評価額の記録' });
      toast('記録しました', { action: undoAction });
      return true;
    } }],
  });
}

export default { title: '資産', render };

// ---- 配当カレンダーからの取り込み ----
// 別アプリ「配当カレンダー」のバックアップ JSON を端末内で読み、保有銘柄を追加・更新する（外部通信なし）。
async function importDividendCalendar() {
  const file = await pickFile('.json,application/json');
  if (!file) return;
  let parsed;
  try {
    parsed = parseDividendCalendar(parseJsonFile(await file.text()));
  } catch (e) {
    toast(e.message, { type: 'error' });
    return;
  }
  if (!parsed.holdings.length) { toast('取り込める銘柄がありません', { type: 'error' }); return; }
  const store = app.store;
  const groups = dividendCalendarGroups(parsed);
  const saved = store.settings.dividendCalendarAccounts ?? {};
  const investAccounts = store.list('accounts').filter((a) => !a.archived && ACCOUNT_TYPES[a.type].group === 'invest');
  const newName = (key) => {
    const [broker, tax] = key.split(':');
    return `${brokerLabel(broker)}（${TAX_TYPE_LABEL[tax]}）`;
  };
  // 既定の口座: 前回の対応 → 名前が一致する既存の口座 → 新規作成
  const guess = (key) => {
    if (saved[key] && investAccounts.some((a) => a.id === saved[key])) return saved[key];
    const [broker, tax] = key.split(':');
    const bl = brokerLabel(broker);
    const hit = investAccounts.find((a) => a.name.includes(bl) && (tax === 'nisa') === /nisa/i.test(a.name));
    return hit?.id ?? '__new';
  };
  const sels = new Map(groups.map((g) => [g.key, select([
    { value: '__new', label: `新しい口座を作る：${newName(g.key)}` },
    ...investAccounts.map((a) => ({ value: a.id, label: a.name })),
  ], guess(g.key), { 'data-group': g.key, onchange: () => draw() })]));
  const accountOf = (key) => { const v = sels.get(key).value; return v === '__new' ? `new:${key}` : v; };
  const accName = (id) => (id?.startsWith('new:') ? newName(id.slice(4)) : store.get('accounts', id)?.name ?? '（未設定）');
  const removeChecks = new Map();
  const preview = h('div', { id: 'divcal-preview' });
  let recordBalance = true;
  let plan;
  const fmtVal = (c, v) => (v == null ? '—' : c.field === 'accountId' ? accName(v) : c.field === 'taxType' ? TAX_TYPE_LABEL[v] ?? v : typeof v === 'number' ? v.toLocaleString('ja-JP') : String(v));
  const draw = () => {
    plan = planDividendCalendarImport(parsed, store.list('holdings'), accountOf, { newId });
    const line = (x, extra) => h('li', null, h('span', null, `${x.code} ${x.name}`), x.taxType === 'nisa' ? [' ', badge('NISA', 'info')] : null, extra ? h('span', { class: 'small muted' }, ` ${extra}`) : null);
    // replaceChildren は null を文字列 "null" として挿入するため、表示しない欄（null）を除く
    preview.replaceChildren(...[
      h('p', { class: 'small', id: 'divcal-summary' }, `追加 ${plan.add.length} 件・更新 ${plan.update.length} 件・変更なし ${plan.unchanged.length} 件・削除候補 ${plan.remove.length} 件`),
      plan.add.length ? h('details', { open: true }, h('summary', null, `追加（${plan.add.length}）`), h('ul', { class: 'plain-list' }, plan.add.map((x) => line(x, `${x.shares.toLocaleString('ja-JP')}株 → ${accName(x.accountId)}`)))) : null,
      plan.update.length ? h('details', { open: true }, h('summary', null, `更新（${plan.update.length}）`), h('ul', { class: 'plain-list' }, plan.update.map((u) => line(u.after, u.changes.length ? u.changes.map((c) => `${c.label} ${fmtVal(c, c.from)}→${fmtVal(c, c.to)}`).join('、') : '配当カレンダーとひも付け')))) : null,
      plan.remove.length ? h('details', { open: true }, h('summary', null, `配当カレンダーに無い銘柄（${plan.remove.length}）`),
        h('p', { class: 'small muted' }, '前回取り込んだが今回のファイルに無い銘柄です（売却済みなど）。チェックした銘柄を削除します。'),
        h('ul', { class: 'plain-list' }, plan.remove.map((x) => {
          if (!removeChecks.has(x.id)) removeChecks.set(x.id, h('input', { type: 'checkbox', checked: true, 'data-remove': x.id }));
          return h('li', null, h('label', null, removeChecks.get(x.id), ` ${x.code} ${x.name}`));
        }))) : null,
      parsed.skipped.length ? h('details', null, h('summary', { class: 'tone-warn' }, `読み取れなかった行（${parsed.skipped.length}）`), h('ul', { class: 'plain-list small' }, parsed.skipped.map((s) => h('li', null, s)))) : null].filter(Boolean));
  };
  const exported = parsed.exportedAt && !Number.isNaN(Date.parse(parsed.exportedAt)) ? new Date(parsed.exportedAt).toLocaleString('ja-JP') : '';
  const body = h('div', null,
    h('p', { class: 'small muted' }, `配当カレンダーの出力${exported ? `（${exported}）` : ''}：${parsed.holdings.length} 銘柄。ファイルは端末内で読み込み、外部には送信しません。`),
    h('h3', { class: 'sub-title' }, '取り込み先の口座'),
    groups.map((g) => field(`${g.label}（${g.count} 銘柄）`, sels.get(g.key))),
    h('h3', { class: 'sub-title' }, '内容'),
    preview,
    toggle('取り込み先の口座の残高を、保有銘柄の取得額の合計で記録する', recordBalance, (v) => { recordBalance = v; }),
    h('p', { class: 'small muted' }, '数量・取得単価・年間の1株配当（税引前、支払予定の合計）・口座を反映します。保有銘柄は取得額（数量 × 平均取得単価）で管理します。口座内の現金（買付余力）は含まないため、ある場合は記録後に評価額を修正してください。'));
  draw();
  openSheet('配当カレンダーから読み込む', body, { wide: true, actions: [
    { label: 'キャンセル' },
    { label: '取り込む', primary: true, onClick: async () => {
      const ops = [];
      const created = new Map();
      const accounts = store.list('accounts');
      for (const g of groups) {
        if (sels.get(g.key).value !== '__new') continue;
        const a = normalizeAccount({ id: newId('acc'), name: newName(g.key), type: 'securities', order: accounts.length + created.size });
        created.set(`new:${g.key}`, a.id);
        ops.push({ store: 'accounts', put: a });
      }
      const fix = (r) => (created.has(r.accountId) ? { ...r, accountId: created.get(r.accountId) } : r);
      for (const r of plan.add) ops.push({ store: 'holdings', put: fix(r) });
      for (const u of plan.update) ops.push({ store: 'holdings', put: fix(u.after) });
      for (const x of plan.remove) if (removeChecks.get(x.id)?.checked) ops.push({ store: 'holdings', del: x.id });
      if (recordBalance) {
        // 取り込み後の保有銘柄（既存の手入力分も含む）で、取り込み先の口座ごとに取得額の合計を残高として記録
        const after = new Map(store.list('holdings').map((x) => [x.id, x]));
        for (const op of ops) if (op.store === 'holdings') { if (op.del) after.delete(op.del); else after.set(op.put.id, op.put); }
        const targets = new Set(groups.map((g) => fix({ accountId: accountOf(g.key) }).accountId));
        for (const accId of targets) ops.push(costValuationOp(accId, accountHoldingCost(accId, [...after.values()]), '配当カレンダーの取り込み（取得額）'));
      }
      if (!ops.length) { toast('変更はありません'); return true; }
      try {
        await store.commit(ops, { label: '配当カレンダーの取り込み' });
      } catch (e) { toast(e.message, { type: 'error' }); return false; }
      const map = { ...saved };
      for (const g of groups) { const v = sels.get(g.key).value; map[g.key] = v === '__new' ? created.get(`new:${g.key}`) : v; }
      await store.updateSettings({ dividendCalendarAccounts: map });
      toast(`保有銘柄を反映しました（追加 ${plan.add.length}・更新 ${plan.update.length}）`, { action: undoAction });
      return true;
    } },
  ] });
}
