// 統一アイコンセット（24px グリッド、線幅 1.8、角丸）。外部アイコンフォントは使わない。
import { s } from './dom.js';

const P = {
  home: ['M3 10.5 12 3l9 7.5', 'M5 9.5V20h14V9.5', 'M10 20v-5h4v5'],
  list: ['M8 6h13', 'M8 12h13', 'M8 18h13', 'M3.5 6h.01', 'M3.5 12h.01', 'M3.5 18h.01'],
  plus: ['M12 5v14', 'M5 12h14'],
  wallet: ['M3 7a2 2 0 0 1 2-2h13v4', 'M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2Z', 'M16 14.5h.01'],
  grid: ['M4 4h6v6H4z', 'M14 4h6v6h-6z', 'M4 14h6v6H4z', 'M14 14h6v6h-6z'],
  chart: ['M4 20V10', 'M10 20V4', 'M16 20v-7', 'M22 20H2'],
  target: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M12 12h.01'],
  coins: ['M9 11c3.3 0 6-1.3 6-3s-2.7-3-6-3-6 1.3-6 3 2.7 3 6 3Z', 'M3 8v4c0 1.7 2.7 3 6 3s6-1.3 6-3V8', 'M3 12v4c0 1.7 2.7 3 6 3 1.2 0 2.3-.2 3.2-.5', 'M15 14.5c3.3 0 6-1.3 6-3', 'M21 11.5v4c0 1.7-2.7 3-6 3'],
  gift: ['M4 11h16v9H4z', 'M3 7h18v4H3z', 'M12 7v13', 'M12 7S10.5 3 8 3.8C6 4.5 7 7 9 7', 'M12 7s1.5-4 4-3.2C18 4.5 17 7 15 7'],
  trend: ['M3 17l6-6 4 4 8-8', 'M15 7h6v6'],
  settings: ['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z'],
  search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Z', 'M20 20l-3.5-3.5'],
  filter: ['M3 5h18l-7 8.5V19l-4 2v-7.5L3 5Z'],
  edit: ['M4 20h4L19 9l-4-4L4 16v4Z', 'M13.5 6.5l4 4'],
  trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
  repeat: ['M17 2l3 3-3 3', 'M4 11V9a4 4 0 0 1 4-4h12', 'M7 22l-3-3 3-3', 'M20 13v2a4 4 0 0 1-4 4H4'],
  upload: ['M12 16V4', 'M7 9l5-5 5 5', 'M4 20h16'],
  download: ['M12 4v12', 'M7 11l5 5 5-5', 'M4 20h16'],
  lock: ['M5 11h14v10H5z', 'M8 11V7a4 4 0 0 1 8 0v4'],
  undo: ['M9 14 4 9l5-5', 'M4 9h11a5 5 0 0 1 0 10h-3'],
  close: ['M6 6l12 12', 'M18 6 6 18'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  right: ['M9 5l7 7-7 7'],
  left: ['M15 5l-7 7 7 7'],
  calendar: ['M4 6h16v15H4z', 'M4 10h16', 'M8 3v4', 'M16 3v4'],
  tag: ['M3 12V3h9l9 9-9 9-9-9Z', 'M7.5 7.5h.01'],
  card: ['M3 6h18v12H3z', 'M3 10h18', 'M7 15h3'],
  bank: ['M3 9l9-5 9 5', 'M4 10h16', 'M6 10v8', 'M10 10v8', 'M14 10v8', 'M18 10v8', 'M3 20h18'],
  swap: ['M7 4 3 8l4 4', 'M3 8h14', 'M17 12l4 4-4 4', 'M21 16H7'],
  arrowUp: ['M12 19V5', 'M6 11l6-6 6 6'],
  arrowDown: ['M12 5v14', 'M6 13l6 6 6-6'],
  alert: ['M12 3 2 20h20L12 3Z', 'M12 10v4', 'M12 17h.01'],
  info: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 11v5', 'M12 8h.01'],
  file: ['M6 3h8l4 4v14H6z', 'M14 3v4h4'],
  shield: ['M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Z', 'M9 12l2 2 4-4'],
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  star: ['M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8-4.2-4.1 5.9-.9L12 3.5Z'],
  layers: ['M12 3 2 8l10 5 10-5-10-5Z', 'M2 13l10 5 10-5', 'M2 17.5l10 5 10-5'],
  pie: ['M12 3v9h9a9 9 0 1 1-9-9Z', 'M15 3.5A9 9 0 0 1 20.5 9H15V3.5Z'],
  rule: ['M4 6h10', 'M4 12h7', 'M4 18h10', 'M17 9l3 3-3 3', 'M14 12h6'],
};

export function icon(name, { size = 22, cls = '' } = {}) {
  const paths = P[name] ?? P.info;
  return s('svg', { class: `icon ${cls}`.trim(), width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' },
    paths.map((d) => s('path', { d })));
}

/** ロゴ: コンパス + 航路 */
export function logo(size = 28) {
  return s('svg', { class: 'logo', width: size, height: size, viewBox: '0 0 64 64', 'aria-hidden': 'true' },
    s('circle', { cx: 32, cy: 32, r: 29, class: 'logo-ring' }),
    s('path', { d: 'M14 44c8-2 12-10 18-14s12-4 18-14', class: 'logo-route' }),
    s('path', { d: 'M32 12l5 20-5 20-5-20z', class: 'logo-needle' }),
    s('path', { d: 'M32 12l5 20h-10z', class: 'logo-needle-n' }),
    s('circle', { cx: 32, cy: 32, r: 3, class: 'logo-hub' }));
}
