import { h } from '../ui/dom.js';
import { pageHeader, card, empty, iconButton, toast, confirmDialog, openSheet, field, moneyInput } from '../ui/components.js';
import { app, catIndex, accountName, undoAction } from '../services.js';
import { formatYen } from '../core/money.js';
import { TX_TYPE_LABEL } from '../core/schema.js';

function render() {
  const list = app.store.list('templates').sort((a, b) => a.order - b.order);
  const idx = catIndex();
  const root = h('div', { class: 'page' }, pageHeader('テンプレート', { back: '#/more' }));
  root.append(h('p', { class: 'small muted' }, 'テンプレートは入力画面の上部に表示され、タップすると内容が入力されます。新しいテンプレートは入力画面の「テンプレートに登録」から作成します。'));
  if (!list.length) { root.append(empty('テンプレートはまだありません。', h('a', { class: 'btn', href: '#/entry' }, '入力画面へ'))); return root; }
  root.append(card(null, h('ul', { class: 'manage-list' }, list.map((tp, i) => h('li', null,
    h('a', { class: 'manage-main', href: `#/entry?template=${encodeURIComponent(tp.id)}` }, h('strong', null, tp.name),
      h('small', null, `${TX_TYPE_LABEL[tp.template.type]} ・ ${tp.template.type === 'transfer' ? `${accountName(tp.template.accountId)} → ${accountName(tp.template.toAccountId)}` : idx.nameOf(tp.template.categoryId)} ・ ${tp.template.amount ? formatYen(tp.template.amount) : '金額は都度入力'} ・ 使用 ${tp.useCount ?? 0}回`)),
    iconButton('arrowUp', '上へ', () => move(list, i, -1)),
    iconButton('edit', '編集', () => edit(tp)),
    iconButton('trash', '削除', async () => {
      if (!(await confirmDialog(`「${tp.name}」を削除しますか？`, { danger: true, confirmText: '削除' }))) return;
      await app.store.commit([{ store: 'templates', del: tp.id }], { label: 'テンプレートの削除' });
      toast('削除しました', { action: undoAction });
    }))))));
  return root;
}

async function move(list, i, d) {
  const j = i + d;
  if (j < 0 || j >= list.length) return;
  const arr = [...list];
  [arr[i], arr[j]] = [arr[j], arr[i]];
  await app.store.commit(arr.map((x, k) => ({ store: 'templates', put: { ...x, order: k } })), { undoable: false });
}

function edit(tp) {
  const name = h('input', { class: 'input', value: tp.name, maxlength: 80 });
  const amt = moneyInput(tp.template.amount || null, { placeholder: '空欄 = 都度入力' });
  openSheet('テンプレートを編集', h('div', null, field('名前', name), field('金額', amt)), {
    actions: [{ label: 'キャンセル' }, { label: '保存', primary: true, onClick: async () => {
      if (!name.value.trim()) { toast('名前を入力してください', { type: 'error' }); return false; }
      await app.store.commit([{ store: 'templates', put: { ...tp, name: name.value.trim(), template: { ...tp.template, amount: Math.max(0, amt.getAmount() ?? 0) } } }], { label: 'テンプレートの編集' });
      toast('保存しました', { action: undoAction });
      return true;
    } }],
  });
}

export default { title: 'テンプレート', render };
