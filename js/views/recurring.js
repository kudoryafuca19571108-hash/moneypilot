// 定期取引（固定費・サブスク・給与など）。自動登録 or 確認してから登録。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, field, select, moneyInput, toggle, toast, confirmDialog, empty, badge, segmented, kpi } from '../ui/components.js';
import { app, accountOptions, categoryOptions, catIndex, accountName, undoAction, runRecurring } from '../services.js';
import { firstDate, advance, txFromTemplate, monthlyEquivalent } from '../core/recurring.js';
import { newId } from '../core/ids.js';
import { formatYen } from '../core/money.js';
import { formatDateJa, isValidDate, addDays, parts } from '../core/dates.js';
import { TX_TYPE_LABEL } from '../core/schema.js';

const FREQ = { monthly: '毎月', yearly: '毎年', weekly: '毎週' };

function describe(r) {
  const n = r.interval > 1 ? `${r.interval}${r.frequency === 'weekly' ? '週' : r.frequency === 'yearly' ? '年' : 'か月'}ごと` : FREQ[r.frequency];
  if (r.frequency === 'weekly') return `${n}（${'日月火水木金土'[new Date(r.nextDate).getDay()]}曜）`;
  const day = r.dayOfMonth >= 31 ? '月末' : `${r.dayOfMonth}日`;
  return r.frequency === 'yearly' ? `${n} ${r.month}月${day}` : `${n} ${day}`;
}

function render(params) {
  if (params.new || params.id) {
    const rec = params.id ? app.store.get('recurring', params.id) : app.pendingRecurring ?? null;
    app.pendingRecurring = null;
    return editForm(rec, !params.id);
  }
  const list = app.store.list('recurring').sort((a, b) => (a.nextDate < b.nextDate ? -1 : 1));
  const idx = catIndex();
  const today = app.today();
  const root = h('div', { class: 'page' }, pageHeader('定期取引', { back: '#/more', actions: [h('a', { class: 'btn btn-small btn-primary', href: '#/recurring?new=1' }, icon('plus', { size: 16 }), '追加')] }));
  const due = list.filter((r) => r.active && !r.autoPost && r.nextDate <= today && (!r.endDate || r.nextDate <= r.endDate));
  if (due.length) {
    root.append(card('確認待ち', h('ul', { class: 'manage-list' }, due.map((r) => h('li', null,
      h('div', { class: 'manage-main' }, h('strong', null, r.name), h('small', null, `${formatDateJa(r.nextDate)} ・ ${formatYen(r.template.amount)}`)),
      h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => postOne(r) }, '登録'),
      h('button', { type: 'button', class: 'btn btn-small', onclick: () => skipOne(r) }, 'スキップ'))))));
  }
  const subs = list.filter((r) => r.active && r.template.type === 'expense');
  const monthly = subs.reduce((s, r) => s + monthlyEquivalent(r), 0);
  const subsOnly = subs.filter((r) => r.isSubscription);
  root.append(h('div', { class: 'kpi-row kpi-3' },
    kpi('定期支出（月額換算）', formatYen(monthly), { tone: 'neg' }),
    kpi('うちサブスク', formatYen(subsOnly.reduce((s, r) => s + monthlyEquivalent(r), 0)), { sub: `${subsOnly.length}件` }),
    kpi('年額換算', formatYen(monthly * 12))));
  if (!list.length) {
    root.append(empty('定期取引はありません。家賃・光熱費・サブスク・給与などを登録すると自動で記録されます。'));
    return root;
  }
  root.append(card(null, h('ul', { class: 'manage-list' }, list.map((r) => h('li', { class: !r.active && 'archived' },
    h('a', { class: 'manage-main', href: `#/recurring?id=${encodeURIComponent(r.id)}` },
      h('strong', null, r.name, r.isSubscription && badge('サブスク', 'info'), !r.active && badge('停止中', 'muted'), !r.autoPost && badge('確認して登録', 'muted')),
      h('small', null, `${describe(r)} ・ ${TX_TYPE_LABEL[r.template.type]} ・ ${r.template.type === 'transfer' ? `${accountName(r.template.accountId)} → ${accountName(r.template.toAccountId)}` : idx.nameOf(r.template.categoryId)} ・ 次回 ${formatDateJa(r.nextDate, { year: true })}`)),
    h('span', { class: ['amount', r.template.type === 'income' ? 'tone-pos' : r.template.type === 'expense' ? 'tone-neg' : ''] }, formatYen(r.template.amount)))))));
  return root;
}

async function postOne(r) {
  const tx = txFromTemplate(r.template, r.nextDate, { recurringId: r.id, source: { kind: 'recurring', ref: `${r.id}:${r.nextDate}` } });
  await app.store.commit([{ store: 'transactions', put: tx }, { store: 'recurring', put: { ...r, nextDate: advance(r, r.nextDate) } }], { label: '定期取引の登録' });
  toast(`${r.name} を登録しました`, { action: undoAction });
}

async function skipOne(r) {
  await app.store.commit([{ store: 'recurring', put: { ...r, nextDate: advance(r, r.nextDate) } }], { label: '定期取引のスキップ' });
  toast('今回分をスキップしました', { action: undoAction });
}

function editForm(rec, isNew) {
  const today = app.today();
  const d = rec ? structuredClone(rec) : {
    id: newId('rec'), name: '', active: true, autoPost: true, frequency: 'monthly', interval: 1, dayOfMonth: parts(today).d, month: parts(today).m,
    startDate: today, endDate: null, isSubscription: false, nextDate: today,
    template: { type: 'expense', amount: 0, categoryId: null, accountId: app.store.settings.lastAccount?.expense ?? app.store.list('accounts')[0]?.id, toAccountId: null, payee: '', item: '', memo: '', paymentMethod: '', excluded: false },
  };
  const t = d.template;
  const root = h('div', { class: 'page' });
  const draw = () => {
    root.replaceChildren();
    root.append(pageHeader(isNew ? '定期取引を追加' : '定期取引を編集', { back: '#/recurring' }));
    const name = h('input', { class: 'input', value: d.name, maxlength: 80, placeholder: '例: 家賃、Netflix、給与', oninput: (e) => { d.name = e.target.value; } });
    const typeSeg = segmented([{ value: 'expense', label: '支出' }, { value: 'income', label: '収入' }, { value: 'transfer', label: '振替' }], t.type, (v) => { t.type = v; t.categoryId = null; draw(); }, { name: '種別' });
    const amount = moneyInput(t.amount || null, { oninput: () => { t.amount = amount.getAmount(); } });
    const cat = t.type !== 'transfer' ? select([{ value: '', label: '未分類' }, ...categoryOptions(t.type)], t.categoryId ?? '', { onchange: (e) => { t.categoryId = e.target.value || null; } }) : null;
    const acc = select(accountOptions(), t.accountId, { onchange: (e) => { t.accountId = e.target.value; } });
    const to = t.type === 'transfer' ? select([{ value: '', label: '選択' }, ...accountOptions()], t.toAccountId ?? '', { onchange: (e) => { t.toAccountId = e.target.value || null; } }) : null;
    const payee = h('input', { class: 'input', value: t.payee ?? '', maxlength: 200, oninput: (e) => { t.payee = e.target.value; } });
    const item = t.type !== 'transfer' ? h('input', { class: 'input', value: t.item ?? '', maxlength: 200, oninput: (e) => { t.item = e.target.value; } }) : null;
    const freq = select(Object.entries(FREQ).map(([value, label]) => ({ value, label })), d.frequency, { onchange: (e) => { d.frequency = e.target.value; draw(); } });
    const interval = h('input', { class: 'input', type: 'number', min: 1, max: 24, value: d.interval, oninput: (e) => { d.interval = Math.max(1, Math.min(24, Math.round(Number(e.target.value) || 1))); } });
    const day = h('input', { class: 'input', type: 'number', min: 1, max: 31, value: d.dayOfMonth, oninput: (e) => { d.dayOfMonth = Math.max(1, Math.min(31, Math.round(Number(e.target.value) || 1))); } });
    const month = h('input', { class: 'input', type: 'number', min: 1, max: 12, value: d.month ?? 1, oninput: (e) => { d.month = Math.max(1, Math.min(12, Math.round(Number(e.target.value) || 1))); } });
    const start = h('input', { class: 'input', type: 'date', value: d.startDate, onchange: (e) => { d.startDate = e.target.value; } });
    const end = h('input', { class: 'input', type: 'date', value: d.endDate ?? '', onchange: (e) => { d.endDate = e.target.value || null; } });
    root.append(card(null, h('div', null,
      field('名称', name), typeSeg, field('金額', amount),
      cat && field('カテゴリ', cat),
      h('div', { class: 'grid-2' }, field(t.type === 'income' ? '入金先' : t.type === 'transfer' ? '振替元' : '支払元', acc), to && field('振替先', to)),
      field('店舗名・取引先', payee),
      item && field(t.type === 'income' ? '品名' : '購入品名', item),
      h('div', { class: 'grid-3' }, field('周期', freq), field('間隔', interval),
        d.frequency !== 'weekly' ? field('日（31=月末）', day, { hint: '月末を超える日は月末に調整' }) : h('div')),
      d.frequency === 'yearly' && field('月', month),
      h('div', { class: 'grid-2' }, field('開始日', start, { hint: d.frequency === 'weekly' ? '開始日の曜日に毎週' : '過去の日付にすると今日までの分も登録されます' }), field('終了日（任意）', end)),
      toggle('自動で登録する（オフ: ホームに確認待ちとして表示）', d.autoPost, (v) => { d.autoPost = v; }),
      toggle('サブスクリプションとして扱う', d.isSubscription, (v) => { d.isSubscription = v; }),
      toggle('有効', d.active, (v) => { d.active = v; }),
      !isNew && h('p', { class: 'small muted' }, `次回予定日: ${formatDateJa(d.nextDate, { year: true })}`))));
    root.append(h('div', { class: 'form-actions' },
      h('button', { type: 'button', class: 'btn btn-primary btn-wide', onclick: save }, icon('check', { size: 18 }), '保存'),
      !isNew && h('button', { type: 'button', class: 'btn btn-ghost tone-neg', onclick: remove }, icon('trash', { size: 18 }), '削除')));
  };

  const save = async () => {
    if (!d.name.trim()) return toast('名称を入力してください', { type: 'error' });
    if (!t.amount || t.amount <= 0) return toast('金額を入力してください', { type: 'error' });
    if (!t.accountId) return toast('口座を選択してください', { type: 'error' });
    if (t.type === 'transfer' && (!t.toAccountId || t.toAccountId === t.accountId)) return toast('振替先を正しく選択してください', { type: 'error' });
    if (!isValidDate(d.startDate)) return toast('開始日を入力してください', { type: 'error' });
    if (d.endDate && !isValidDate(d.endDate)) return toast('終了日が不正です', { type: 'error' });
    const schedKeys = ['frequency', 'interval', 'dayOfMonth', 'month', 'startDate'];
    const changed = isNew || schedKeys.some((k) => rec?.[k] !== d[k]);
    if (changed) {
      // 新規: 開始日から。編集で周期が変わった場合: 生成済みの重複を避けるため明日以降から。
      const base = isNew ? d.startDate : (d.startDate > today ? d.startDate : addDays(today, 1));
      d.nextDate = firstDate({ ...d, startDate: base });
    }
    const out = { ...d, name: d.name.trim(), template: { ...t, categoryId: t.type === 'transfer' ? null : t.categoryId, toAccountId: t.type === 'transfer' ? t.toAccountId : null } };
    try {
      await app.store.commit([{ store: 'recurring', put: out }], { label: isNew ? '定期取引の追加' : '定期取引の編集' });
    } catch (e) { return toast(e.message, { type: 'error' }); }
    const n = await runRecurring({ silent: true });
    toast(n ? `保存し、今日までの${n}件を登録しました` : '保存しました', { action: undoAction });
    app.navigate('#/recurring');
  };
  const remove = async () => {
    if (!(await confirmDialog(`「${d.name}」を削除しますか？（登録済みの取引は残ります）`, { danger: true, confirmText: '削除' }))) return;
    await app.store.commit([{ store: 'recurring', del: d.id }], { label: '定期取引の削除' });
    toast('削除しました', { action: undoAction });
    app.navigate('#/recurring');
  };
  draw();
  return root;
}

export default { title: '定期取引', live: false, render };
