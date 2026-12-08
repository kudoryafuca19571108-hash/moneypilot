// バックアップ（JSON）と復元。暗号化バックアップは Web Crypto（PBKDF2-SHA256 → AES-256-GCM）。
// 鍵・パスワードはどこにも保存しない。パスワードを忘れると復元できない。

import { STORES, DATA_SCHEMA_VERSION, BACKUP_FORMAT, BACKUP_FORMAT_ENCRYPTED, validateRecord, validateReferences, migrateData } from './schema.js';
import { APP_VERSION } from '../version.js';

export const MAX_BACKUP_BYTES = 100 * 1024 * 1024;
const PBKDF2_ITERATIONS = 600000;

export function buildBackup(dump, exportedAt = new Date().toISOString()) {
  const data = {};
  for (const s of STORES) data[s] = dump[s] ?? [];
  data.meta = { ...(dump.meta ?? {}) };
  delete data.meta.schemaVersion;
  return { format: BACKUP_FORMAT, schemaVersion: DATA_SCHEMA_VERSION, appVersion: APP_VERSION, exportedAt, data };
}

export function backupFileName(prefix = 'moneypilot-backup', ext = 'json', now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${prefix}-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.${ext}`;
}

const b64 = (u8) => {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password, salt, iterations) {
  const subtle = globalThis.crypto.subtle;
  const base = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptBackup(obj, password, { iterations = PBKDF2_ITERATIONS } = {}) {
  if (!password || password.length < 8) throw new Error('パスワードは 8 文字以上にしてください');
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, iterations);
  const plain = new TextEncoder().encode(JSON.stringify(obj));
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  return {
    format: BACKUP_FORMAT_ENCRYPTED, version: 1, appVersion: APP_VERSION, exportedAt: obj.exportedAt,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: b64(salt) },
    cipher: { name: 'AES-GCM', iv: b64(iv) },
    data: b64(ct),
  };
}

export async function decryptBackup(enc, password) {
  if (enc?.kdf?.name !== 'PBKDF2' || enc?.cipher?.name !== 'AES-GCM') throw new Error('対応していない暗号化形式です');
  const it = enc.kdf.iterations;
  if (!Number.isInteger(it) || it < 100000 || it > 10000000) throw new Error('暗号化パラメータが不正です');
  const key = await deriveKey(password, unb64(enc.kdf.salt), it);
  let plain;
  try {
    plain = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(enc.cipher.iv) }, key, unb64(enc.data));
  } catch {
    throw new Error('パスワードが違うか、ファイルが破損しています');
  }
  return JSON.parse(new TextDecoder().decode(plain));
}

export function isEncrypted(obj) {
  return obj?.format === BACKUP_FORMAT_ENCRYPTED;
}

/** 文字列を JSON として読む（サイズ上限・形式確認） */
export function parseJsonFile(text) {
  if (text.length > MAX_BACKUP_BYTES) throw new Error('ファイルが大きすぎます');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('JSON として読み込めません。MoneyPilot のバックアップファイルか確認してください。');
  }
}

/**
 * バックアップを検証してストア形式のデータを返す。不正があれば例外（何も変更しない）。
 * @returns {{data, summary}}
 */
export function validateBackup(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('バックアップの形式が不正です');
  if (obj.format !== BACKUP_FORMAT) throw new Error('MoneyPilot のバックアップファイルではありません');
  if (!Number.isInteger(obj.schemaVersion)) throw new Error('スキーマバージョンがありません');
  if (!obj.data || typeof obj.data !== 'object') throw new Error('データ部分がありません');
  let data = {};
  for (const s of STORES) {
    const arr = obj.data[s] ?? [];
    if (!Array.isArray(arr)) throw new Error(`${s} が配列ではありません`);
    data[s] = arr;
  }
  const meta = obj.data.meta && typeof obj.data.meta === 'object' && !Array.isArray(obj.data.meta) ? obj.data.meta : {};
  data.meta = sanitizeMeta(meta);
  data = migrateData(data, obj.schemaVersion);
  const errors = [];
  for (const s of STORES) {
    const ids = new Set();
    data[s].forEach((r, i) => {
      const e = validateRecord(s, r);
      if (e.length) errors.push(`${s}[${i}]: ${e.join(', ')}`);
      if (ids.has(r?.id)) errors.push(`${s}: ID が重複しています (${r.id})`);
      ids.add(r?.id);
    });
    if (errors.length > 30) break;
  }
  if (!errors.length) errors.push(...validateReferences(data));
  if (errors.length) throw new Error(`バックアップの内容に問題があります:\n${errors.slice(0, 10).join('\n')}${errors.length > 10 ? `\n…ほか ${errors.length - 10} 件` : ''}`);
  const summary = Object.fromEntries(STORES.map((s) => [s, data[s].length]));
  return { data, summary, exportedAt: obj.exportedAt, appVersion: obj.appVersion };
}

// meta は既知のキーのみ受け入れる（想定外のキーを持ち込まない）
const META_KEYS = ['settings', 'createdAt', 'lastBackupAt'];
function sanitizeMeta(meta) {
  const out = {};
  for (const k of META_KEYS) if (k in meta) out[k] = meta[k];
  if (out.settings && (typeof out.settings !== 'object' || Array.isArray(out.settings))) delete out.settings;
  return out;
}
