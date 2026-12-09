import { h, clear } from './dom.js';
import { icon } from './icons.js';
import { formatYen, parseAmount } from '../core/money.js';

// ---- トースト（「元に戻す」ボタン付き） ------------------------------------
let toastTimer = null;
export function toast(message, { action, actionLabel = '元に戻す', type = 'info', duration = 4500 } = {}) {
  const root = document.getElementById('toast-root');
  clear(root);
  const el = h('div', { class: ['toast', `toast-${type}`], role: type === 'error' ? 'alert' : 'status' },
    h('span', { class: 'toast-msg' }, message),
    action && h('button', { class: 'toast-action', type: 'button', onclick: async () => { clear(root); await action(); } }, icon('undo', { size: 18 }), actionLabel));
  root.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), type === 'error' ? duration * 2 : duration);
}

// ---- シート（モーダル） ----------------------------------------------------
const sheetStack = [];
export function openSheet(title, body, { actions = [], wide = false, onClose } = {}) {
  const root = document.getElementById('modal-root');
  const prevFocus = document.activeElement;
  const close = () => {
    overlay.remove();
    const i = sheetStack.indexOf(close);
    if (i >= 0) sheetStack.splice(i, 1);
    document.removeEventListener('keydown', onKey);
    onClose?.();
    prevFocus?.focus?.();
  };
  const onKey = (e) => { if (e.key === 'Escape' && sheetStack.at(-1) === close) close(); };
  const footer = actions.length ? h('div', { class: 'sheet-actions' }, actions.map((a) => h('button', {
    type: 'button', class: ['btn', a.primary && 'btn-primary', a.danger && 'btn-danger'],
    onclick: async () => { const r = await a.onClick?.(); if (r !== false) close(); },
  }, a.label))) : null;
  const panel = h('div', { class: ['sheet', wide && 'sheet-wide'], role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'sheet-head' },
      h('h2', { class: 'sheet-title' }, title),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': '閉じる', onclick: close }, icon('close'))),
    h('div', { class: 'sheet-body' }, body),
    footer);
  const overlay = h('div', { class: 'overlay', onmousedown: (e) => { if (e.target === overlay) close(); } }, panel);
  root.append(overlay);
  sheetStack.push(close);
  document.addEventListener('keydown', onKey);
  setTimeout(() => (panel.querySelector('[autofocus]') ?? panel.querySelector('input,select,textarea,button:not(.icon-btn)'))?.focus(), 30);
  return { close, panel };
}

/** 最前面のシートを閉じる。閉じたら true（Android の戻るボタン用） */
export function closeTopSheet() {
  const top = sheetStack.at(-1);
  if (!top) return false;
  top();
  return true;
}

export function closeAllSheets() {
  while (sheetStack.length) sheetStack.at(-1)();
}

export function confirmDialog(message, { title = '確認', confirmText = 'OK', danger = false, detail } = {}) {
  return new Promise((resolve) => {
    let ok = false;
    openSheet(title, h('div', null, h('p', { class: 'confirm-msg' }, message), detail && h('p', { class: 'muted small pre' }, detail)), {
      actions: [
        { label: 'キャンセル', onClick: () => {} },
        { label: confirmText, primary: !danger, danger, onClick: () => { ok = true; } },
      ],
      onClose: () => resolve(ok),
    });
  });
}

export function promptDialog(message, { title = '入力', type = 'text', placeholder = '', confirmText = 'OK', value = '' } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input', { type, class: 'input', placeholder, value, autocomplete: type === 'password' ? 'new-password' : 'off' });
    const sh = openSheet(title, h('form', { onsubmit: (e) => { e.preventDefault(); result = input.value; sh.close(); } },
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, message), input)), {
      actions: [{ label: 'キャンセル' }, { label: confirmText, primary: true, onClick: () => { result = input.value; } }],
      onClose: () => resolve(result),
    });
  });
}

// ---- 入力部品 --------------------------------------------------------------
export function field(label, control, { hint, cls } = {}) {
  return h('label', { class: ['field', cls] }, h('span', { class: 'field-label' }, label), control, hint && h('span', { class: 'field-hint' }, hint));
}

export function select(options, value, attrs = {}) {
  return h('select', { class: 'input', ...attrs }, options.map((o) => {
    if (o.group) return h('optgroup', { label: o.group }, o.options.map((x) => h('option', { value: x.value, selected: x.value === value }, x.label)));
    return h('option', { value: o.value, selected: o.value === value, disabled: o.disabled }, o.label);
  }));
}

/** 金額入力（全角数字・カンマ可、フォーカスを外すと桁区切り表示） */
export function moneyInput(value, attrs = {}) {
  const el = h('input', { class: ['input', 'input-money', attrs.class], type: 'text', inputmode: 'numeric', autocomplete: 'off', enterkeyhint: 'done', ...attrs, value: value != null && value !== '' ? Number(value).toLocaleString('ja-JP') : '' });
  el.addEventListener('blur', () => {
    const v = parseAmount(el.value);
    if (v != null) el.value = v.toLocaleString('ja-JP');
  });
  el.addEventListener('focus', () => { el.value = el.value.replace(/,/g, ''); el.select(); });
  el.getAmount = () => parseAmount(el.value);
  return el;
}

export function segmented(options, value, onChange, { cls = '', name = '' } = {}) {
  const wrap = h('div', { class: ['segmented', cls], role: 'radiogroup', 'aria-label': name });
  const render = (v) => {
    clear(wrap);
    for (const o of options) {
      wrap.append(h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(o.value === v), class: ['seg', o.value === v && 'active', o.cls],
        onclick: () => { render(o.value); onChange(o.value); },
      }, o.icon && icon(o.icon, { size: 18 }), o.label));
    }
    wrap.value = v;
  };
  render(value);
  wrap.setValue = render;
  return wrap;
}

export function toggle(label, checked, onChange) {
  const input = h('input', { type: 'checkbox', checked, onchange: () => onChange?.(input.checked) });
  return h('label', { class: 'toggle' }, input, h('span', { class: 'toggle-track', 'aria-hidden': 'true' }), h('span', null, label));
}

// ---- 表示部品 --------------------------------------------------------------
export function card(title, body, { action, cls, id } = {}) {
  return h('section', { class: ['card', cls], id },
    (title || action) && h('div', { class: 'card-head' }, title && h('h2', { class: 'card-title' }, title), action),
    body);
}

/** KPI タイル */
export function kpi(label, value, { tone, sub, cls } = {}) {
  return h('div', { class: ['kpi', cls] },
    h('div', { class: 'kpi-label' }, label),
    h('div', { class: ['kpi-value', tone && `tone-${tone}`] }, value),
    sub && h('div', { class: 'kpi-sub' }, sub));
}

export function yen(v, opts) {
  return formatYen(v, opts);
}

export function amountEl(v, { type, sign = false } = {}) {
  const tone = type === 'income' ? 'pos' : type === 'expense' ? 'neg' : type === 'transfer' ? 'muted' : v > 0 ? 'pos' : v < 0 ? 'neg' : '';
  const shown = type === 'expense' ? -v : v;
  return h('span', { class: ['amount', tone && `tone-${tone}`] }, formatYen(shown, { sign: sign || type === 'income' }));
}

export function empty(message, action) {
  return h('div', { class: 'empty' }, h('p', null, message), action);
}

/** 進捗バー（予算消化率）。rate: 0〜, warn: 着地予測超過 */
export function progress(rate, { over, warn, label } = {}) {
  const pct = Math.max(0, Math.min(1, rate ?? 0)) * 100;
  const tone = over ? 'neg' : warn ? 'warn' : 'pos';
  const bar = h('div', { class: ['progress-bar', `bg-${tone}`] });
  bar.style.width = `${pct}%`;
  return h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round((rate ?? 0) * 100), 'aria-label': label ?? '消化率' }, bar);
}

export function badge(text, tone = '') {
  return h('span', { class: ['badge', tone && `badge-${tone}`] }, text);
}

export function pageHeader(title, { back, actions = [] } = {}) {
  return h('div', { class: 'page-head' },
    back && h('a', { href: back, class: 'icon-btn', 'aria-label': '戻る' }, icon('left')),
    h('h1', { class: 'page-title' }, title),
    h('div', { class: 'page-actions' }, actions));
}

export function iconButton(name, label, onClick, cls = '') {
  return h('button', { type: 'button', class: ['icon-btn', cls], 'aria-label': label, title: label, onclick: onClick }, icon(name));
}

export function table(headers, rows, { cls, numeric = [] } = {}) {
  return h('div', { class: 'table-wrap' }, h('table', { class: ['table', cls] },
    h('thead', null, h('tr', null, headers.map((x, i) => h('th', { class: numeric.includes(i) && 'num', scope: 'col' }, x)))),
    h('tbody', null, rows.map((r) => h('tr', { class: r.cls }, (r.cells ?? r).map((c, i) => h(i === 0 ? 'th' : 'td', { class: numeric.includes(i) && 'num', scope: i === 0 ? 'row' : null }, c)))))));
}
