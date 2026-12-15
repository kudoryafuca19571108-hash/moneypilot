// 収支（取引一覧）: 月切替・検索・絞り込み・並び替え・一括編集・CSV 出力。
import { h, clear } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, amountEl, empty, select, field, openSheet, confirmDialog, toast, kpi, iconButton, badge } from '../ui/components.js';
import { app, txs, householdTxs, allowanceTxs, catIndex, accountName, accountOptions, categoryOptions, deleteTransactions, exportTransactionsCsv, undoAction, currentYm } from '../services.js';
import { addMonths, formatYmJa, formatDateJa, periodOf, periodRangeJa, isValidYm } from '../core/dates.js';
import { summarize } from '../core/ledger.js';
import { formatYen } from '../core/money.js';
import { normPayee } from '../core/suggest.js';
import { bookIndex, touchesBook } from '../core/books.js';

const state = { ym: null, q: '', type: '', accountId: '', categoryId: '', sort: 'date-desc', excluded: '', selecting: false, selected: new Set(), all: false };

function filtered() {
  const idx = catIndex();
  const q = normPayee(state.q);
  // 家計の帳簿の取引だけを表示する（おこづかいの中の取引は「おこづかい」画面）。口座で絞り込んだときはその口座の取引
  const of = bookIndex(app.store.list('accounts'));
  let list = txs().filter((t) => (state.all || periodOf(t.date) === state.ym) && (state.accountId || touchesBook(t, 'household', of)));
  if (state.type) list = list.filter((t) => t.type === state.type);
  if (state.accountId) list = list.filter((t) => t.accountId === state.accountId || t.toAccountId === state.accountId);
  if (state.categoryId) list = list.filter((t) => t.categoryId === state.categoryId || idx.majorOf(t.categoryId)?.id === state.categoryId);
  if (state.excluded === 'only') list = list.filter((t) => t.excluded);
  if (q) list = list.filter((t) => normPayee(`${t.payee} ${t.item ?? ''} ${t.memo} ${idx.nameOf(t.categoryId)} ${t.amount}`).includes(q));
  const [key, dir] = state.sort.split('-');
  const k = dir === 'asc' ? 1 : -1;
  list.sort((a, b) => {
    if (key === 'amount') return (a.amount - b.amount) * k || (a.date < b.date ? 1 : -1);
    return (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.createdAt ?? '') < (b.createdAt ?? '') ? -1 : 1) * k;
  });
  return list;
}

function render(params) {
  if (params.month && isValidYm(params.month)) state.ym = params.month;
  if (params.category) state.categoryId = params.category;
  if (params.account) state.accountId = params.account;
  if (Object.keys(params).length) { if (params.category || params.account) state.all = false; history.replaceState(null, '', '#/tx'); }
  if (!state.ym) state.ym = currentYm();
  const root = h('div', { class: 'page' });
  const idx = catIndex();
  const list = filtered();
  // 収入・支出は帳簿から見た値（家計 → おこづかいの振替は家計の支出）
  const view = new Map((state.accountId && app.store.get('accounts', state.accountId)?.book === 'allowance' ? allowanceTxs() : householdTxs()).map((t) => [t.id, t]));
  const sum = summarize(list.map((t) => view.get(t.id)).filter(Boolean));

  root.append(pageHeader('収支', { actions: [
    iconButton('download', 'CSV で出力（表示中の取引）', () => exportTransactionsCsv(list)),
    iconButton('upload', 'CSV 取り込み', () => app.navigate('#/import')),
    iconButton(state.selecting ? 'close' : 'check', state.selecting ? '選択を終了' : '選択して一括編集', () => { state.selecting = !state.selecting; state.selected.clear(); rerender(); }),
  ] }));

  // 月切替
  root.append(h('div', { class: 'month-switch' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '前の月', disabled: state.all, onclick: () => { state.ym = addMonths(state.ym, -1); rerender(); } }, icon('left')),
    h('button', { type: 'button', class: 'month-label', onclick: () => { state.all = !state.all; rerender(); } }, state.all ? 'すべての期間' : [formatYmJa(state.ym), periodRangeJa(state.ym) ? h('small', { class: 'period-range' }, periodRangeJa(state.ym)) : null]),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '次の月', disabled: state.all, onclick: () => { state.ym = addMonths(state.ym, 1); rerender(); } }, icon('right'))));

  root.append(h('div', { class: 'kpi-row kpi-3' },
    kpi('収入', formatYen(sum.income), { tone: 'pos' }), kpi('支出', formatYen(sum.expense), { tone: 'neg' }), kpi('収支', formatYen(sum.balance, { sign: true }), { tone: sum.balance >= 0 ? 'pos' : 'neg' })));

  // 検索・絞り込み
  const search = h('input', { class: 'input', type: 'search', placeholder: '店舗名・購入品名・メモ・カテゴリ・金額で検索', value: state.q, 'aria-label': '検索' });
  search.addEventListener('input', () => { state.q = search.value; drawList(); });
  const activeFilters = [state.type, state.accountId, state.categoryId, state.excluded].filter(Boolean).length;
  root.append(h('div', { class: 'toolbar' },
    h('div', { class: 'search-box' }, icon('search', { size: 18 }), search),
    h('button', { type: 'button', class: ['btn', activeFilters && 'btn-accent'], onclick: openFilters }, icon('filter', { size: 18 }), activeFilters ? `絞り込み(${activeFilters})` : '絞り込み')));

  const listBox = h('div', { class: 'tx-list-wrap' });
  root.append(listBox);
  const bulkBar = h('div', { class: 'bulk-bar' });
  root.append(bulkBar);

  function drawList() {
    clear(listBox);
    const items = filtered();
    if (!items.length) {
      listBox.append(empty(txs().length ? '条件に合う取引はありません' : 'まだ取引がありません。下の「入力」から登録しましょう。', h('a', { class: 'btn btn-primary', href: '#/entry' }, icon('plus', { size: 18 }), '取引を入力')));
      return;
    }
    let lastDate = null;
    const ul = h('ul', { class: 'tx-list' });
    for (const t of items.slice(0, 1000)) {
      if (state.sort.startsWith('date') && t.date !== lastDate) {
        lastDate = t.date;
        ul.append(h('li', { class: 'tx-date' }, formatDateJa(t.date, { year: state.all })));
      }
      ul.append(txRow(t, idx));
    }
    listBox.append(ul);
    if (items.length > 1000) listBox.append(h('p', { class: 'muted small center' }, `表示は先頭 1,000 件までです（全 ${items.length} 件）。検索・絞り込みで件数を減らしてください。`));
    drawBulk();
  }

  function txRow(t, idx2) {
    const title = t.payee || t.item || (t.type === 'transfer' ? '振替' : idx2.nameOf(t.categoryId));
    const sub = t.type === 'transfer' ? `${accountName(t.accountId)} → ${accountName(t.toAccountId)}` : `${idx2.nameOf(t.categoryId)} ・ ${accountName(t.accountId)}`;
    const check = state.selecting ? h('input', { type: 'checkbox', class: 'row-check', checked: state.selected.has(t.id), 'aria-label': `${title} を選択`, onchange: (e) => { if (e.target.checked) state.selected.add(t.id); else state.selected.delete(t.id); drawBulk(); } }) : null;
    const body = h('div', { class: 'tx-main' },
      h('div', { class: 'tx-title' }, title, t.payee && t.item && h('span', { class: 'tx-item' }, ` ・ ${t.item}`), t.excluded && badge('対象外', 'muted'), !t.excluded && t.type !== 'transfer' && app.store.get('accounts', t.accountId)?.type === 'points' && badge('ポイント・収支外', 'muted'), t.linkId && badge(t.linkId.kind === 'dividend' ? '配当連携' : '賞与連携', 'info'), t.recurringId && badge('定期', 'muted'), t.type === 'transfer' && app.store.get('accounts', t.toAccountId)?.book !== app.store.get('accounts', t.accountId)?.book && badge('おこづかい', 'info')),
      h('div', { class: 'tx-sub' }, sub, t.memo && h('span', { class: 'tx-memo' }, ` ・ ${t.memo}`)));
    const content = [check, h('span', { class: ['tx-icon', `tx-${t.type}`] }, icon(t.type === 'income' ? 'arrowDown' : t.type === 'expense' ? 'arrowUp' : 'swap', { size: 18 })), body, amountEl(t.amount, { type: t.type })];
    if (state.selecting) return h('li', null, h('label', { class: 'tx-row' }, content));
    return h('li', null, h('a', { class: 'tx-row', href: `#/entry?id=${encodeURIComponent(t.id)}` }, content));
  }

  function drawBulk() {
    clear(bulkBar);
    bulkBar.hidden = !state.selecting;
    if (!state.selecting) return;
    const n = state.selected.size;
    const visible = filtered();
    bulkBar.append(
      h('button', { type: 'button', class: 'btn btn-small', onclick: () => { if (n === visible.length) state.selected.clear(); else visible.forEach((t) => state.selected.add(t.id)); drawList(); } }, n === visible.length && n ? '全解除' : '全選択'),
      h('span', { class: 'bulk-count' }, `${n}件選択`),
      h('button', { type: 'button', class: 'btn btn-small', disabled: !n, onclick: bulkEdit }, icon('edit', { size: 16 }), '一括編集'),
      h('button', { type: 'button', class: 'btn btn-small btn-danger', disabled: !n, onclick: async () => {
        if (await confirmDialog(`${n}件の取引を削除しますか？`, { danger: true, confirmText: '削除' })) {
          await deleteTransactions([...state.selected]);
          state.selected.clear();
        }
      } }, icon('trash', { size: 16 }), '削除'));
  }

  function bulkEdit() {
    const ids = [...state.selected];
    const items = ids.map((id) => app.store.get('transactions', id)).filter(Boolean);
    const kinds = new Set(items.map((t) => t.type));
    const kind = kinds.size === 1 && !kinds.has('transfer') ? [...kinds][0] : null;
    const cat = kind ? select([{ value: '', label: '（変更しない）' }, ...categoryOptions(kind)], '') : null;
    const acc = select([{ value: '', label: '（変更しない）' }, ...accountOptions()], '');
    const ex = select([{ value: '', label: '（変更しない）' }, { value: 'on', label: '集計対象外にする' }, { value: 'off', label: '集計対象にする' }], '');
    const date = h('input', { type: 'date', class: 'input' });
    openSheet(`${ids.length}件を一括編集`, h('div', null,
      kind ? field('カテゴリ', cat) : h('p', { class: 'muted small' }, 'カテゴリは、収入または支出の一方だけを選んだときに変更できます。'),
      field('口座（支払元・入金元）', acc), field('集計対象', ex), field('日付', date, { hint: '空欄なら変更しません' }),
      h('p', { class: 'muted small' }, '配当金・ボーナスと連携した取引は対象外になります。')), {
      actions: [{ label: 'キャンセル' }, { label: '適用', primary: true, onClick: async () => {
        const ops = [];
        for (const t of items) {
          if (t.linkId) continue;
          const n2 = { ...t };
          if (cat?.value) n2.categoryId = cat.value;
          if (acc.value) { if (t.type === 'transfer' && t.toAccountId === acc.value) continue; n2.accountId = acc.value; }
          if (ex.value && t.type !== 'transfer') n2.excluded = ex.value === 'on';
          if (date.value) n2.date = date.value;
          ops.push({ store: 'transactions', put: n2 });
        }
        try {
          await app.store.commit(ops, { label: '一括編集' });
          toast(`${ops.length}件を更新しました`, { action: undoAction });
          state.selected.clear();
        } catch (e) { toast(e.message, { type: 'error' }); return false; }
        return true;
      } }],
    });
  }

  function openFilters() {
    const type = select([{ value: '', label: 'すべて' }, { value: 'expense', label: '支出' }, { value: 'income', label: '収入' }, { value: 'transfer', label: '振替' }], state.type);
    const acc = select([{ value: '', label: 'すべて' }, ...accountOptions({ includeArchived: true })], state.accountId);
    const cat = select([{ value: '', label: 'すべて' }, { group: '― 支出 ―', options: [] }, ...categoryOptions('expense'), { group: '― 収入 ―', options: [] }, ...categoryOptions('income')], state.categoryId);
    const ex = select([{ value: '', label: 'すべて' }, { value: 'only', label: '集計対象外のみ' }], state.excluded);
    const sort = select([{ value: 'date-desc', label: '日付（新しい順）' }, { value: 'date-asc', label: '日付（古い順）' }, { value: 'amount-desc', label: '金額（大きい順）' }, { value: 'amount-asc', label: '金額（小さい順）' }], state.sort);
    openSheet('絞り込み・並び替え', h('div', null, field('種別', type), field('口座', acc), field('カテゴリ', cat), field('集計対象', ex), field('並び順', sort)), {
      actions: [
        { label: 'クリア', onClick: () => { Object.assign(state, { type: '', accountId: '', categoryId: '', excluded: '', sort: 'date-desc' }); rerender(); } },
        { label: '適用', primary: true, onClick: () => { Object.assign(state, { type: type.value, accountId: acc.value, categoryId: cat.value, excluded: ex.value, sort: sort.value }); rerender(); } },
      ],
    });
  }

  function rerender() {
    const fresh = render({});
    root.replaceWith(fresh);
  }

  drawList();
  return root;
}

export default { title: '収支', render };
