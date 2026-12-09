// 静的チェック（セキュリティ方針・整合性）。npm run check
//  - 危険な API（innerHTML / eval / new Function / document.write）を使っていない
//  - 外部 URL・外部通信 API（fetch / XHR / WebSocket / sendBeacon）を使っていない（sw.js の同一オリジン fetch を除く）
//  - index.html に CSP があり、インラインスクリプト・インラインスタイルがない
//  - Service Worker のキャッシュ対象とファイルが一致、バージョン表記が一致
//  - 未使用の import がない
//  - 同梱ライブラリ（vendor/pdfjs）が SHA256SUMS と一致し、余分なファイルがない
//  - Android 版: 権限（INTERNET 等）を宣言せず、OS の自動バックアップと平文通信を無効にしている
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const errors = [];
const appJs = walk(path.join(ROOT, 'js')).filter((f) => f.endsWith('.js'));
const shipped = [...appJs, path.join(ROOT, 'sw.js'), path.join(ROOT, 'index.html'), path.join(ROOT, 'css/app.css'), path.join(ROOT, 'manifest.webmanifest')];

for (const f of shipped) {
  const src = fs.readFileSync(f, 'utf8');
  const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [re, msg] of [
    [/\.innerHTML\s*=|\.outerHTML\s*=|insertAdjacentHTML|document\.write|\beval\s*\(|new\s+Function\s*\(/, '危険な DOM/コード実行 API'],
    [/XMLHttpRequest|WebSocket|sendBeacon|EventSource/, '外部通信 API'],
    [/https?:\/\/(?!www\.w3\.org\/2000\/svg)/, '外部 URL'],
    [/@import|url\(\s*['"]?https?:/, '外部 CSS リソース'],
  ]) if (re.test(code)) errors.push(`${rel(f)}: ${msg}`);
  if (!f.endsWith('sw.js') && /\bfetch\s*\(/.test(code)) errors.push(`${rel(f)}: fetch の使用（外部通信の追加は README 5 章の手順で）`);
}

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
if (!/http-equiv="Content-Security-Policy"/.test(html)) errors.push('index.html: CSP がありません');
if (/<script(?![^>]*\bsrc=)[^>]*>/.test(html)) errors.push('index.html: インラインスクリプトがあります');
if (/<style|\sstyle="/.test(html)) errors.push('index.html: インラインスタイルがあります');
const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)?.[1] ?? '';
for (const d of ["default-src 'none'", "script-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'"]) if (!csp.includes(d)) errors.push(`CSP に ${d} がありません`);
if (/unsafe-inline|unsafe-eval|\*/.test(csp)) errors.push('CSP に unsafe-inline / unsafe-eval / * が含まれています');

// Service Worker のキャッシュ対象
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const assets = [...sw.matchAll(/'\.\/([^']*)'/g)].map((m) => m[1]).filter(Boolean);
for (const a of assets) if (!fs.existsSync(path.join(ROOT, a))) errors.push(`sw.js: 存在しないファイル ${a}`);
for (const f of appJs) if (!assets.includes(rel(f))) errors.push(`sw.js: キャッシュ対象に ${rel(f)} がありません（オフラインで動きません）`);

// バージョン
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const ver = fs.readFileSync(path.join(ROOT, 'js/version.js'), 'utf8').match(/APP_VERSION = '([^']+)'/)?.[1];
const cache = sw.match(/CACHE = 'moneypilot-v([^']+)'/)?.[1];
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').match(/バージョン[:：]\s*v?([\d.]+)/)?.[1];
if (new Set([pkg, ver, cache, readme]).size !== 1) errors.push(`バージョン不一致: package.json=${pkg} version.js=${ver} sw.js=${cache} README=${readme}`);

// 同梱ライブラリ: 取り込んだ時点から改ざん・差し替えがないこと（更新は tools/update-pdfjs.mjs で）
{
  const dir = path.join(ROOT, 'vendor/pdfjs');
  const sums = new Map(fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n').map((l) => { const [h, f] = l.split(/\s+/); return [f, h]; }));
  const files = walk(dir).map((f) => path.relative(dir, f).split(path.sep).join('/')).filter((f) => f !== 'SHA256SUMS');
  for (const f of files) {
    const h = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex');
    if (!sums.has(f)) errors.push(`vendor/pdfjs/${f}: SHA256SUMS にないファイル`);
    else if (sums.get(f) !== h) errors.push(`vendor/pdfjs/${f}: ハッシュ不一致（改ざん・差し替えの可能性）`);
  }
  for (const f of sums.keys()) if (!files.includes(f)) errors.push(`vendor/pdfjs/${f}: ファイルがありません`);
  for (const f of ['vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs']) if (!assets.includes(f)) errors.push(`sw.js: キャッシュ対象に ${f} がありません`);
}

// Android 版（APK）: 端末の外へ通信できないこと
const manifest = fs.readFileSync(path.join(ROOT, 'android/AndroidManifest.xml'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
if (/<uses-permission/.test(manifest)) errors.push('AndroidManifest.xml: 権限を宣言しています（INTERNET 等。README 5 章の手順で）');
for (const [re, msg] of [[/android:allowBackup="false"/, 'allowBackup="false"'], [/android:usesCleartextTraffic="false"/, 'usesCleartextTraffic="false"'],
  [/WebView\.MetricsOptOut" android:value="true"/, 'WebView.MetricsOptOut'], [/WebView\.EnableSafeBrowsing" android:value="false"/, 'EnableSafeBrowsing=false']]) {
  if (!re.test(manifest)) errors.push(`AndroidManifest.xml: ${msg} がありません`);
}
const activity = fs.readFileSync(path.join(ROOT, 'android/src/app/moneypilot/MainActivity.java'), 'utf8');
if ([...activity.matchAll(/https?:\/\/[\w.-]+/g)].some((m) => m[0] !== 'https://' && !m[0].endsWith('appassets.androidplatform.net'))) errors.push('MainActivity.java: 外部 URL');
if (!/HOST = "appassets\.androidplatform\.net"/.test(activity)) errors.push('MainActivity.java: 配信ホストの定義がありません');

// 未使用 import
for (const f of [...appJs, ...walk(path.join(ROOT, 'tools')).filter((x) => x.endsWith('.mjs'))]) {
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(/^import\s+(?:(\w+)\s*,?\s*)?(?:\{([^}]+)\})?\s+from/gm)) {
    const names = [m[1], ...(m[2]?.split(',').map((x) => x.trim().split(/\s+as\s+/).pop()) ?? [])].filter(Boolean);
    const body = src.replace(m[0], '');
    for (const n of names) if (!new RegExp(`(?<![\\w$])${n.replace(/\$/g, '\\$')}(?![\\w$])`).test(body.replace(/^import.*$/gm, '').replace(/\bvoid\s+\w+;/g, ''))) errors.push(`${rel(f)}: 未使用の import ${n}`);
  }
}

if (errors.length) {
  console.error(`check: ${errors.length} 件の問題\n${errors.map((e) => `  - ${e}`).join('\n')}`);
  process.exit(1);
}
console.log(`check: OK（${shipped.length} ファイル、SW キャッシュ ${assets.length} 件、v${pkg}）`);
