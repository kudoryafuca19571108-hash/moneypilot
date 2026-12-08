// 自動分類ルール: 店舗名にパターンが含まれるとき、カテゴリ（と口座）を自動で選ぶ。
// ルールがない店舗は、過去の同じ店舗名の取引から推定する（端末内で完結）。
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, empty, iconButton, toast, openSheet, field, select } from '../ui/components.js';
import { app, catIndex, categoryOptions, txs, undoAction } from '../services.js';
import { suggestCategory } from '../core/suggest.js';
import { newId } from '../core/ids.js';

const MATCH = { contains: 'を含む', startsWith: 'で始まる', equals: 'と一致' };

function render() {
  const rules = app.store.list('rules').sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
  const idx = catIndex();
  const root = h('div', { class: 'page' }, pageHeader('自動分類ルール', { back: '#/more', actions: [h('button', { type: 'button', class: 'btn btn-small btn-primary', onclick: () => edit(null) }, icon('plus', { size: 16 }), '追加')] }));
  const test = h('input', { class: 'input', placeholder: '店舗名を入れて推定結果を確認' });
  const out = h('p', { class: 'small' });
  test.addEventListener('input', () => {
    const s = suggestCategory(test.value, { rules, txs: txs(), type: 'expense' }) ?? suggestCategory(test.value, { rules, txs: txs(), type: 'income' });
    out.textContent = test.value ? (s ? `→ ${idx.nameOf(s.categoryId)}（${s.reason}）` : '→ 推定なし（未分類）') : '';
  });
  root.append(card('推定のテスト', h('div', null, test, out)));
  root.append(card('ルール（上から順に適用）', rules.length ? h('ul', { class: 'manage-list' }, rules.map((r) => h('li', null,
    h('button', { type: 'button', class: 'manage-main link-btn', onclick: () => edit(r) }, h('strong', null, `「${r.pattern}」${MATCH[r.match]}`), h('small', null, `→ ${idx.nameOf(r.categoryId)}`)),
    iconButton('trash', '削除', async () => {
      await app.store.commit([{ store: 'rules', del: r.id }], { label: 'ルールの削除' });
      toast('削除しました', { action: undoAction });
    })))) : empty('ルールはありません。過去の取引からの推定だけが使われます。')));
  return root;
}

function edit(r) {
  const d = r ?? { id: newId('rule'), pattern: '', match: 'contains', type: 'expense', categoryId: null, priority: (app.store.list('rules').length + 1) * 10, active: true };
  const pattern = h('input', { class: 'input', value: d.pattern, maxlength: 100, placeholder: '例: セブン' });
  const match = select(Object.entries(MATCH).map(([value, label]) => ({ value, label })), d.match);
  const type = select([{ value: 'expense', label: '支出' }, { value: 'income', label: '収入' }], d.type ?? 'expense', { onchange: () => { cat.replaceWith(cat = mkCat(type.value)); } });
  const mkCat = (k) => select(categoryOptions(k), d.categoryId ?? '');
  let cat = mkCat(d.type ?? 'expense');
  const box = h('div', null, field('店舗名のパターン', pattern, { hint: '全角/半角・大文字/小文字・空白の違いは無視して照合します' }), field('条件', match), field('種別', type), h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'カテゴリ'), cat));
  openSheet(r ? 'ルールを編集' : 'ルールを追加', box, {
    actions: [{ label: 'キャンセル' }, { label: '保存', primary: true, onClick: async () => {
      const c = box.querySelector('label.field:last-child select');
      if (!pattern.value.trim() || !c.value) { toast('パターンとカテゴリを入力してください', { type: 'error' }); return false; }
      await app.store.commit([{ store: 'rules', put: { ...d, pattern: pattern.value.trim(), match: match.value, type: type.value, categoryId: c.value } }], { label: 'ルールの保存' });
      toast('保存しました', { action: undoAction });
      return true;
    } }],
  });
}

export default { title: '自動分類ルール', render };
