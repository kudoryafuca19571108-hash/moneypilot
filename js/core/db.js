// IndexedDB バックエンド。ストア構成の変更は DB_VERSION を上げ、upgrade() に段階的な処理を追加する。
// （データ内容の変換は schema.js の MIGRATIONS で行う。ここは入れ物の作成だけ。）

import { STORES } from './schema.js';

export const DB_NAME = 'moneypilot';
export const DB_VERSION = 3;

// DB_VERSION 1 で作成したストア（以後のバージョンで追加したストアは upgrade() の各段階で作る）
const STORES_V1 = STORES.slice(0, STORES.indexOf('attachments') + 1);

function upgrade(db, oldVersion, tx) {
  if (oldVersion < 1) {
    db.createObjectStore('meta', { keyPath: 'key' });
    for (const s of STORES_V1) {
      const os = db.createObjectStore(s, { keyPath: 'id' });
      if (s === 'transactions') {
        os.createIndex('date', 'date');
        os.createIndex('accountId', 'accountId');
      }
      if (s === 'valuations') os.createIndex('accountId', 'accountId');
      if (s === 'dividends') os.createIndex('date', 'date');
    }
  }
  if (oldVersion < 2) {
    db.createObjectStore('payslips', { keyPath: 'id' }); // 給与明細（v0.3.0）
  }
  if (oldVersion < 3) {
    db.createObjectStore('insurances', { keyPath: 'id' }); // 保険（v0.10.0）
  }
  // if (oldVersion < 4) { ... 新しいストアやインデックスの追加 ... }
  void tx;
}

const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export class IdbBackend {
  constructor(name = DB_NAME) {
    this.name = name;
    this.db = null;
  }

  async open() {
    if (!globalThis.indexedDB) throw new Error('このブラウザは IndexedDB に対応していないため、データを保存できません。');
    this.db = await new Promise((resolve, reject) => {
      const r = indexedDB.open(this.name, DB_VERSION);
      r.onupgradeneeded = (ev) => upgrade(r.result, ev.oldVersion, r.transaction);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('他のタブで MoneyPilot が古いバージョンのまま開かれています。他のタブを閉じてから再読み込みしてください。'));
    });
    this.db.onversionchange = () => {
      this.db.close();
      globalThis.dispatchEvent?.(new CustomEvent('mp:db-versionchange'));
    };
    return this;
  }

  async loadAll() {
    const names = ['meta', ...STORES];
    const tx = this.db.transaction(names, 'readonly');
    const out = {};
    await Promise.all(names.map(async (n) => { out[n] = await req2p(tx.objectStore(n).getAll()); }));
    return out;
  }

  /**
   * ops: [{store, put}|{store, del}] を 1 トランザクションで適用（全部成功か全部失敗）。
   * clear: true なら同じトランザクションで全ストアを空にしてから適用する（復元・移行用。失敗しても元のデータが残る）
   */
  apply(ops, { clear = false } = {}) {
    if (!ops.length && !clear) return Promise.resolve();
    const names = clear ? ['meta', ...STORES] : [...new Set(ops.map((o) => o.store))];
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(names, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('保存が中断されました（ストレージ容量不足の可能性があります）'));
      if (clear) for (const n of names) tx.objectStore(n).clear();
      for (const o of ops) {
        const os = tx.objectStore(o.store);
        if (o.put) os.put(o.put);
        else os.delete(o.del);
      }
    });
  }

  clear() {
    const names = ['meta', ...STORES];
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(names, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      for (const n of names) tx.objectStore(n).clear();
    });
  }
}

/** テスト用のメモリバックエンド（同じインターフェース）。 */
export class MemoryBackend {
  constructor() {
    this.data = { meta: new Map() };
    for (const s of STORES) this.data[s] = new Map();
    this.failNext = false;
  }
  async open() { return this; }
  async loadAll() {
    const out = {};
    for (const [k, m] of Object.entries(this.data)) out[k] = [...m.values()].map((v) => structuredClone(v));
    return out;
  }
  async apply(ops, { clear = false } = {}) {
    if (this.failNext) { this.failNext = false; throw new Error('simulated failure'); }
    if (clear) for (const m of Object.values(this.data)) m.clear();
    for (const o of ops) {
      const key = o.store === 'meta' ? (o.put ? o.put.key : o.del) : (o.put ? o.put.id : o.del);
      if (o.put) this.data[o.store].set(key, structuredClone(o.put));
      else this.data[o.store].delete(key);
    }
  }
  async clear() { for (const m of Object.values(this.data)) m.clear(); }
}
