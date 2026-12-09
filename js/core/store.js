// アプリ全体のデータストア。起動時に全データをメモリへ読み込み、変更は commit() で
// 「IndexedDB へ保存 → 成功したらメモリへ反映」の順に行う（保存に失敗したら画面の状態も変えない）。
// commit() は逆操作を記録するので、編集・削除を「元に戻す」ことができる。

import { STORES, DATA_SCHEMA_VERSION, validateRecord, defaultCategories, defaultAccounts, defaultSettings, migrateData } from './schema.js';
import { nowIso } from './ids.js';

const UNDO_LIMIT = 30;

export class Store {
  constructor(backend) {
    this.backend = backend;
    this.data = {};
    for (const s of STORES) this.data[s] = new Map();
    this.meta = new Map();
    this.undoStack = [];
    this.listeners = new Set();
    this.rev = 0;
  }

  async init() {
    await this.backend.open();
    const raw = await this.backend.loadAll();
    const meta = new Map((raw.meta ?? []).map((m) => [m.key, m.value]));
    const ver = meta.get('schemaVersion');
    if (ver == null) {
      // 初回起動（または空の DB）
      const hasAny = STORES.some((s) => (raw[s] ?? []).length);
      if (!hasAny) {
        await this.seed();
        return this;
      }
    }
    if (ver != null && ver < DATA_SCHEMA_VERSION) {
      const data = {};
      for (const s of STORES) data[s] = raw[s] ?? [];
      data.meta = Object.fromEntries(meta);
      const migrated = migrateData(data, ver);
      await this.replaceAll(migrated, { keepUndo: false });
      return this;
    }
    for (const s of STORES) for (const r of raw[s] ?? []) this.data[s].set(r.id, r);
    this.meta = meta;
    if (!this.meta.has('settings')) this.meta.set('settings', defaultSettings());
    this.mergeSettingsDefaults();
    return this;
  }

  mergeSettingsDefaults() {
    const def = defaultSettings();
    const cur = this.meta.get('settings') ?? {};
    const merged = { ...def, ...cur, forecast: { ...def.forecast, ...(cur.forecast ?? {}) } };
    // 新しいダッシュボード項目が追加されたら末尾に追加
    const ids = new Set((merged.dashboardWidgets ?? []).map((w) => w.id));
    merged.dashboardWidgets = [...(merged.dashboardWidgets ?? []), ...def.dashboardWidgets.filter((w) => !ids.has(w.id))];
    this.meta.set('settings', merged);
  }

  async seed() {
    const now = nowIso();
    const ops = [
      ...defaultCategories(now).map((r) => ({ store: 'categories', put: r })),
      ...defaultAccounts(now).map((r) => ({ store: 'accounts', put: r })),
      { store: 'meta', put: { key: 'schemaVersion', value: DATA_SCHEMA_VERSION } },
      { store: 'meta', put: { key: 'createdAt', value: now } },
      { store: 'meta', put: { key: 'settings', value: defaultSettings() } },
    ];
    await this.backend.apply(ops);
    this.applyToMemory(ops);
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(info) {
    this.rev += 1;
    for (const fn of this.listeners) fn(info);
  }

  list(store) {
    return [...this.data[store].values()];
  }

  get(store, id) {
    return id == null ? undefined : this.data[store].get(id);
  }

  getMeta(key) {
    return this.meta.get(key);
  }

  get settings() {
    return this.meta.get('settings');
  }

  async updateSettings(patch) {
    const next = { ...this.settings, ...patch };
    await this.commit([{ store: 'meta', put: { key: 'settings', value: next } }], { undoable: false });
  }

  async setMeta(key, value) {
    await this.commit([{ store: 'meta', put: { key, value } }], { undoable: false });
  }

  /** 現在の状態から、ops を打ち消す逆操作を作る。 */
  inverseOf(ops) {
    const inv = [];
    const seen = new Set();
    for (const o of ops) {
      const id = o.store === 'meta' ? (o.put ? o.put.key : o.del) : (o.put ? o.put.id : o.del);
      const k = `${o.store}\u0000${id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const prev = o.store === 'meta'
        ? (this.meta.has(id) ? { key: id, value: structuredClone(this.meta.get(id)) } : undefined)
        : this.data[o.store].get(id);
      inv.unshift(prev ? { store: o.store, put: structuredClone(prev) } : { store: o.store, del: id });
    }
    return inv;
  }

  prepare(ops) {
    const now = nowIso();
    return ops.map((o) => {
      if (!o.put || o.store === 'meta') return o;
      const prev = this.data[o.store].get(o.put.id);
      const rec = { ...o.put, createdAt: o.put.createdAt ?? prev?.createdAt ?? now, updatedAt: o.raw ? o.put.updatedAt ?? now : now };
      const errs = validateRecord(o.store, rec);
      if (errs.length) throw new Error(`入力内容に誤りがあります: ${errs.join(' / ')}`);
      return { store: o.store, put: rec };
    });
  }

  applyToMemory(ops) {
    for (const o of ops) {
      if (o.store === 'meta') {
        if (o.put) this.meta.set(o.put.key, o.put.value);
        else this.meta.delete(o.del);
      } else if (o.put) this.data[o.store].set(o.put.id, o.put);
      else this.data[o.store].delete(o.del);
    }
  }

  /**
   * 変更を確定する。label を付けると「元に戻す」対象になる。
   * @returns {Promise<{undoable:boolean}>}
   */
  async commit(ops, { label = '', undoable = true } = {}) {
    if (!ops.length) return { undoable: false };
    const prepared = this.prepare(ops);
    const inverse = undoable ? this.inverseOf(prepared) : null;
    await this.backend.apply(prepared);
    this.applyToMemory(prepared);
    if (undoable) {
      this.undoStack.push({ label, inverse });
      if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    }
    this.emit({ ops: prepared, label });
    return { undoable };
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  async undo() {
    const last = this.undoStack.pop();
    if (!last) return null;
    await this.backend.apply(last.inverse);
    this.applyToMemory(last.inverse);
    this.emit({ ops: last.inverse, label: `取り消し: ${last.label}`, undo: true });
    return last.label;
  }

  /** 全データをエクスポート用のプレーンオブジェクトにする。 */
  dump() {
    const out = {};
    for (const s of STORES) out[s] = this.list(s).map((r) => structuredClone(r));
    out.meta = Object.fromEntries([...this.meta.entries()].map(([k, v]) => [k, structuredClone(v)]));
    return out;
  }

  /** 全データを置き換える（バックアップ復元）。data は検証済みであること。 */
  async replaceAll(data, { keepUndo = false } = {}) {
    const ops = [];
    for (const s of STORES) for (const r of data[s] ?? []) ops.push({ store: s, put: r });
    const meta = { ...(data.meta ?? {}), schemaVersion: DATA_SCHEMA_VERSION };
    if (!meta.settings) meta.settings = defaultSettings();
    for (const [key, value] of Object.entries(meta)) ops.push({ store: 'meta', put: { key, value } });
    // 消去と書き込みを 1 トランザクションで行う（途中で失敗しても元のデータが残る）
    await this.backend.apply(ops, { clear: true });
    for (const s of STORES) this.data[s].clear();
    this.meta.clear();
    this.applyToMemory(ops);
    this.mergeSettingsDefaults();
    if (!keepUndo) this.undoStack = [];
    this.emit({ ops: [], label: 'replaceAll', reset: true });
  }

  async clearAll() {
    await this.backend.clear();
    for (const s of STORES) this.data[s].clear();
    this.meta.clear();
    this.undoStack = [];
    await this.seed();
    this.emit({ ops: [], label: 'clearAll', reset: true });
  }
}
