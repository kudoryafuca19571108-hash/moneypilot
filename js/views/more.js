import { h } from '../ui/dom.js';
import { icon, logo } from '../ui/icons.js';
import { pageHeader } from '../ui/components.js';
import { APP_VERSION } from '../version.js';

const ITEMS = [
  ['予算', 'budget', 'target', '月間・年間予算と着地予測'],
  ['配当金', 'dividends', 'coins', '配当金の記録・目標'],
  ['ボーナス', 'bonus', 'gift', '賞与の配分計画と実績'],
  ['給与明細', 'payslips', 'file', '明細 PDF の読み取り・控除の内訳'],
  ['おこづかい', 'allowance', 'wallet', '家計とは別枠のおこづかい帳'],
  ['保険', 'insurance', 'shield', '契約内容のメモ・書類の保存・年間保険料'],
  ['シミュレーション', 'forecast', 'trend', '将来資産の試算'],
  ['分析', 'reports', 'chart', '月次・年次の家計分析'],
  ['口座管理', 'accounts', 'bank', '口座・カード・ローン'],
  ['カテゴリ管理', 'categories', 'tag', '大分類・小分類'],
  ['定期取引', 'recurring', 'repeat', '固定費・サブスクの自動登録'],
  ['テンプレート', 'templates', 'star', 'よく使う取引'],
  ['自動分類ルール', 'rules', 'rule', '店舗名からカテゴリを推定'],
  ['CSV 取り込み', 'import', 'upload', 'マネーフォワード・カード明細'],
  ['設定・バックアップ', 'settings', 'settings', '表示・バックアップ・データ管理'],
];

function render() {
  return h('div', { class: 'page' },
    pageHeader('その他'),
    h('ul', { class: 'menu-grid' }, ITEMS.map(([label, route, ic, desc]) => h('li', null, h('a', { class: 'menu-item', href: `#/${route}` },
      h('span', { class: 'menu-icon' }, icon(ic)), h('span', { class: 'menu-text' }, h('strong', null, label), h('small', null, desc)))))),
    h('div', { class: 'about' }, logo(40), h('div', null, h('strong', null, 'MoneyPilot'), h('div', { class: 'small muted' }, `バージョン ${APP_VERSION} ・ データはこの端末内にのみ保存されます`))));
}

export default { title: 'その他', render };
