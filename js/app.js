// 起動処理・ルーター・レイアウト。
import { Store } from './core/store.js';
import { IdbBackend } from './core/db.js';
import { APP_VERSION } from './version.js';
import { app, runRecurring } from './services.js';
import { h, mount, $ } from './ui/dom.js';
import { icon, logo } from './ui/icons.js';
import { toast, closeAllSheets, closeTopSheet } from './ui/components.js';
import { isAndroidApp } from './platform.js';
import { setPeriodStartDay } from './core/dates.js';

import dashboard from './views/dashboard.js';
import transactions from './views/transactions.js';
import entry from './views/entry.js';
import assets from './views/assets.js';
import more from './views/more.js';
import budget from './views/budget.js';
import dividends from './views/dividends.js';
import bonus from './views/bonus.js';
import forecast from './views/forecast.js';
import reports from './views/reports.js';
import settings from './views/settings.js';
import accounts from './views/accounts.js';
import categories from './views/categories.js';
import recurring from './views/recurring.js';
import templates from './views/templates.js';
import rules from './views/rules.js';
import importView from './views/import.js';
import payslips from './views/payslips.js';
import allowance from './views/allowance.js';
import insurance from './views/insurance.js';

const ROUTES = {
  home: dashboard, tx: transactions, entry, assets, more, budget, dividends, bonus, payslips, forecast, reports,
  settings, accounts, categories, recurring, templates, rules, import: importView, allowance, insurance,
};

// サイドバー（PC・iPad 横）とボトムナビ（スマホ）
const SIDE = [
  ['home', 'ホーム', 'home'], ['tx', '収支', 'list'], ['entry', '入力', 'plus'], ['assets', '資産', 'wallet'],
  ['budget', '予算', 'target'], ['dividends', '配当金', 'coins'], ['bonus', 'ボーナス', 'gift'], ['payslips', '給与明細', 'file'],
  ['allowance', 'おこづかい', 'wallet'], ['insurance', '保険', 'shield'], ['forecast', 'シミュレーション', 'trend'], ['reports', '分析', 'chart'], ['settings', '設定', 'settings'],
];
const BOTTOM = [['home', 'ホーム', 'home'], ['tx', '収支', 'list'], ['entry', '入力', 'plus'], ['assets', '資産', 'wallet'], ['more', 'その他', 'grid']];
const MORE_ROUTES = new Set(['more', 'budget', 'dividends', 'bonus', 'payslips', 'forecast', 'reports', 'settings', 'accounts', 'categories', 'recurring', 'templates', 'rules', 'import', 'allowance', 'insurance']);

let current = { name: null, params: null, view: null };

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query] = raw.split('?');
  const name = ROUTES[path] ? path : 'home';
  return { name, params: Object.fromEntries(new URLSearchParams(query ?? '')) };
}

function navItem([route, label, ic], { bottom = false } = {}) {
  return h('a', { href: `#/${route}`, class: ['nav-item', route === 'entry' && bottom && 'nav-fab'], dataset: { route } },
    h('span', { class: 'nav-icon' }, icon(ic, { size: bottom && route === 'entry' ? 28 : 22 })),
    h('span', { class: 'nav-label' }, label));
}

function layout() {
  const root = $('#app');
  mount(root,
    h('aside', { class: 'sidebar', 'aria-label': 'メインメニュー' },
      h('a', { class: 'brand', href: '#/home' }, logo(30), h('span', { class: 'brand-text' }, h('strong', null, 'MoneyPilot'), h('small', null, 'Navigate your financial future.'))),
      h('nav', { class: 'side-nav' }, SIDE.map((x) => navItem(x))),
      h('div', { class: 'side-foot' }, `v${APP_VERSION}`)),
    h('div', { class: 'main' },
      h('div', { id: 'banner-root' }),
      h('main', { id: 'view', tabindex: '-1' })),
    h('nav', { class: 'bottom-nav', 'aria-label': 'メインメニュー' }, BOTTOM.map((x) => navItem(x, { bottom: true }))));
}

function highlightNav(name) {
  for (const a of document.querySelectorAll('.nav-item')) {
    const r = a.dataset.route;
    const on = r === name || (r === 'more' && MORE_ROUTES.has(name) && !a.closest('.sidebar'));
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

function render({ keepScroll = false } = {}) {
  const { name, params } = parseHash();
  const view = ROUTES[name];
  const same = current.name === name && JSON.stringify(current.params) === JSON.stringify(params);
  const y = keepScroll && same ? window.scrollY : 0;
  if (current.name && current.name !== name && name === 'entry') app.prevHash = `#/${current.name}`;
  current = { name, params, view };
  const el = $('#view');
  try {
    mount(el, view.render(params));
  } catch (e) {
    console.error(e);
    mount(el, h('div', { class: 'card error-card' }, h('h2', null, '画面の表示中にエラーが発生しました'), h('p', { class: 'pre small' }, String(e?.message ?? e))));
  }
  document.title = `${view.title ?? ''}${view.title ? ' - ' : ''}MoneyPilot`;
  highlightNav(name);
  window.scrollTo(0, y);
}

function applyTheme() {
  const pref = app.store?.settings?.theme ?? 'system';
  const dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0B1722' : '#142C40');
}
app.applyTheme = applyTheme;

function showBanner(content) {
  const root = $('#banner-root');
  if (root) mount(root, content);
}

function registerSW() {
  // Android 版は画面一式を APK に同梱しており、更新は APK の入れ替えで行うため Service Worker を使わない
  if (isAndroidApp || !('serviceWorker' in navigator) || location.protocol === 'file:') return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    const offer = (w) => showBanner(h('div', { class: 'banner banner-info', role: 'status' },
      h('span', null, '新しいバージョンがあります。データはそのまま引き継がれます。'),
      h('button', { class: 'btn btn-small btn-primary', type: 'button', onclick: () => { app.swUpdating = true; w.postMessage({ type: 'SKIP_WAITING' }); } }, '更新する')));
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); });
    });
  }).catch((e) => console.warn('Service Worker の登録に失敗しました', e));
  // 「更新する」を押したときだけ再読み込みする（初回インストール時の clients.claim では再読み込みしない）
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (app.swUpdating && !reloading) { reloading = true; location.reload(); } });
}

async function boot() {
  layout();
  try {
    app.store = await new Store(new IdbBackend()).init();
  } catch (e) {
    console.error(e);
    mount($('#view'), h('div', { class: 'card error-card' }, h('h2', null, 'データを読み込めませんでした'), h('p', { class: 'pre' }, String(e?.message ?? e)),
      h('p', { class: 'small muted' }, 'プライベートブラウズ（シークレットモード）ではデータを保存できない場合があります。')));
    return;
  }
  applyTheme();
  setPeriodStartDay(app.store.settings.monthStartDay);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  let pending = null;
  app.store.on((info) => {
    if (info.reset) applyTheme();
    setPeriodStartDay(app.store.settings.monthStartDay); // 復元・取り消しで設定が変わった場合も追従
    if (current.view?.live === false && !info.reset) return; // 入力中の画面は再描画しない
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(() => render({ keepScroll: true }));
  });
  window.addEventListener('hashchange', () => { closeAllSheets(); render(); });
  // Android の戻るボタン: 開いているシートがあれば閉じる（MainActivity.onBackPressed から呼ばれる）
  if (isAndroidApp) window.mpHandleBack = () => closeTopSheet();
  window.addEventListener('mp:db-versionchange', () => toast('別のタブでアプリが更新されました。再読み込みしてください。', { type: 'error' }));
  await runRecurring().catch((e) => console.error(e));
  render();
  registerSW();
  // ブラウザによるデータ自動削除を避けるため永続ストレージを要求（許可されるかはブラウザ次第）
  navigator.storage?.persist?.().catch(() => {});
}

boot();
