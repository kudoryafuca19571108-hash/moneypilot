// 資産・負債。口座残高（取引から計算 + 評価額で補正）、推移・構成比・月別増減、保有銘柄。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, kpi, openSheet, field, moneyInput, select, toast, confirmDialog, empty, segmented, badge, iconButton, table } from '../ui/components.js';
import { lineChart, barChart, donut } from '../ui/charts.js';
import { app, txs, accountOptions, undoAction, currentYm } from '../services.js';
import { makeBalanceCalculator, netWorthFrom, netWorthSeries, lastMonths, byMonth } from '../core/ledger.js';
import { ACCOUNT_TYPES, ACCOUNT_GROUP_LABEL, HOLDING_CLASSES } from '../core/schema.js';
import { formatYen, formatPct, parseAmount } from '../core/money.js';
import { formatYmJa, ymParts, formatDateJa, clampDate, parts, addMonths, isValidDate } from '../core/dates.js';
import { newId } from '../core/ids.js';

const view = { range: 12 };

export function holdingValue(hd) {
  return Math.round((hd.shares || 0) * (hd.price || 0));
}

function render() {
  const store = app.store;
  const today = app.today();
  const accounts = store.list('accounts');
  const all = txs();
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
  root.append(card('口座・資産', accounts.some((a) => !a.archived) ? listCard : empty('口座がありません', h('a', { class: 'btn', href: '#/accounts?new=1' }, '口座を追加')), { action: h('a', { href: '#/accounts', class: 'link-more' }, '管理', icon('right', { size: 16 })) }));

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
  const hs = store.list('holdings').sort((a, b) => holdingValue(b) - holdingValue(a));
  const total = hs.reduce((s, x) => s + holdingValue(x), 0);
  const cost = hs.reduce((s, x) => s + Math.round((x.shares || 0) * (x.avgCost || 0)), 0);
  const expDiv = hs.reduce((s, x) => s + Math.round((x.shares || 0) * (x.dividendPerShare || 0)), 0);
  const body = hs.length ? h('div', null,
    h('div', { class: 'kpi-row kpi-3' }, kpi('評価額合計', formatYen(total)), kpi('評価損益', formatYen(total - cost, { sign: true }), { tone: total >= cost ? 'pos' : 'neg', sub: cost ? formatPct((total - cost) / cost) : '' }), kpi('予想年間配当（税引前）', formatYen(expDiv), { sub: total ? `利回り ${formatPct(expDiv / total, 2)}` : '' })),
    table(['銘柄', '数量', '評価額', '損益', '予想配当'], hs.map((x) => {
      const v = holdingValue(x);
      const c = Math.round((x.shares || 0) * (x.avgCost || 0));
      return { cells: [
        h('button', { type: 'button', class: 'link-btn', onclick: () => holdingSheet(x) }, x.code ? `${x.code} ` : '', x.name),
        x.shares.toLocaleString('ja-JP'), formatYen(v), h('span', { class: v >= c ? 'tone-pos' : 'tone-neg' }, formatYen(v - c, { sign: true })), formatYen(Math.round(x.shares * (x.dividendPerShare || 0))),
      ] };
    }), { numeric: [1, 2, 3, 4] }),
    h('div', { class: 'form-actions' }, [...new Set(hs.map((x) => x.accountId).filter(Boolean))].map((accId) => {
      const a = store.get('accounts', accId);
      return a && h('button', { type: 'button', class: 'btn btn-small', onclick: () => recordFromHoldings(a) }, icon('check', { size: 16 }), `${a.name} の評価額として記録`);
    }))) : empty('保有銘柄はまだありません。株式・投資信託を登録すると評価額と予想配当を集計できます。');
  return card('保有銘柄（株式・投資信託）', body, { action: h('button', { type: 'button', class: 'btn btn-small', onclick: () => holdingSheet(null) }, icon('plus', { size: 16 }), '銘柄を追加') });
}

async function recordFromHoldings(a) {
  const hs = app.store.list('holdings').filter((x) => x.accountId === a.id);
  const v = hs.reduce((s, x) => s + holdingValue(x), 0);
  const ok = await confirmDialog(`${a.name} の本日の評価額を ${formatYen(v)}（保有銘柄の合計）として記録しますか？`, { detail: '口座内の現金（買付余力）がある場合は、記録後に評価額を修正してください。' });
  if (!ok) return;
  await app.store.commit([{ store: 'valuations', put: { id: newId('val'), accountId: a.id, date: app.today(), value: v, note: '保有銘柄から計算' } }], { label: '評価額の記録' });
  toast('評価額を記録しました', { action: undoAction });
}

export function holdingSheet(x) {
  const isNew = !x;
  const d = x ?? { id: newId('hold'), code: '', name: '', assetClass: 'stock_jp', accountId: null, shares: 0, avgCost: 0, price: 0, priceDate: app.today(), dividendPerShare: 0, sector: '', note: '' };
  const num = (v, attrs = {}) => h('input', { class: 'input', type: 'text', inputmode: 'decimal', value: v ? String(v) : '', ...attrs });
  const code = h('input', { class: 'input', value: d.code, maxlength: 20, placeholder: '例: 7203' });
  const name = h('input', { class: 'input', value: d.name, maxlength: 80, placeholder: '銘柄名' });
  const cls = select(Object.entries(HOLDING_CLASSES).map(([value, label]) => ({ value, label })), d.assetClass);
  const acc = select([{ value: '', label: '（未設定）' }, ...accountOptions({ filter: (a) => ACCOUNT_TYPES[a.type].group === 'invest' })], d.accountId ?? '');
  const shares = num(d.shares);
  const avg = num(d.avgCost);
  const price = num(d.price);
  const priceDate = h('input', { class: 'input', type: 'date', value: d.priceDate ?? '' });
  const dps = num(d.dividendPerShare);
  const note = h('input', { class: 'input', value: d.note ?? '', maxlength: 200 });
  const toNum = (el) => { const v = Number(String(el.value).normalize('NFKC').replace(/,/g, '')); return Number.isFinite(v) && v >= 0 ? v : NaN; };
  openSheet(isNew ? '銘柄を追加' : '銘柄を編集', h('div', null,
    h('div', { class: 'grid-2' }, field('証券コード', code), field('銘柄名', name)),
    h('div', { class: 'grid-2' }, field('種類', cls), field('証券口座', acc)),
    h('div', { class: 'grid-2' }, field('保有数量（株・口）', shares), field('平均取得単価（円）', avg)),
    h('div', { class: 'grid-2' }, field('現在値（円）', price, { hint: '価格は手入力です（外部からの自動取得はしません）' }), field('価格の日付', priceDate)),
    field('1株あたり年間配当（円・税引前）', dps), field('メモ', note)), {
    actions: [
      !isNew && { label: '削除', danger: true, onClick: async () => {
        await app.store.commit([{ store: 'holdings', del: d.id }], { label: '銘柄の削除' });
        toast('銘柄を削除しました', { action: undoAction });
      } },
      { label: 'キャンセル' },
      { label: '保存', primary: true, onClick: async () => {
        const rec = { ...d, code: code.value.trim(), name: name.value.trim(), assetClass: cls.value, accountId: acc.value || null, shares: toNum(shares), avgCost: toNum(avg) || 0, price: toNum(price) || 0, priceDate: priceDate.value, dividendPerShare: toNum(dps) || 0, note: note.value };
        if (!rec.name) { toast('銘柄名を入力してください', { type: 'error' }); return false; }
        if (!Number.isFinite(rec.shares)) { toast('保有数量を正しく入力してください', { type: 'error' }); return false; }
        try { await app.store.commit([{ store: 'holdings', put: rec }], { label: isNew ? '銘柄の追加' : '銘柄の編集' }); } catch (e) { toast(e.message, { type: 'error' }); return false; }
        toast('保存しました', { action: undoAction });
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
    field(isDebt ? 'その日の終了時点の残高（借入額）' : 'その日の終了時点の残高・評価額', amt), field('日付', dt), field('メモ', note),
    h('p', { class: 'small muted' }, '記録した金額がその日の残高になります。差額は収入・支出には計上されません。')), {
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
