// Content Security Policy の唯一の定義。
//  - index.html の <meta http-equiv="Content-Security-Policy"> はこのファイルから書き込む: node tools/csp.mjs --write
//  - tools/check.mjs が index.html の内容とこの定義の一致を確認する（手で index.html を書き換えると CI が失敗する）
//  - 'none' 以外を許可するディレクティブは、必ず CSP_EXCEPTIONS に理由と残存リスクを書き、README 5.3 の表にも反映する
// Android 版（APK）は同じ index.html を同梱するため、同じ CSP が適用される。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CSP_DIRECTIVES = [
  ['default-src', "'none'"],
  ['script-src', "'self'"],
  ['style-src', "'self'"],
  ['img-src', "'self'"],
  ['font-src', "'none'"],
  ['connect-src', "'self'"],
  ['manifest-src', "'self'"],
  ['worker-src', "'self'"],
  ['base-uri', "'none'"],
  ['form-action', "'none'"],
  ['object-src', "'none'"],
];

/** 'none' 以外を許可しているディレクティブの理由（README 5.3 の CSP 例外表と同じ内容） */
export const CSP_EXCEPTIONS = [
  { directive: 'script-src', allow: "'self'", feature: 'アプリ本体（js/）、pdf.js（vendor/pdfjs）', need: 'アプリの実行に必須', risk: '同一オリジンのファイルのみ。インライン・eval は不可。同一オリジンのファイルが改ざんされた場合は防げない（GitHub アカウントの保護が前提）' },
  { directive: 'style-src', allow: "'self'", feature: '画面のスタイル（css/app.css）', need: '表示に必須', risk: '同一オリジンのファイルのみ。インラインスタイル不可' },
  { directive: 'img-src', allow: "'self'", feature: 'アイコン（icons/）', need: 'ファビコン・ホーム画面アイコン', risk: '同一オリジンのファイルのみ' },
  { directive: 'connect-src', allow: "'self'", feature: '給与明細 PDF の読み取り（pdf.js が同梱の文字コード表 vendor/pdfjs/cmaps を読む）', need: '日本語の PDF の文字を読むために必要', risk: '同一オリジンへの GET のみ（SecurityGuard でも同一オリジン以外を拒否）。公開サーバー（GitHub Pages）へのアクセスログに cmaps のファイル名が残る。PDF・家計データは送らない' },
  { directive: 'manifest-src', allow: "'self'", feature: 'PWA のマニフェスト', need: 'ホーム画面への追加', risk: '同一オリジンのファイルのみ' },
  { directive: 'worker-src', allow: "'self'", feature: 'Service Worker（オフライン起動）、pdf.js の Worker', need: 'オフライン起動・PDF 読み取り', risk: '同一オリジンのファイルのみ。Worker 内にも SecurityGuard を入れている' },
];

export const cspString = () => CSP_DIRECTIVES.map(([k, v]) => `${k} ${v}`).join('; ');

const META_RE = /(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(">)/;

/** index.html に書かれている CSP（なければ null） */
export const readHtmlCsp = (html) => html.match(META_RE)?.[2] ?? null;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = path.join(ROOT, 'index.html');
  const html = fs.readFileSync(file, 'utf8');
  if (process.argv.includes('--write')) {
    if (!META_RE.test(html)) { console.error('index.html に CSP の meta がありません'); process.exit(1); }
    fs.writeFileSync(file, html.replace(META_RE, `$1${cspString()}$3`));
    console.log(`index.html の CSP を更新しました: ${cspString()}`);
  } else {
    const cur = readHtmlCsp(html);
    console.log(cur === cspString() ? 'CSP: index.html と定義が一致しています' : `CSP: 不一致\n  index.html: ${cur}\n  定義:       ${cspString()}`);
    process.exit(cur === cspString() ? 0 : 1);
  }
}
