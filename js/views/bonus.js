// ボーナス配分。計画（予定額・配分計画）と実績（手取り・配分実績）を比較し、未配分額を表示。
// 将来 BonusAllocation と統合しやすいよう、配分は key/label/planned/actual の配列で保持する。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, kpi, openSheet, field, select, moneyInput, toggle, toast, confirmDialog, empty, badge, table, iconButton } from '../ui/components.js';
import { barChart } from '../ui/charts.js';
import { app, accountOptions, saveBonus, deleteBonus } from '../services.js';
import { formatYen, formatPct } from '../core/money.js';
import { formatDateJa, isValidDate, parts } from '../core/dates.js';
import { newId } from '../core/ids.js';
import { BONUS_ALLOC_KEYS } from '../core/schema.js';

export function bonusTotals(b) {
  const planned = b.allocations.reduce((s, a) => s + (a.planned || 0), 0);
  const actual = b.allocations.reduce((s, a) => s + (a.actual || 0), 0);
  const base = b.actualNet || b.plannedNet || 0;
  return { planned, actual, unallocatedPlan: (b.plannedNet || 0) - planned, unallocatedActual: b.actualNet ? b.actualNet - actual : null, base };
}

function render() {
  const list = app.store.list('bonuses').sort((a, b) => (a.payDate < b.payDate ? 1 : -1));
  const root = h('div', { class: 'page' }, pageHeader('ボーナス', { back: '#/more', actions: [h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => edit(null) }, icon('plus', { size: 16 }), '追加')] }));
  if (!list.length) { root.append(empty('ボーナスの記録はまだありません。支給予定額と配分計画から登録できます。')); return root; }
  const latest = list[0];
  const t = bonusTotals(latest);
  root.append(card(`${latest.title}（${formatDateJa(latest.payDate, { year: true })}）`, h('div', null,
    h('div', { class: 'kpi-row kpi-4' },
      kpi('支給予定（手取り）', formatYen(latest.plannedNet || 0), { sub: latest.plannedGross ? `額面 ${formatYen(latest.plannedGross)}` : '' }),
      kpi('実際の手取り', latest.actualNet ? formatYen(latest.actualNet) : '未入力', { tone: latest.actualNet ? 'pos' : '' }),
      kpi('配分済み（実績）', formatYen(t.actual)),
      kpi('未配分', formatYen(t.unallocatedActual ?? t.unallocatedPlan), { tone: (t.unallocatedActual ?? t.unallocatedPlan) < 0 ? 'neg' : (t.unallocatedActual ?? t.unallocatedPlan) > 0 ? 'warn' : 'pos', sub: t.unallocatedActual == null ? '計画ベース' : '実績ベース' })),
    barChart({ labels: latest.allocations.map((a) => a.label), series: [{ name: '計画', cls: 's-plan', values: latest.allocations.map((a) => a.planned || 0) }, { name: '実績', cls: 's-actual', values: latest.allocations.map((a) => a.actual || 0) }], height: 200 }),
    table(['配分先', '計画', '実績', '差額', '構成比'], latest.allocations.map((a) => [a.label, formatYen(a.planned || 0), formatYen(a.actual || 0), h('span', { class: (a.actual || 0) - (a.planned || 0) > 0 ? 'tone-warn' : '' }, formatYen((a.actual || 0) - (a.planned || 0), { sign: true })), t.base ? formatPct((a.actual || a.planned || 0) / t.base, 0) : '—']), { numeric: [1, 2, 3, 4] }),
    h('div', { class: 'form-actions' }, h('button', { type: 'button', class: 'btn', onclick: () => edit(latest) }, icon('edit', { size: 16 }), '編集・実績入力')))));
  root.append(card('過去のボーナス', h('ul', { class: 'manage-list' }, list.map((b) => {
    const bt = bonusTotals(b);
    return h('li', null, h('button', { type: 'button', class: 'manage-main link-btn', onclick: () => edit(b) },
      h('strong', null, b.title, b.txId ? badge('収支に計上', 'info') : null),
      h('small', null, `${formatDateJa(b.payDate, { year: true })} ・ 手取り ${formatYen(b.actualNet || b.plannedNet || 0)} ・ 投資 ${formatYen(b.allocations.filter((a) => a.key === 'invest').reduce((s, a) => s + (a.actual || a.planned || 0), 0))} ・ 未配分 ${formatYen(bt.unallocatedActual ?? bt.unallocatedPlan)}`)),
    h('span', { class: 'amount' }, formatYen(b.actualNet || b.plannedNet || 0)));
  }))));
  return root;
}

function edit(b0) {
  const isNew = !b0;
  const { y, m } = parts(app.today());
  const b = b0 ? structuredClone(b0) : {
    id: newId('bonus'), title: `${y}年${m <= 8 ? '夏' : '冬'}のボーナス`, payDate: app.today(), plannedGross: 0, plannedNet: 0, actualGross: 0, actualNet: 0,
    accountId: app.store.settings.lastAccount?.income ?? null, note: '', txId: null,
    allocations: Object.entries(BONUS_ALLOC_KEYS).map(([key, label]) => ({ id: newId('al'), key, label, planned: 0, actual: 0 })),
  };
  const title = h('input', { class: 'input', value: b.title, maxlength: 80 });
  const date = h('input', { class: 'input', type: 'date', value: b.payDate });
  const pg = moneyInput(b.plannedGross || null);
  const pn = moneyInput(b.plannedNet || null);
  const ag = moneyInput(b.actualGross || null);
  const an = moneyInput(b.actualNet || null);
  const acc = select([{ value: '', label: '（未設定）' }, ...accountOptions()], b.accountId ?? '');
  let link = !!b.txId;
  const allocBox = h('div', { class: 'alloc-edit' });
  const sumLine = h('p', { class: 'small' });
  const rows = [];
  const updateSum = () => {
    const p = rows.reduce((s, r) => s + (r.p.getAmount() ?? 0), 0);
    const a = rows.reduce((s, r) => s + (r.a.getAmount() ?? 0), 0);
    const pnv = pn.getAmount() ?? 0;
    const anv = an.getAmount() ?? 0;
    sumLine.textContent = `計画 合計 ${formatYen(p)}（未配分 ${formatYen(pnv - p)}） ／ 実績 合計 ${formatYen(a)}${anv ? `（未配分 ${formatYen(anv - a)}）` : ''}`;
  };
  const addRow = (al) => {
    const label = h('input', { class: 'input', value: al.label, maxlength: 40, 'aria-label': '配分先' });
    const p = moneyInput(al.planned || null, { 'aria-label': `${al.label} 計画` });
    const a = moneyInput(al.actual || null, { 'aria-label': `${al.label} 実績` });
    const row = { al, label, p, a, el: null };
    row.el = h('div', { class: 'alloc-row' }, label, p, a, iconButton('trash', '行を削除', () => { rows.splice(rows.indexOf(row), 1); row.el.remove(); updateSum(); }));
    [p, a].forEach((x) => x.addEventListener('change', updateSum));
    rows.push(row);
    allocBox.append(row.el);
  };
  allocBox.append(h('div', { class: 'alloc-row alloc-head' }, h('span', null, '配分先'), h('span', null, '計画'), h('span', null, '実績'), h('span')));
  b.allocations.forEach(addRow);
  [pn, an].forEach((x) => x.addEventListener('change', updateSum));
  updateSum();
  openSheet(isNew ? 'ボーナスを追加' : 'ボーナスを編集', h('div', null,
    h('div', { class: 'grid-2' }, field('名称', title), field('支給日', date)),
    h('div', { class: 'grid-2' }, field('支給予定額（額面）', pg), field('支給予定額（手取り）', pn)),
    h('div', { class: 'grid-2' }, field('実際の支給額（額面）', ag), field('実際の手取り額', an)),
    field('入金口座', acc),
    h('h3', { class: 'sub-title' }, '配分（計画・実績）'), allocBox,
    h('button', { type: 'button', class: 'btn btn-small', onclick: () => { addRow({ id: newId('al'), key: 'other', label: 'その他', planned: 0, actual: 0 }); } }, icon('plus', { size: 14 }), '配分先を追加'),
    sumLine,
    toggle('家計簿の収入に計上する（実際の手取り額で収入取引を自動作成）', link, (v) => { link = v; }),
    h('p', { class: 'small muted' }, '配分（投資・貯蓄など）の実際のお金の移動は、必要に応じて「振替」で記録してください。配分額そのものは支出として計上しません。')), {
    wide: true,
    actions: [
      !isNew && { label: '削除', danger: true, onClick: async () => { if (await confirmDialog('このボーナス記録を削除しますか？連携した収入取引も削除されます。', { danger: true, confirmText: '削除' })) await deleteBonus(b.id); else return false; } },
      { label: 'キャンセル' },
      { label: '保存', primary: true, onClick: async () => {
        if (!title.value.trim() || !isValidDate(date.value)) { toast('名称と支給日を入力してください', { type: 'error' }); return false; }
        const out = {
          ...b, title: title.value.trim(), payDate: date.value, plannedGross: pg.getAmount() ?? 0, plannedNet: pn.getAmount() ?? 0, actualGross: ag.getAmount() ?? 0, actualNet: an.getAmount() ?? 0,
          accountId: acc.value || null,
          allocations: rows.map((r) => ({ ...r.al, label: r.label.value.trim() || r.al.label, planned: r.p.getAmount() ?? 0, actual: r.a.getAmount() ?? 0 })),
        };
        if (link && (!out.actualNet || !out.accountId)) { toast('収支に計上するには、実際の手取り額と入金口座が必要です', { type: 'error' }); return false; }
        try { await saveBonus(out, { linkToCashflow: link }); } catch (e) { toast(e.message, { type: 'error' }); return false; }
        return true;
      } },
    ].filter(Boolean),
  });
}

export default { title: 'ボーナス', render };
