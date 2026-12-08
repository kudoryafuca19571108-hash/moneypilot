// 軽量 SVG グラフ（外部ライブラリなし）。コンテナ幅に合わせて描画し、リサイズで再描画する。
// 色は CSS クラス（.s-income 等 / .c1〜.c8）で指定し、ライト・ダークで切り替える。
// ホバー（タッチ）でツールチップ、2 系列以上は凡例を表示する。

import { h, s, clear } from './dom.js';
import { formatYen, formatYenShort } from '../core/money.js';

function niceStep(range, count) {
  const raw = range / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}

function niceScale(min, max, count = 4) {
  if (min === max) { max = min + 1; }
  const step = niceStep(max - min, count);
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { lo, hi, ticks };
}

function responsive(build, { height, cls }) {
  const wrap = h('div', { class: ['chart', cls] });
  wrap.style.height = `${height}px`;
  let lastW = 0;
  const draw = () => {
    const w = Math.floor(wrap.clientWidth);
    if (!w || w === lastW) return;
    lastW = w;
    clear(wrap);
    build(wrap, w, height);
  };
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => draw());
    ro.observe(wrap);
  }
  requestAnimationFrame(draw);
  return wrap;
}

function legend(series) {
  if (series.length < 2) return null;
  return h('div', { class: 'chart-legend' }, series.map((x) => h('span', { class: 'legend-item' },
    h('span', { class: ['legend-swatch', x.cls, x.kind === 'line' && 'legend-line'] }), x.name)));
}

function tooltip(wrap) {
  const tip = h('div', { class: 'chart-tip', role: 'status' });
  tip.hidden = true;
  wrap.append(tip);
  return {
    show(x, title, rows, w) {
      clear(tip);
      tip.append(h('div', { class: 'tip-title' }, title), ...rows.map((r) => h('div', { class: 'tip-row' },
        r.cls && h('span', { class: ['legend-swatch', r.cls] }), h('span', { class: 'tip-name' }, r.name), h('span', { class: 'tip-val' }, r.value))));
      tip.hidden = false;
      const tw = tip.offsetWidth;
      tip.style.left = `${Math.max(0, Math.min(w - tw, x - tw / 2))}px`;
    },
    hide() { tip.hidden = true; },
  };
}

function axes(g, { yScale, ticks, x0, x1, fmt }) {
  for (const t of ticks) {
    const y = yScale(t);
    g.append(s('line', { x1: x0, x2: x1, y1: y, y2: y, class: t === 0 ? 'axis-zero' : 'grid' }));
    g.append(s('text', { x: x0 - 6, y: y + 4, class: 'axis-label', 'text-anchor': 'end' }, fmt(t)));
  }
}

function xLabels(g, labels, xAt, y, width) {
  const maxLabels = Math.max(2, Math.floor(width / 44));
  const every = Math.ceil(labels.length / maxLabels);
  labels.forEach((l, i) => {
    if (i % every !== 0 && i !== labels.length - 1) return;
    if (i !== labels.length - 1 && labels.length - 1 - i < every && i % every === 0 && i !== 0) return;
    g.append(s('text', { x: xAt(i), y, class: 'axis-label', 'text-anchor': 'middle' }, l));
  });
}

/**
 * 棒グラフ（系列を横並び。stacked=true で積み上げ）。line を渡すと同じ軸に折れ線を重ねる。
 * series: [{name, cls, values}]
 */
export function barChart({ labels, series, line, height = 220, fmt = formatYenShort, tipFmt = formatYen, stacked = false, titles }) {
  const all = [...series, ...(line ? [{ ...line, kind: 'line' }] : [])];
  const chart = responsive((wrap, W, H) => {
    const m = { l: 46, r: 10, t: 10, b: 22 };
    let min = 0;
    let max = 0;
    labels.forEach((_, i) => {
      if (stacked) {
        let pos = 0;
        let neg = 0;
        for (const x of series) { const v = x.values[i] ?? 0; if (v >= 0) pos += v; else neg += v; }
        max = Math.max(max, pos); min = Math.min(min, neg);
      } else for (const x of series) { max = Math.max(max, x.values[i] ?? 0); min = Math.min(min, x.values[i] ?? 0); }
      if (line) { max = Math.max(max, line.values[i] ?? 0); min = Math.min(min, line.values[i] ?? 0); }
    });
    const sc = niceScale(min, max);
    const ih = H - m.t - m.b;
    const yScale = (v) => m.t + ih - ((v - sc.lo) / (sc.hi - sc.lo)) * ih;
    const band = (W - m.l - m.r) / Math.max(1, labels.length);
    const xAt = (i) => m.l + band * i + band / 2;
    const svg = s('svg', { width: W, height: H, class: 'chart-svg', role: 'img', 'aria-label': all.map((x) => x.name).join('・') });
    const g = s('g');
    axes(g, { yScale, ticks: sc.ticks, x0: m.l, x1: W - m.r, fmt });
    const inner = Math.min(band * 0.72, stacked ? 28 : 18 * series.length + 4);
    const bw = stacked ? inner : Math.max(2, (inner - 2 * (series.length - 1)) / series.length);
    labels.forEach((_, i) => {
      let posBase = 0;
      let negBase = 0;
      series.forEach((x, k) => {
        const v = x.values[i] ?? 0;
        if (!v) return;
        let y0;
        let y1;
        let bx;
        if (stacked) {
          const base = v >= 0 ? posBase : negBase;
          y0 = yScale(base); y1 = yScale(base + v);
          if (v >= 0) posBase += v; else negBase += v;
          bx = xAt(i) - bw / 2;
        } else {
          y0 = yScale(0); y1 = yScale(v);
          bx = xAt(i) - inner / 2 + k * (bw + 2);
        }
        const top = Math.min(y0, y1);
        const hgt = Math.max(1, Math.abs(y1 - y0) - (stacked ? 2 : 0));
        const r = Math.min(4, bw / 2, hgt);
        g.append(s('path', { class: ['bar', x.cls].join(' '), d: roundedBar(bx, top, bw, hgt, r, v >= 0) }));
      });
    });
    if (line) {
      const pts = line.values.map((v, i) => [xAt(i), yScale(v ?? 0)]);
      g.append(s('path', { class: ['line', line.cls].join(' '), d: pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join('') }));
      if (labels.length <= 24) pts.forEach((p) => g.append(s('circle', { cx: p[0], cy: p[1], r: 3.5, class: ['dot', line.cls].join(' ') })));
    }
    xLabels(g, labels, xAt, H - 6, W - m.l - m.r);
    const guide = s('rect', { class: 'hover-band', x: 0, y: m.t, width: band, height: ih, visibility: 'hidden' });
    g.prepend(guide);
    svg.append(g);
    wrap.append(svg);
    const tip = tooltip(wrap);
    const onMove = (e) => {
      const rect = svg.getBoundingClientRect();
      const i = Math.floor((e.clientX - rect.left - m.l) / band);
      if (i < 0 || i >= labels.length) { tip.hide(); guide.setAttribute('visibility', 'hidden'); return; }
      guide.setAttribute('x', m.l + band * i);
      guide.setAttribute('visibility', 'visible');
      tip.show(xAt(i), titles?.[i] ?? labels[i], all.map((x) => ({ name: x.name, cls: x.cls, value: tipFmt(x.values[i] ?? 0) })), W);
    };
    svg.addEventListener('pointermove', onMove);
    svg.addEventListener('pointerdown', onMove);
    svg.addEventListener('pointerleave', () => { tip.hide(); guide.setAttribute('visibility', 'hidden'); });
  }, { height });
  return h('div', { class: 'chart-block' }, legend(all), chart);
}

function roundedBar(x, y, w, hgt, r, up) {
  // データ端（上向きなら上辺、下向きなら下辺）だけを角丸にする
  if (up) return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
  return `M${x},${y}V${y + hgt - r}Q${x},${y + hgt} ${x + r},${y + hgt}H${x + w - r}Q${x + w},${y + hgt} ${x + w},${y + hgt - r}V${y}Z`;
}

/**
 * 折れ線グラフ。series: [{name, cls, values, dash?}]、areaBetween: [上の系列 index, 下の系列 index] で差分を塗る
 */
export function lineChart({ labels, series, height = 220, fmt = formatYenShort, tipFmt = formatYen, areaBetween, includeZero = true, titles, endLabels = true }) {
  const chart = responsive((wrap, W, H) => {
    const showEnd = endLabels && series.length > 1 && series.length <= 4 && W > 420;
    const m = { l: 46, r: showEnd ? 74 : 12, t: 12, b: 22 };
    const vals = series.flatMap((x) => x.values.filter((v) => v != null));
    let min = Math.min(...vals, includeZero ? 0 : Infinity);
    let max = Math.max(...vals, includeZero ? 0 : -Infinity);
    if (!Number.isFinite(min)) { min = 0; max = 1; }
    const sc = niceScale(min, max);
    const ih = H - m.t - m.b;
    const yScale = (v) => m.t + ih - ((v - sc.lo) / (sc.hi - sc.lo)) * ih;
    const iw = W - m.l - m.r;
    const xAt = (i) => m.l + (labels.length <= 1 ? iw / 2 : (iw * i) / (labels.length - 1));
    const svg = s('svg', { width: W, height: H, class: 'chart-svg', role: 'img', 'aria-label': series.map((x) => x.name).join('・') });
    const g = s('g');
    axes(g, { yScale, ticks: sc.ticks, x0: m.l, x1: W - m.r, fmt });
    if (areaBetween) {
      const [a, b] = areaBetween.map((k) => series[k]);
      const top = a.values.map((v, i) => [xAt(i), yScale(v ?? 0)]);
      const bot = b.values.map((v, i) => [xAt(i), yScale(v ?? 0)]).reverse();
      g.append(s('path', { class: ['area', a.cls].join(' '), d: `M${[...top, ...bot].map((p) => p.join(',')).join('L')}Z` }));
    }
    const ends = [];
    for (const x of series) {
      const pts = x.values.map((v, i) => (v == null ? null : [xAt(i), yScale(v)]));
      let d = '';
      pts.forEach((p, i) => { if (p) d += `${d && pts[i - 1] ? 'L' : 'M'}${p[0]},${p[1]}`; });
      g.append(s('path', { class: ['line', x.cls, x.dash && 'dashed'].filter(Boolean).join(' '), d }));
      const last = [...pts].reverse().find(Boolean);
      if (last && labels.length <= 36) pts.forEach((p) => p && labels.length <= 13 && g.append(s('circle', { cx: p[0], cy: p[1], r: 3, class: ['dot', x.cls].join(' ') })));
      if (last) ends.push({ y: last[1], x: last[0], name: x.name });
    }
    if (showEnd) {
      ends.sort((p, q) => p.y - q.y);
      for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 14) ends[i].y = ends[i - 1].y + 14;
      for (const e of ends) g.append(s('text', { x: e.x + 8, y: e.y + 4, class: 'end-label' }, e.name));
    }
    xLabels(g, labels, xAt, H - 6, iw);
    const guide = s('line', { class: 'crosshair', y1: m.t, y2: m.t + ih, x1: 0, x2: 0, visibility: 'hidden' });
    g.append(guide);
    svg.append(g);
    wrap.append(svg);
    const tip = tooltip(wrap);
    const onMove = (e) => {
      const rect = svg.getBoundingClientRect();
      const rel = (e.clientX - rect.left - m.l) / iw;
      const i = Math.round(rel * (labels.length - 1));
      if (i < 0 || i >= labels.length) { tip.hide(); guide.setAttribute('visibility', 'hidden'); return; }
      guide.setAttribute('x1', xAt(i)); guide.setAttribute('x2', xAt(i)); guide.setAttribute('visibility', 'visible');
      tip.show(xAt(i), titles?.[i] ?? labels[i], series.map((x) => ({ name: x.name, cls: x.cls, value: x.values[i] == null ? '—' : tipFmt(x.values[i]) })), W);
    };
    svg.addEventListener('pointermove', onMove);
    svg.addEventListener('pointerdown', onMove);
    svg.addEventListener('pointerleave', () => { tip.hide(); guide.setAttribute('visibility', 'hidden'); });
  }, { height });
  return h('div', { class: 'chart-block' }, legend(series.map((x) => ({ ...x, kind: 'line' }))), chart);
}

/**
 * ドーナツ（構成比）。8 区分を超える分は「その他」にまとめる（色を生成しない）。
 * items: [{name, value}]
 */
export function donut({ items, size = 168, centerLabel, centerValue, fmt = formatYen, onSelect }) {
  const pos = items.filter((x) => x.value > 0);
  let shown = pos;
  if (pos.length > 8) {
    const rest = pos.slice(7).reduce((a, b) => a + b.value, 0);
    shown = [...pos.slice(0, 7), { name: 'その他', value: rest, other: true }];
  }
  const total = shown.reduce((a, b) => a + b.value, 0);
  const R = size / 2;
  const r0 = R * 0.62;
  const svg = s('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, class: 'donut', role: 'img', 'aria-label': '構成比' });
  let a0 = -Math.PI / 2;
  const tipEl = h('div', { class: 'donut-center' }, h('div', { class: 'donut-label' }, centerLabel ?? '合計'), h('div', { class: 'donut-value' }, centerValue ?? fmt(total)));
  const setCenter = (label, value) => { clear(tipEl); tipEl.append(h('div', { class: 'donut-label' }, label), h('div', { class: 'donut-value' }, value)); };
  shown.forEach((it, i) => {
    const frac = total ? it.value / total : 0;
    const a1 = a0 + frac * Math.PI * 2;
    const gap = shown.length > 1 ? Math.min(0.02, frac * Math.PI) : 0;
    const p = arc(R, R, R - 1, r0, a0 + gap / 2, a1 - gap / 2);
    const el = s('path', { d: p, class: ['slice', it.other ? 'c-other' : `c${i + 1}`].join(' '), tabindex: 0 });
    const pct = `${(frac * 100).toFixed(1)}%`;
    const on = () => setCenter(it.name, `${fmt(it.value)}（${pct}）`);
    el.addEventListener('pointerenter', on);
    el.addEventListener('focus', on);
    el.addEventListener('pointerdown', on);
    el.addEventListener('pointerleave', () => setCenter(centerLabel ?? '合計', centerValue ?? fmt(total)));
    if (onSelect && !it.other) el.addEventListener('click', () => onSelect(it));
    svg.append(el);
    a0 = a1;
  });
  if (!total) svg.append(s('circle', { cx: R, cy: R, r: (R + r0) / 2, class: 'donut-empty', 'stroke-width': R - r0 }));
  const legendEl = h('ul', { class: 'donut-legend' }, shown.map((it, i) => h('li', null,
    h('span', { class: ['legend-swatch', it.other ? 'c-other' : `c${i + 1}`] }),
    h('span', { class: 'dl-name' }, it.name),
    h('span', { class: 'dl-pct' }, total ? `${((it.value / total) * 100).toFixed(1)}%` : '—'),
    h('span', { class: 'dl-val' }, fmt(it.value)))));
  return h('div', { class: 'donut-wrap' }, h('div', { class: 'donut-box' }, svg, tipEl), legendEl);
}

function arc(cx, cy, R, r, a0, a1) {
  if (a1 - a0 >= Math.PI * 2 - 1e-6) a1 = a0 + Math.PI * 2 - 1e-4;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const p = (rad, a) => `${cx + rad * Math.cos(a)},${cy + rad * Math.sin(a)}`;
  return `M${p(R, a0)}A${R},${R} 0 ${large} 1 ${p(R, a1)}L${p(r, a1)}A${r},${r} 0 ${large} 0 ${p(r, a0)}Z`;
}

/** 横棒（ランキング・内訳） items: [{name, value, sub?}] */
export function hbars(items, { fmt = formatYen, max, cls = 's-expense' } = {}) {
  const mx = max ?? Math.max(1, ...items.map((x) => Math.abs(x.value)));
  return h('ul', { class: 'hbars' }, items.map((it) => {
    const bar = h('span', { class: ['hbar', it.cls ?? cls] });
    bar.style.width = `${Math.max(0.5, (Math.abs(it.value) / mx) * 100)}%`;
    return h('li', null, h('div', { class: 'hbar-head' }, h('span', { class: 'hbar-name' }, it.name), h('span', { class: 'hbar-val' }, fmt(it.value), it.sub && h('span', { class: 'muted small' }, ` ${it.sub}`))), h('div', { class: 'hbar-track' }, bar));
  }));
}
