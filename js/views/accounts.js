// 口座管理: 追加・編集・並び替え・非表示・削除（取引がある口座は削除不可→非表示を案内）。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, field, select, moneyInput, toggle, toast, confirmDialog, empty, badge, iconButton } from '../ui/components.js';
import { app, txs, accountOptions, undoAction } from '../services.js';
import { ACCOUNT_TYPES, ACCOUNT_GROUP_LABEL, normalizeAccount } from '../core/schema.js';
import { newId } from '../core/ids.js';
import { isValidDate } from '../core/dates.js';

function render(params) {
  if (params.new || params.id) return editForm(params.id ? app.store.get('accounts', params.id) : null, params);
  const list = app.store.list('accounts').sort((a, b) => a.order - b.order);
  const root = h('div', { class: 'page' }, pageHeader('口座管理', { back: '#/more', actions: [h('a', { class: 'btn btn-small btn-primary', href: '#/accounts?new=1' }, icon('plus', { size: 16 }), '追加')] }));
  if (!list.length) { root.append(empty('口座がありません')); return root; }
  for (const g of ['cash', 'invest', 'other', 'points', 'debt', 'allowance']) {
    // おこづかいの口座は家計とは別のまとまりで表示する（js/core/books.js）
    const items = g === 'allowance' ? list.filter((a) => a.book === 'allowance') : list.filter((a) => a.book !== 'allowance' && ACCOUNT_TYPES[a.type].group === g);
    if (!items.length) continue;
    root.append(card(g === 'allowance' ? 'おこづかい（家計とは別枠）' : g === 'points' ? 'ポイント（資産に含めない）' : ACCOUNT_GROUP_LABEL[g], h('ul', { class: 'manage-list' }, items.map((a, i) => h('li', { class: a.archived && 'archived' },
      h('a', { class: 'manage-main', href: `#/accounts?id=${encodeURIComponent(a.id)}` }, h('strong', null, a.name), h('small', null, ACCOUNT_TYPES[a.type].label, a.institution ? ` ・ ${a.institution}` : '')),
      a.archived && badge('非表示', 'muted'),
      iconButton('arrowUp', '上へ', () => move(items, i, -1)),
      iconButton('arrowDown', '下へ', () => move(items, i, 1)))))));
  }
  return root;
}

async function move(items, i, d) {
  const j = i + d;
  if (j < 0 || j >= items.length) return;
  const arr = [...items];
  [arr[i], arr[j]] = [arr[j], arr[i]];
  const base = Math.min(...items.map((x) => x.order));
  await app.store.commit(arr.map((a, k) => ({ store: 'accounts', put: { ...a, order: base + k } })), { undoable: false });
}

function editForm(a, params = {}) {
  const isNew = !a;
  const d = a ? structuredClone(a) : normalizeAccount({ id: newId('acc'), name: '', type: params.book === 'allowance' ? 'cash' : 'bank', book: params.book, includeInNetWorth: params.book !== 'allowance', order: app.store.list('accounts').length, openingDate: app.today() });
  const isDebt = () => ACCOUNT_TYPES[type.value].cls === 'liability';
  const name = h('input', { class: 'input', value: d.name, maxlength: 60, required: true, placeholder: '例: ○○銀行 普通' });
  const type = select(Object.entries(ACCOUNT_TYPES).map(([value, t]) => ({ value, label: `${t.label}（${ACCOUNT_GROUP_LABEL[t.group]}）` })), d.type, { onchange: () => { syncType(); } });
  const inst = h('input', { class: 'input', value: d.institution, maxlength: 60, placeholder: '金融機関名（任意）' });
  const opening = moneyInput(Math.abs(d.openingBalance));
  const openingDate = h('input', { class: 'input', type: 'date', value: d.openingDate });
  const valuation = select([{ value: 'flow', label: '取引から計算（現金・預金向け）' }, { value: 'snapshot', label: '評価額を記録（株式・投信向け）' }], d.valuation);
  const book = select([{ value: 'household', label: '家計' }, { value: 'allowance', label: 'おこづかい（家計の収支・資産とは別枠）' }], d.book ?? 'household');
  let include = d.includeInNetWorth;
  let archived = d.archived;
  const note = h('textarea', { class: 'input', rows: 2, maxlength: 500 });
  note.value = d.note ?? '';
  const cardBox = h('div', { class: 'sub-card' });
  const closing = h('input', { class: 'input', type: 'number', min: 1, max: 31, value: d.card?.closingDay ?? 31 });
  const payDay = h('input', { class: 'input', type: 'number', min: 1, max: 31, value: d.card?.paymentDay ?? 27 });
  const payOffset = select([{ value: '1', label: '翌月' }, { value: '2', label: '翌々月' }, { value: '0', label: '当月' }], String(d.card?.paymentMonthOffset ?? 1));
  const payAcc = select([{ value: '', label: '（未設定）' }, ...accountOptions({ filter: (x) => x.id !== d.id && ACCOUNT_TYPES[x.type].cls === 'asset' })], d.card?.paymentAccountId ?? '');
  cardBox.append(h('h3', { class: 'sub-title' }, 'カード設定'), h('div', { class: 'grid-3' }, field('締め日（31=月末）', closing), field('支払月', payOffset), field('支払日', payDay)), field('引き落とし口座', payAcc));
  const openingLabel = h('span', { class: 'field-label' });
  const includeBox = h('div', null, toggle('総資産・純資産の集計に含める', include, (v) => { include = v; }));
  const pointsNote = h('p', { class: 'small muted', id: 'points-note' }, 'ポイントは総資産・純資産に含めません（資産画面の「ポイント」に別枠で表示）。');
  const syncType = () => {
    cardBox.hidden = type.value !== 'credit_card';
    includeBox.hidden = ACCOUNT_TYPES[type.value].group === 'points';
    pointsNote.hidden = !includeBox.hidden;
    openingLabel.textContent = isDebt() ? '開始時点の残高（借入・未払額）' : '開始時点の残高';
    if (isNew) valuation.value = ACCOUNT_TYPES[type.value].valuation ?? 'flow';
  };
  syncType();

  const save = async () => {
    const amt = opening.getAmount() ?? 0;
    if (!name.value.trim()) { toast('口座名を入力してください', { type: 'error' }); return; }
    if (!isValidDate(openingDate.value)) { toast('開始日を入力してください', { type: 'error' }); return; }
    const rec = normalizeAccount({
      ...d, name: name.value.trim(), type: type.value, institution: inst.value.trim(), openingBalance: isDebt() ? -Math.abs(amt) : amt,
      openingDate: openingDate.value, valuation: valuation.value, book: book.value, includeInNetWorth: include, archived, note: note.value,
      card: type.value === 'credit_card' ? { closingDay: clampDay(closing.value), paymentDay: clampDay(payDay.value), paymentMonthOffset: Number(payOffset.value), paymentAccountId: payAcc.value || null } : null,
    });
    try {
      await app.store.commit([{ store: 'accounts', put: rec }], { label: isNew ? '口座の追加' : '口座の編集' });
    } catch (e) { toast(e.message, { type: 'error' }); return; }
    toast(isNew ? '口座を追加しました' : '口座を更新しました', { action: undoAction });
    app.navigate('#/accounts');
  };

  const used = !isNew && txs().some((t) => t.accountId === d.id || t.toAccountId === d.id);
  return h('div', { class: 'page' },
    pageHeader(isNew ? '口座を追加' : '口座を編集', { back: '#/accounts' }),
    card(null, h('div', null,
      field('口座名', name), field('種別', type), field('金融機関', inst),
      field('帳簿', book, { hint: 'おこづかいの口座の入出金は、家計の収支・予算・分析・純資産に含めません（家計から移した額は家計の支出「おこづかい」）' }),
      h('div', { class: 'grid-2' }, h('label', { class: 'field' }, openingLabel, opening), field('開始日', openingDate, { hint: 'この日以降の残高に開始残高を含めます' })),
      field('残高の計算方法', valuation, { hint: '評価額を記録する口座でも、記録日以降の入出金は自動で反映します' }),
      cardBox,
      includeBox, pointsNote,
      toggle('非表示にする（入力候補に出さない。過去の取引は残ります）', archived, (v) => { archived = v; }),
      field('メモ', note))),
    h('div', { class: 'form-actions' },
      h('button', { type: 'button', class: 'btn btn-primary btn-wide', onclick: save }, icon('check', { size: 18 }), '保存'),
      !isNew && h('button', { type: 'button', class: 'btn btn-ghost tone-neg', onclick: async () => {
        if (used) { toast('取引がある口座は削除できません。「非表示にする」を使ってください。', { type: 'error' }); return; }
        const others = [
          ...app.store.list('valuations').filter((v) => v.accountId === d.id).map((v) => ({ store: 'valuations', del: v.id })),
        ];
        if (!(await confirmDialog(`口座「${d.name}」を削除しますか？`, { danger: true, confirmText: '削除' }))) return;
        await app.store.commit([{ store: 'accounts', del: d.id }, ...others], { label: '口座の削除' });
        toast('口座を削除しました', { action: undoAction });
        app.navigate('#/accounts');
      } }, icon('trash', { size: 18 }), '削除')));
}

function clampDay(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(31, Math.max(1, n)) : 31;
}

export default { title: '口座管理', live: false, render };
