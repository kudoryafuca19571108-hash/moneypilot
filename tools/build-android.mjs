// Android 版（APK）のビルド。Gradle を使わず、Android SDK の build-tools を直接呼ぶ。
//
//   node tools/build-android.mjs                 # 本番鍵で署名（MP_KEYSTORE・MP_KEYSTORE_PASS が必要）
//   node tools/build-android.mjs --debug-key     # 使い捨ての鍵で署名（動作確認・CI 用。本番版の上書き更新には使えない）
//
// オプション: --sdk <Android SDK>（省略時 ANDROID_HOME / ANDROID_SDK_ROOT）、--out <APK の出力先>
// 環境変数: MP_KEYSTORE（鍵ファイル）、MP_KEYSTORE_PASS（パスワード）、MP_KEY_ALIAS（省略時 moneypilot）
//
// 鍵ファイルはリポジトリに入れない（.gitignore 済み）。鍵をなくすと同じアプリとして上書き更新できなくなる。
// 必要なもの: JDK 17 以上（javac）、build-tools（aapt2・d8・zipalign・apksigner）、platforms/android-35 以上、zip コマンド。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const debugKey = args.includes('--debug-key');

const MIN_SDK = 24; // Android 7.0
const TARGET_SDK = 35; // Android 15

const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const [maj, min, pat] = version.split('.').map(Number);
const versionCode = maj * 10000 + min * 100 + pat;

const sdk = opt('--sdk') ?? process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
if (!sdk || !fs.existsSync(sdk)) fail('Android SDK が見つかりません（--sdk か ANDROID_HOME を指定）');
const newest = (dir, filter) => fs.existsSync(dir)
  ? fs.readdirSync(dir).filter(filter).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0] : undefined;
const btName = newest(path.join(sdk, 'build-tools'), (d) => fs.existsSync(path.join(sdk, 'build-tools', d, 'apksigner')));
const pfName = newest(path.join(sdk, 'platforms'), (d) => /^android-\d+$/.test(d) && Number(d.slice(8)) >= TARGET_SDK);
if (!btName) fail('build-tools が見つかりません');
if (!pfName) fail(`platforms/android-${TARGET_SDK} 以上が見つかりません`);
const bt = (tool) => path.join(sdk, 'build-tools', btName, tool);
const androidJar = path.join(sdk, 'platforms', pfName, 'android.jar');

const BUILD = path.join(ROOT, 'build', 'android');
const out = path.resolve(opt('--out') ?? path.join(ROOT, 'dist', `MoneyPilot-${version}${debugKey ? '-debug' : ''}.apk`));
fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });
fs.mkdirSync(path.dirname(out), { recursive: true });

const run = (cmd, argv, extra = {}) => execFileSync(cmd, argv, { stdio: ['ignore', 'pipe', 'inherit'], ...extra }).toString();
const step = (msg) => console.log(`- ${msg}`);
console.log(`MoneyPilot ${version}（versionCode ${versionCode}）/ build-tools ${btName} / ${pfName}`);

// 1. 画面一式（GitHub Pages と同じアプリ本体。Service Worker は使わないので含めない）
step('assets/www に画面を配置');
const www = path.join(BUILD, 'assets', 'www');
for (const f of ['index.html', 'manifest.webmanifest', 'css', 'js', 'icons', 'vendor']) fs.cpSync(path.join(ROOT, f), path.join(www, f), { recursive: true });

// 2. リソースのコンパイルとリンク
step('aapt2 compile / link');
run(bt('aapt2'), ['compile', '--dir', path.join(ROOT, 'android', 'res'), '-o', path.join(BUILD, 'res.zip')]);
const unsigned = path.join(BUILD, 'unsigned.apk');
run(bt('aapt2'), ['link', '-I', androidJar, '--manifest', path.join(ROOT, 'android', 'AndroidManifest.xml'),
  '-A', path.join(BUILD, 'assets'), '--min-sdk-version', String(MIN_SDK), '--target-sdk-version', String(TARGET_SDK),
  '--version-code', String(versionCode), '--version-name', version, '-o', unsigned, path.join(BUILD, 'res.zip')]);

// 3. Java → class → dex
step('javac / d8');
const classes = path.join(BUILD, 'classes');
const sources = walk(path.join(ROOT, 'android', 'src')).filter((f) => f.endsWith('.java'));
run('javac', ['-source', '8', '-target', '8', '-Xlint:-options', '-encoding', 'UTF-8', '-bootclasspath', [androidJar, bt('core-lambda-stubs.jar')].join(path.delimiter), '-d', classes, ...sources]);
const dex = path.join(BUILD, 'dex');
fs.mkdirSync(dex);
run(bt('d8'), ['--release', '--min-api', String(MIN_SDK), '--lib', androidJar, '--output', dex, ...walk(classes).filter((f) => f.endsWith('.class'))]);
run('zip', ['-q', '-j', unsigned, path.join(dex, 'classes.dex')]);

// 4. 整列と署名
step('zipalign / apksigner');
const aligned = path.join(BUILD, 'aligned.apk');
run(bt('zipalign'), ['-p', '-f', '4', unsigned, aligned]);
let ks = process.env.MP_KEYSTORE;
let pass = process.env.MP_KEYSTORE_PASS;
const alias = process.env.MP_KEY_ALIAS ?? 'moneypilot';
if (debugKey) {
  ks = path.join(BUILD, 'debug.p12');
  pass = 'debug-only';
  run('keytool', ['-genkeypair', '-keystore', ks, '-storetype', 'PKCS12', '-storepass', pass, '-alias', alias,
    '-keyalg', 'RSA', '-keysize', '2048', '-validity', '365', '-dname', 'CN=MoneyPilot Debug']);
} else if (!ks || !pass || !fs.existsSync(ks)) {
  fail('署名鍵がありません。MP_KEYSTORE と MP_KEYSTORE_PASS を設定するか、--debug-key を付けてください（README「Android 版」）');
}
run(bt('apksigner'), ['sign', '--ks', ks, '--ks-key-alias', alias, '--ks-pass', 'env:MP_SIGN_PASS', '--out', out, aligned],
  { env: { ...process.env, MP_SIGN_PASS: pass } });
fs.rmSync(`${out}.idsig`, { force: true });
const certs = run(bt('apksigner'), ['verify', '--print-certs', out]);
const digest = certs.match(/certificate SHA-256 digest: (\w+)/)?.[1];
const sha = run('sha256sum', [out]).split(' ')[0];
fs.writeFileSync(`${out}.sha256`, `${sha}  ${path.basename(out)}\n`);
console.log(`\n${path.relative(ROOT, out)}（${(fs.statSync(out).size / 1024).toFixed(0)} KB）\n  SHA-256: ${sha}\n  署名証明書 SHA-256: ${digest}${debugKey ? '（使い捨ての鍵）' : ''}`);

function walk(d) {
  return fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
}
function fail(msg) {
  console.error(`build-android: ${msg}`);
  process.exit(1);
}
