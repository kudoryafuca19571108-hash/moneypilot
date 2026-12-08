// カテゴリ管理（大分類・小分類、固定費/変動費の区分、並び替え、非表示）。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, field, select, toast, confirmDialog, segmented, badge, iconButton, openSheet, toggle } from '../ui/components.js';
import { app, txs, undoAction } from '../services.js';
import { newId } from '../core/ids.js';

const st = { kind: 'expense' };

function render() {
  const cats = app.store.list('categories').filter((c) => c.kind === st.kind);
  const majors = cats.filter((c) => !c.parentId).sort((a, b) => a.order - b.order);
  const root = h('div', { class: 'page' }, pageHeader('カテゴリ管理', { back: '#/more', actions: [h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => editSheet(null, null) }, icon('plus', { size: 16 }), '大分類を追加')] }));
  root.append(segmented([{ value: 'expense', label: '支出' }, { value: 'income', label: '収入' }], st.kind, (v) => { st.kind = v; root.replaceWith(render()); }, { name: '種別' }));
  for (const [i, m] of majors.entries()) {
    const subs = cats.filter((c) => c.parentId === m.id).sort((a, b) => a.order - b.order);
    root.append(card(null, h('div', null,
      h('div', { class: 'cat-major' },
        h('button', { type: 'button', class: 'link-btn cat-name', onclick: () => editSheet(m, null) }, m.name),
        m.kind === 'expense' && badge(m.costType === 'fixed' ? '固定費' : '変動費', m.costType === 'fixed' ? 'info' : 'muted'),
        m.archived && badge('非表示', 'muted'),
        h('span', { class: 'spacer' }),
        iconButton('arrowUp', '上へ', () => move(majors, i, -1)),
        iconButton('arrowDown', '下へ', () => move(majors, i, 1)),
        iconButton('plus', '小分類を追加', () => editSheet(null, m))),
      subs.length ? h('div', { class: 'chip-row wrap' }, subs.map((c) => h('button', { type: 'button', class: ['chip', c.archived && 'chip-ghost'], onclick: () => editSheet(c, m) }, c.name))) : null), { cls: 'cat-card' }));
  }
  return root;
}

async function move(items, i, d) {
  const j = i + d;
  if (j < 0 || j >= items.length) return;
  const arr = [...items];
  [arr[i], arr[j]] = [arr[j], arr[i]];
  await app.store.commit(arr.map((c, k) => ({ store: 'categories', put: { ...c, order: k } })), { undoable: false });
}

function editSheet(c, parent) {
  const isNew = !c;
  const d = c ?? { id: newId('cat'), kind: st.kind, name: '', parentId: parent?.id ?? null, costType: parent?.costType ?? (st.kind === 'expense' ? 'variable' : null), order: 999, archived: false };
  const name = h('input', { class: 'input', value: d.name, maxlength: 40 });
  const cost = select([{ value: 'variable', label: '変動費' }, { value: 'fixed', label: '固定費' }], d.costType ?? 'variable');
  let archived = d.archived;
  const used = !isNew && txs().some((t) => t.categoryId === d.id);
  const hasChildren = !isNew && app.store.list('categories').some((x) => x.parentId === d.id);
  openSheet(isNew ? (parent ? `「${parent.name}」に小分類を追加` : '大分類を追加') : 'カテゴリを編集', h('div', null,
    field('名前', name),
    d.kind === 'expense' && !d.parentId && field('区分', cost, { hint: '予算の着地予測・固定費/変動費の分析に使います（小分類は大分類の区分に従います）' }),
    toggle('非表示にする（過去の取引はそのまま）', archived, (v) => { archived = v; })), {
    actions: [
      !isNew && { label: '削除', danger: true, onClick: async () => {
        if (used || hasChildren) { toast('使用中または小分類があるカテゴリは削除できません。非表示にしてください。', { type: 'error' }); return false; }
        if (!(await confirmDialog(`「${d.name}」を削除しますか？`, { danger: true, confirmText: '削除' }))) return false;
        await app.store.commit([{ store: 'categories', del: d.id }, ...app.store.list('budgets').filter((b) => b.categoryId === d.id).map((b) => ({ store: 'budgets', del: b.id }))], { label: 'カテゴリの削除' });
        toast('削除しました', { action: undoAction });
        return true;
      } },
      { label: 'キャンセル' },
      { label: '保存', primary: true, onClick: async () => {
        if (!name.value.trim()) { toast('名前を入力してください', { type: 'error' }); return false; }
        const rec = { ...d, name: name.value.trim(), archived, costType: d.kind === 'expense' ? (d.parentId ? parent?.costType ?? d.costType : cost.value) : null };
        const ops = [{ store: 'categories', put: rec }];
        // 大分類の区分を変えたら小分類にも反映
        if (!d.parentId && d.kind === 'expense') for (const s of app.store.list('categories').filter((x) => x.parentId === d.id && x.costType !== rec.costType)) ops.push({ store: 'categories', put: { ...s, costType: rec.costType } });
        await app.store.commit(ops, { label: isNew ? 'カテゴリの追加' : 'カテゴリの編集' });
        toast('保存しました', { action: undoAction });
        return true;
      } },
    ].filter(Boolean),
  });
}

export default { title: 'カテゴリ管理', render };
