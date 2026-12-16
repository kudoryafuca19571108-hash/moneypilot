// おこづかい: 家計とは別枠の帳簿。おこづかいの口座（帳簿 = おこづかい）の入出金だけを集計する。
// 家計 → おこづかいの振替は、ここでは収入（受け取り）、家計では支出（カテゴリ「おこづかい」）。js/core/books.js
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, kpi, empty, openSheet, field, select, moneyInput, toast, amountEl, badge } from '../ui/components.js';
import { donut } from '../ui/charts.js';
import { app, txs, allowanceTxs, allowanceAccounts, accountOptions, categoryOptions, catIndex, accountName, saveTransaction, undoAction, currentYm } from '../services.js';
import { makeBalanceCalculator, summarize, byCategory, byMonth, lastMonths } from '../core/ledger.js';
import { bookIndex, touchesBook } from '../core/books.js';
import { addMonths, formatYmJa, formatDateJa, periodOf, periodRangeJa, isValidDate, ymParts } from '../core/dates.js';
import { formatYen } from '../core/money.js';
import { newId } from '../core/ids.js';
import { normalizeAccount } from '../core/schema.js';

const state = { ym: null };

function render() {
  if (!state.ym) state.ym = currentYm();
  const store = app.store;
  const root = h('div', { class: 'page page-allowance' }, pageHeader('おこづかい', { back: '#/more' }));
  const accs = allowanceAccounts().filter((a) => !a.archived).sort((a, b) => a.order - b.order);
  if (!allowanceAccounts().length) {
    root.append(card(null, h('div', null,
      h('p', null, '自分のおこづかいを、家計とは別に管理します。'),
      h('ul', { class: 'bullet small' },
        h('li', null, 'おこづかいの中での使い道は、家計の収支・予算・分析・純資産に含めません。'),
        h('li', null, '家計からおこづかいへ移した額は、家計では支出（カテゴリ「おこづかい」）、おこづかいでは受け取り（収入）として数えます。'),
        h('li', null, '口座の残高は実際のお金の動きで計算します。')),
      h('div', { class: 'form-actions' }, h('button', { type: 'button', class: 'btn btn-primary', id: 'btn-allowance-start', onclick: start }, icon('plus', { size: 18 }), 'おこづかい帳を始める')))));
    return root;
  }

  const today = app.today();
  const calc = makeBalanceCalculator(store.list('accounts'), txs(), store.list('valuations'));
  const balance = accs.reduce((s, a) => s + calc.balanceAt(a.id, today), 0);
  const view = allowanceTxs();
  const monthView = view.filter((t) => periodOf(t.date) === state.ym);
  const sum = summarize(monthView);

  root.append(h('div', { class: 'month-switch' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '前の月', onclick: () => { state.ym = addMonths(state.ym, -1); rerender(); } }, icon('left')),
    h('div', { class: 'month-label' }, formatYmJa(state.ym), periodRangeJa(state.ym) ? h('small', { class: 'period-range' }, periodRangeJa(state.ym)) : null),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '次の月', onclick: () => { state.ym = addMonths(state.ym, 1); rerender(); } }, icon('right'))));

  root.append(h('div', { class: 'kpi-row kpi-4', id: 'allowance-kpi' },
    kpi('残高', formatYen(balance), { tone: balance < 0 ? 'neg' : '', sub: '今日時点' }),
    kpi('受け取り', formatYen(sum.income), { tone: 'pos' }),
    kpi('使ったお金', formatYen(sum.expense), { tone: 'neg' }),
    kpi('収支', formatYen(sum.balance, { sign: true }), { tone: sum.balance >= 0 ? 'pos' : 'neg' })));

  const main = accs[0];
  root.append(h('div', { class: 'form-actions' },
    h('a', { class: 'btn btn-primary', id: 'btn-allowance-expense', href: `#/entry?type=expense&account=${encodeURIComponent(main?.id ?? '')}` }, icon('plus', { size: 18 }), '使ったお金を入力'),
    h('button', { type: 'button', class: 'btn', id: 'btn-allowance-receive', onclick: () => receiveSheet(accs) }, icon('swap', { size: 18 }), '家計から受け取る')));

  // 使い道（カテゴリ別）
  const cats = byCategory(monthView, store.list('categories'));
  if (cats.length) {
    root.append(card('使い道（カテゴリ別）', donut({ items: cats.map((c) => ({ name: c.name, value: c.amount })), centerLabel: '使ったお金', centerValue: formatYen(sum.expense) })));
  }

  // この月の入出金（元の取引。押すと編集）
  const of = bookIndex(store.list('accounts'));
  const byId = new Map(view.map((t) => [t.id, t]));
  const idx = catIndex();
  const list = txs().filter((t) => periodOf(t.date) === state.ym && touchesBook(t, 'allowance', of))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (a.createdAt ?? '') < (b.createdAt ?? '') ? 1 : -1));
  root.append(card('この月の入出金', list.length ? h('ul', { class: 'tx-list', id: 'allowance-list' }, list.map((t) => {
    const v = byId.get(t.id) ?? t;
    const cross = v.crossBook;
    const title = t.payee || t.item || (cross ? (v.type === 'income' ? '家計から受け取り' : '家計へ戻した') : t.type === 'transfer' ? '振替' : idx.nameOf(t.categoryId));
    const sub = t.type === 'transfer' ? `${accountName(t.accountId)} → ${accountName(t.toAccountId)}` : `${idx.nameOf(t.categoryId)} ・ ${accountName(t.accountId)}`;
    return h('li', null, h('a', { class: 'tx-row', href: `#/entry?id=${encodeURIComponent(t.id)}` },
      h('span', { class: ['tx-icon', `tx-${v.type}`] }, icon(v.type === 'income' ? 'arrowDown' : v.type === 'expense' ? 'arrowUp' : 'swap', { size: 18 })),
      h('div', { class: 'tx-main' }, h('div', { class: 'tx-title' }, title, t.payee && t.item && h('span', { class: 'tx-item' }, ` ・ ${t.item}`), t.pairId && badge('ポイント併用', 'info'), cross && badge('家計', 'info')), h('div', { class: 'tx-sub' }, formatDateJa(t.date), ' ・ ', sub, t.memo && h('span', { class: 'tx-memo' }, ` ・ ${t.memo}`))),
      amountEl(v.amount, { type: v.type })));
  })) : empty('この月の入出金はありません')));

  // 月ごとの推移（直近 6 か月）
  const months = lastMonths(state.ym, 6);
  const bm = byMonth(view, months);
  root.append(card('月ごとの推移', h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
    h('thead', null, h('tr', null, ['月', '受け取り', '使ったお金', '収支'].map((x, i) => h('th', { class: i && 'num', scope: 'col' }, x)))),
    h('tbody', null, [...months].reverse().map((m) => { const r = bm.get(m); return h('tr', null, h('th', { scope: 'row' }, `${ymParts(m).y}/${ymParts(m).m}`), h('td', { class: 'num' }, formatYen(r.income)), h('td', { class: 'num' }, formatYen(r.expense)), h('td', { class: ['num', r.balance < 0 && 'tone-neg'] }, formatYen(r.balance, { sign: true }))); }))))));

  // 口座と設定
  const setting = app.store.settings.allowance ?? {};
  const catSel = select([{ value: '', label: '（未分類）' }, ...categoryOptions('expense')], setting.categoryId ?? '', { onchange: async () => {
    await app.store.updateSettings({ allowance: { ...setting, categoryId: catSel.value || null } });
    toast('家計側の分類を変更しました');
  } });
  root.append(card('おこづかいの口座・設定', h('div', null,
    h('ul', { class: 'plain-list' }, accs.map((a) => h('li', null, h('a', { href: `#/accounts?id=${encodeURIComponent(a.id)}` }, a.name), h('span', { class: ['amount', calc.balanceAt(a.id, today) < 0 && 'tone-neg'] }, formatYen(calc.balanceAt(a.id, today)))))),
    h('div', { class: 'form-actions' }, h('a', { class: 'btn btn-small', href: '#/accounts?new=1&book=allowance' }, icon('plus', { size: 16 }), 'おこづかいの口座を追加')),
    field('家計からの受け取りを、家計で数えるカテゴリ', catSel, { hint: '家計の収支・予算・分析では、このカテゴリの支出になります' }),
    h('p', { class: 'small muted' }, 'おこづかいの口座は総資産・純資産に含めません。毎月決まった額を受け取る場合は、定期取引（振替）に登録すると自動で記録できます。'))));
  return root;
}

/** 月の切り替え（データは変わらないので、この画面だけ描き直す。データの変更は app.js が描き直す） */
function rerender() { document.querySelector('.page-allowance')?.replaceWith(render()); }

/** 始める: おこづかいの財布（現金）と、家計側の支出カテゴリ「おこづかい」（なければ作る）を用意する */
async function start() {
  const store = app.store;
  const now = new Date().toISOString();
  const ops = [];
  const acc = normalizeAccount({ id: newId('acc'), name: 'おこづかい（財布）', type: 'cash', book: 'allowance', includeInNetWorth: false, order: store.list('accounts').length, openingDate: app.today(), createdAt: now, updatedAt: now });
  ops.push({ store: 'accounts', put: acc });
  const cats = store.list('categories');
  let cat = cats.find((c) => c.kind === 'expense' && !c.parentId && /^(お?こづかい|お?小遣い)$/.test(c.name));
  if (!cat) {
    cat = { id: store.get('categories', 'cat_e_allowance') ? newId('cat') : 'cat_e_allowance', kind: 'expense', name: 'おこづかい', parentId: null, costType: 'variable', order: Math.max(0, ...cats.filter((c) => c.kind === 'expense' && !c.parentId).map((c) => c.order)) + 1, archived: false, createdAt: now, updatedAt: now };
    ops.push({ store: 'categories', put: cat });
  }
  await store.commit(ops, { label: 'おこづかい帳を始める' });
  await store.updateSettings({ allowance: { ...(store.settings.allowance ?? {}), categoryId: cat.id } });
  toast('おこづかい帳を用意しました（口座「おこづかい（財布）」）');
}

/** 家計の口座からおこづかいの口座へ振替（家計では支出、おこづかいでは受け取り） */
function receiveSheet(accs) {
  const amount = moneyInput(null, { id: 'allowance-amount', 'aria-label': '金額' });
  const date = h('input', { class: 'input', type: 'date', value: app.today() });
  // 出金元の既定: 前回の振替元（家計の口座）→ 銀行口座
  const last = app.store.get('accounts', app.store.settings.lastAccount?.transfer ?? '');
  const bank = app.store.list('accounts').filter((a) => !a.archived && a.book !== 'allowance' && a.type === 'bank').sort((a, b) => a.order - b.order)[0];
  const from = select(accountOptions({ filter: (a) => a.book !== 'allowance' && a.type !== 'credit_card' }), (last && last.book !== 'allowance' ? last.id : bank?.id) ?? '', { 'aria-label': '家計の口座' });
  const to = select(accs.map((a) => ({ value: a.id, label: a.name })), accs[0]?.id, { 'aria-label': 'おこづかいの口座' });
  const memo = h('input', { class: 'input', maxlength: 200, placeholder: '例: 12月分' });
  openSheet('家計から受け取る', h('div', null,
    field('金額', amount), h('div', { class: 'grid-2' }, field('日付', date), field('受け取る口座', to)), field('家計の口座（出金元）', from), field('メモ', memo),
    h('p', { class: 'small muted' }, '家計の口座からの振替として記録します。家計では支出、おこづかいでは受け取りとして数えます。')), {
    actions: [
      { label: 'キャンセル' },
      { label: '記録する', primary: true, onClick: async () => {
        const v = amount.getAmount();
        if (!v || v <= 0) { toast('金額を入力してください', { type: 'error' }); return false; }
        if (!isValidDate(date.value)) { toast('日付を入力してください', { type: 'error' }); return false; }
        await saveTransaction({ id: newId('tx'), date: date.value, type: 'transfer', amount: v, accountId: from.value, toAccountId: to.value, categoryId: null, payee: 'おこづかい', memo: memo.value.trim(), paymentMethod: '', excluded: false }, { silent: true });
        toast(`${formatYen(v)} を受け取りました`, { action: undoAction });
        return true;
      } },
    ],
  });
}

export default { title: 'おこづかい', render };
