// pdf.js（PDF の文字読み取り。給与明細 PDF の取り込みで使用）を vendor/pdfjs/ に取り込む。
//
//   node tools/update-pdfjs.mjs 6.5.438
//
// npm レジストリから pdfjs-dist の指定バージョンを取得し、ブラウザで使うファイルだけを配置して
// SHA256SUMS を作り直す。実行後は差分（VERSION.json・SHA256SUMS）を確認し、npm run check と npm test を通すこと。
// 実行時に CDN 等から読み込むことはない（アプリは同梱したファイルだけを使う）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'vendor', 'pdfjs');
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('使い方: node tools/update-pdfjs.mjs <バージョン>（例: 6.5.438）');
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfjs-'));
try {
  const integrity = execFileSync('npm', ['view', `pdfjs-dist@${version}`, 'dist.integrity'], { encoding: 'utf8' }).trim();
  execFileSync('npm', ['pack', `pdfjs-dist@${version}`, '--silent'], { cwd: tmp, stdio: ['ignore', 'pipe', 'inherit'] });
  const tgz = fs.readdirSync(tmp).find((f) => f.endsWith('.tgz'));
  // npm pack は取得時に integrity を検証する。念のため同じ値かを再計算して照合する
  const actual = `sha512-${crypto.createHash('sha512').update(fs.readFileSync(path.join(tmp, tgz))).digest('base64')}`;
  if (actual !== integrity) throw new Error(`integrity 不一致: ${actual} != ${integrity}`);
  execFileSync('tar', ['xzf', tgz], { cwd: tmp });
  const pkg = path.join(tmp, 'package');

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, 'cmaps'), { recursive: true });
  for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs']) fs.copyFileSync(path.join(pkg, 'build', f), path.join(OUT, f));
  for (const f of fs.readdirSync(path.join(pkg, 'cmaps'))) if (f.endsWith('.bcmap')) fs.copyFileSync(path.join(pkg, 'cmaps', f), path.join(OUT, 'cmaps', f));
  fs.copyFileSync(path.join(pkg, 'LICENSE'), path.join(OUT, 'LICENSE'));
  fs.writeFileSync(path.join(OUT, 'VERSION.json'), `${JSON.stringify({ name: 'pdfjs-dist', version, license: 'Apache-2.0', integrity, files: 'build/pdf.min.mjs, build/pdf.worker.min.mjs, cmaps/*.bcmap, LICENSE' }, null, 2)}\n`);
  writeSums();
  console.log(`vendor/pdfjs を pdfjs-dist ${version} に更新しました（${integrity}）`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

function writeSums() {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } };
  walk(OUT);
  const lines = files.map((p) => path.relative(OUT, p).split(path.sep).join('/')).filter((r) => r !== 'SHA256SUMS').sort()
    .map((r) => `${crypto.createHash('sha256').update(fs.readFileSync(path.join(OUT, r))).digest('hex')}  ${r}`);
  fs.writeFileSync(path.join(OUT, 'SHA256SUMS'), `${lines.join('\n')}\n`);
}
