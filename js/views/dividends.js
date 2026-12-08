// 配当金管理。配当レコードが正。家計簿（収支）へは「連携した収入取引」を1件だけ自動生成し、二重計上を防ぐ。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, kpi, progress, openSheet, field, select, moneyInput, toggle, toast, confirmDialog, empty, badge, table } from '../ui/components.js';
import { barChart } from '../ui/charts.js';
import { app, accountOptions, accountName, saveDividend, deleteDividend } from '../services.js';
import { formatYen, formatPct } from '../core/money.js';
import { formatDateJa, isValidDate, ymRange, makeYm, ymParts } from '../core/dates.js';
import { newId } from '../core/ids.js';
import { ACCOUNT_TYPES } from '../core/schema.js';

const st = { year: null };

function render() {
  const store = app.store;
  st.year ??= Number(app.today().slice(0, 4));
  const year = st.year;
  const all = store.list('dividends');
  const list = all.filter((d) => d.date.startsWith(`${year}-`)).sort((a, b) => (a.date < b.date ? 1 : -1));
  const gross = list.reduce((s, d) => s + d.gross, 0);
  const net = list.reduce((s, d) => s + d.net, 0);
  const tax = list.reduce((s, d) => s + d.tax, 0);
  const goal = store.settings.dividendGoalAnnual || 0;
  const months = ymRange(makeYm(year, 1), makeYm(year, 12));
  const prevYear = all.filter((d) => d.date.startsWith(`${year - 1}-`));
  const root = h('div', { class: 'page' }, pageHeader('配当金', { back: '#/more', actions: [h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => edit(null) }, icon('plus', { size: 16 }), '記録')] }));
  root.append(h('div', { class: 'month-switch' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '前の年', onclick: () => { st.year -= 1; root.replaceWith(render()); } }, icon('left')),
    h('span', { class: 'month-label' }, `${year}年`),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '次の年', onclick: () => { st.year += 1; root.replaceWith(render()); } }, icon('right'))));
  root.append(h('div', { class: 'kpi-row kpi-4' },
    kpi('年間配当（税引後）', formatYen(net), { tone: 'pos', sub: `税引前 ${formatYen(gross)}` }),
    kpi('税額', formatYen(tax), { sub: gross ? `実効 ${formatPct(tax / gross)}` : '' }),
    kpi('年間目標（税引後）', goal ? formatYen(goal) : '未設定', { sub: h('button', { type: 'button', class: 'link-btn small', onclick: setGoal }, '目標を設定') }),
    kpi('達成率', goal ? formatPct(net / goal) : '—', { tone: goal && net >= goal ? 'pos' : '' })));
  if (goal) root.append(progress(net / goal, { label: '年間配当目標の達成率' }));
  root.append(card('月別配当金（税引後）', barChart({
    labels: months.map((m) => `${ymParts(m).m}月`),
    series: [
      { name: `${year}年`, cls: 's-income', values: months.map((m) => list.filter((d) => d.date.startsWith(m)).reduce((s, d) => s + d.net, 0)) },
      { name: `${year - 1}年`, cls: 's-prev', values: months.map((m) => prevYear.filter((d) => d.date.slice(5, 7) === m.slice(5, 7)).reduce((s, d) => s + d.net, 0)) },
    ],
  })));
  // 銘柄別
  const byName = new Map();
  for (const d of list) { const k = d.code || d.name; const c = byName.get(k) ?? { name: d.name, code: d.code, net: 0, n: 0 }; c.net += d.net; c.n += 1; byName.set(k, c); }
  if (byName.size) root.append(card('銘柄別（税引後）', table(['銘柄', '回数', '合計'], [...byName.values()].sort((a, b) => b.net - a.net).map((x) => [`${x.code ? `${x.code} ` : ''}${x.name}`, `${x.n}回`, formatYen(x.net)]), { numeric: [1, 2] })));
  root.append(card('入金履歴', list.length ? h('ul', { class: 'manage-list' }, list.map((d) => h('li', null,
    h('button', { type: 'button', class: 'manage-main link-btn', onclick: () => edit(d) },
      h('strong', null, d.code ? `${d.code} ` : '', d.name, d.txId ? badge('収支に計上', 'info') : badge('収支には未計上', 'muted')),
      h('small', null, `${formatDateJa(d.date, { year: true })} ・ ${accountName(d.accountId)} ・ 税引前 ${formatYen(d.gross)} / 税 ${formatYen(d.tax)}${d.reinvest ? ` ・ 再投資: ${d.reinvest}` : ''}`)),
    h('span', { class: 'amount tone-pos' }, formatYen(d.net))))) : empty('この年の配当金はまだありません')));
  root.append(h('p', { class: 'small muted' }, '「収支に計上」をオンにすると、税引後の金額で収入取引を1件だけ自動作成します。配当の集計はこの画面の記録、家計の収支は取引から集計するため、同じ配当が二重に数えられることはありません。'));
  return root;
}

async function setGoal() {
  const amt = moneyInput(app.store.settings.dividendGoalAnnual || null);
  openSheet('年間配当目標', field('目標額（税引後・年間）', amt), {
    actions: [{ label: 'キャンセル' }, { label: '保存', primary: true, onClick: async () => { await app.store.updateSettings({ dividendGoalAnnual: Math.max(0, amt.getAmount() ?? 0) }); toast('目標を保存しました'); } }],
  });
}

function edit(d0) {
  const isNew = !d0;
  const holdings = app.store.list('holdings');
  const d = d0 ? structuredClone(d0) : { id: newId('div'), holdingId: null, code: '', name: '', accountId: accountOptions({ filter: (a) => ACCOUNT_TYPES[a.type].group === 'invest' })[0]?.options[0]?.value ?? null, date: app.today(), gross: 0, tax: 0, net: 0, reinvest: '', note: '', txId: null };
  const hold = select([{ value: '', label: '（保有銘柄から選ぶ）' }, ...holdings.map((x) => ({ value: x.id, label: `${x.code ? `${x.code} ` : ''}${x.name}` }))], d.holdingId ?? '', { onchange: () => {
    const x = holdings.find((y) => y.id === hold.value);
    if (x) { code.value = x.code; name.value = x.name; if (x.accountId) acc.value = x.accountId; }
  } });
  const code = h('input', { class: 'input', value: d.code, maxlength: 20 });
  const name = h('input', { class: 'input', value: d.name, maxlength: 80 });
  const acc = select(accountOptions(), d.accountId ?? '');
  const date = h('input', { class: 'input', type: 'date', value: d.date });
  const gross = moneyInput(d.gross || null);
  const tax = moneyInput(d.tax || null);
  const net = moneyInput(d.net || null);
  const autoTax = h('button', { type: 'button', class: 'btn btn-small', onclick: () => { const g = gross.getAmount() ?? 0; const t = Math.floor(g * 0.15315) + Math.floor(g * 0.05); tax.value = t.toLocaleString(); net.value = (g - t).toLocaleString(); } }, '20.315% で計算');
  const recalc = () => { const g = gross.getAmount(); const t = tax.getAmount() ?? 0; if (g != null) net.value = (g - t).toLocaleString(); };
  gross.addEventListener('change', recalc);
  tax.addEventListener('change', recalc);
  const reinvest = h('input', { class: 'input', value: d.reinvest ?? '', maxlength: 80, placeholder: '例: 同銘柄、全世界株式インデックス' });
  let link = isNew ? true : !!d.txId;
  openSheet(isNew ? '配当金を記録' : '配当金を編集', h('div', null,
    holdings.length ? field('保有銘柄', hold) : null,
    h('div', { class: 'grid-2' }, field('証券コード', code), field('銘柄名', name)),
    h('div', { class: 'grid-2' }, field('入金口座', acc), field('入金日', date)),
    h('div', { class: 'grid-3' }, field('税引前', gross), field('税額', tax), field('税引後（入金額）', net)),
    h('div', { class: 'form-actions' }, autoTax, h('span', { class: 'small muted' }, '国内株・特定口座（源泉徴収あり）の場合の目安。NISA は税額 0。')),
    field('再投資先', reinvest),
    toggle('家計簿の収入に計上する（税引後の金額で収入取引を自動作成）', link, (v) => { link = v; })), {
    wide: true,
    actions: [
      !isNew && { label: '削除', danger: true, onClick: async () => { if (await confirmDialog('この配当記録を削除しますか？連携した収入取引も削除されます。', { danger: true, confirmText: '削除' })) await deleteDividend(d.id); else return false; } },
      { label: 'キャンセル' },
      { label: '保存', primary: true, onClick: async () => {
        const g = gross.getAmount() ?? 0;
        const t = tax.getAmount() ?? 0;
        const n = net.getAmount() ?? g - t;
        if (!name.value.trim() || !isValidDate(date.value) || !acc.value) { toast('銘柄名・入金日・口座を入力してください', { type: 'error' }); return false; }
        if (n <= 0 && link) { toast('収支に計上するには税引後の金額が必要です', { type: 'error' }); return false; }
        if (g < 0 || t < 0) { toast('金額を確認してください', { type: 'error' }); return false; }
        try {
          await saveDividend({ ...d, holdingId: hold.value || null, code: code.value.trim(), name: name.value.trim(), accountId: acc.value, date: date.value, gross: g, tax: t, net: n, reinvest: reinvest.value.trim() }, { linkToCashflow: link });
        } catch (e) { toast(e.message, { type: 'error' }); return false; }
        return true;
      } },
    ].filter(Boolean),
  });
}

export default { title: '配当金', render };
