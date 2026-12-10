// SecurityGuard: 端末の外への通信を JavaScript の層でも止める（CSP と二重の防御）。
//  - 画面: index.html の最初のスクリプトとして読み込む（アプリ・ライブラリより先に実行される）
//  - pdf.js の Worker: js/security/pdf-worker.mjs が最初に import する
//  - Service Worker: sw.js の先頭で importScripts する
// 許可するのは同一オリジン（アプリ自身のファイル）だけ。それ以外の通信 API は例外を投げるか失敗を返す。
// 止めた試みは globalThis.__mpGuard.blocked に記録する（内容は保存・送信しない。テストで確認するため）。
// 通常の <script> とモジュール（import）のどちらで読み込んでも動くよう、export を使わず strict mode で書く。
(function installGuard() {
  'use strict';
  const g = globalThis;
  if (g.__mpGuard) return;
  const origin = g.location && g.location.origin && g.location.origin !== 'null' ? g.location.origin : null;
  const blocked = [];
  const state = Object.freeze({ get blocked() { return blocked.slice(); }, version: 1 });
  Object.defineProperty(g, '__mpGuard', { value: state, configurable: false, writable: false, enumerable: false });

  // 同一オリジンか（相対 URL はページの場所から解決。blob: は作成元のオリジンで判定。data: などは不可）
  const sameOrigin = (u) => {
    try {
      const raw = typeof u === 'string' ? u : u && typeof u.url === 'string' ? u.url : String(u);
      const url = new URL(raw, g.location.href);
      return origin != null && (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'blob:') && url.origin === origin;
    } catch {
      return false;
    }
  };
  const deny = (api) => {
    blocked.push({ api, at: Date.now() });
    const msg = `SecurityGuard: ${api} による端末の外への通信を止めました`;
    if (g.console && g.console.warn) g.console.warn(msg);
    return new TypeError(msg);
  };
  const lock = (obj, key, value) => {
    try { Object.defineProperty(obj, key, { value, configurable: false, writable: false }); } catch { /* 既に固定されている場合はそのまま */ }
  };

  // fetch: 同一オリジンのみ
  if (typeof g.fetch === 'function') {
    const origFetch = g.fetch.bind(g);
    lock(g, 'fetch', function fetch(input, init) {
      if (!sameOrigin(input)) return Promise.reject(deny('fetch'));
      return origFetch(input, init);
    });
  }

  // XMLHttpRequest: 同一オリジンのみ
  if (typeof g.XMLHttpRequest === 'function') {
    const open = g.XMLHttpRequest.prototype.open;
    lock(g.XMLHttpRequest.prototype, 'open', function guardedOpen(method, url, ...rest) {
      if (!sameOrigin(url)) throw deny('XMLHttpRequest');
      return open.call(this, method, url, ...rest);
    });
  }

  // 常に外部へつながる API は使わせない
  for (const name of ['WebSocket', 'EventSource', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) {
    if (typeof g[name] === 'function') {
      lock(g, name, function Blocked() { throw deny(name); });
    }
  }

  // sendBeacon: 送らずに false を返す
  if (g.navigator && typeof g.navigator.sendBeacon === 'function') {
    lock(g.navigator, 'sendBeacon', function sendBeacon(url) { deny('sendBeacon'); return false; });
  }

  // Worker / SharedWorker: 同一オリジンのスクリプトのみ
  for (const name of ['Worker', 'SharedWorker']) {
    const Orig = g[name];
    if (typeof Orig !== 'function') continue;
    const Guarded = function (url, opts) {
      if (!sameOrigin(url)) throw deny(name);
      return new Orig(url, opts);
    };
    Guarded.prototype = Orig.prototype;
    lock(g, name, Guarded);
  }

  // importScripts（クラシック Worker）: 同一オリジンのみ
  if (typeof g.importScripts === 'function') {
    const orig = g.importScripts.bind(g);
    lock(g, 'importScripts', function importScripts(...urls) {
      for (const u of urls) if (!sameOrigin(u)) throw deny('importScripts');
      return orig(...urls);
    });
  }

  // 画面だけにある経路
  if (typeof g.document === 'object' && g.document) {
    // 別ウィンドウ（外部サイト）を開かせない。アプリは window.open を使わない
    if (typeof g.open === 'function') {
      const origOpen = g.open.bind(g);
      lock(g, 'open', function open(url, ...rest) {
        if (url && !sameOrigin(url)) { deny('window.open'); return null; }
        return origOpen(url, ...rest);
      });
    }
    // 外部リンクのクリック（アプリには外部リンクがない。差し込まれた場合の保険）
    g.document.addEventListener('click', (e) => {
      const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (a && !a.hasAttribute('download') && !sameOrigin(a.href)) { e.preventDefault(); deny('link'); }
    }, true);
    // 外部へのフォーム送信（CSP form-action 'none' と二重）。submit() は submit イベントを出さないため本体も包む
    g.document.addEventListener('submit', (e) => {
      const f = e.target;
      if (f && f.action && !sameOrigin(f.action)) { e.preventDefault(); deny('form'); }
    }, true);
    if (g.HTMLFormElement && typeof g.HTMLFormElement.prototype.submit === 'function') {
      const submit = g.HTMLFormElement.prototype.submit;
      lock(g.HTMLFormElement.prototype, 'submit', function guardedSubmit() {
        if (this.action && !sameOrigin(this.action)) throw deny('form');
        return submit.call(this);
      });
    }
  }
})();
