// PDF から文字と位置を取り出す。pdf.js（vendor/pdfjs、Apache-2.0）を同梱して端末内で処理し、
// PDF も読み取った内容も外部へは送らない。pdf.js はこの機能を使うときだけ読み込む。

const base = (p) => new URL(`../../vendor/pdfjs/${p}`, import.meta.url).href;
let lib = null;

async function loadPdfjs() {
  if (!lib) {
    lib = await import('../../vendor/pdfjs/pdf.min.mjs');
    // Worker も SecurityGuard を先に読み込む入口（js/security/pdf-worker.mjs）から起動する
    lib.GlobalWorkerOptions.workerSrc = new URL('../security/pdf-worker.mjs', import.meta.url).href;
  }
  return lib;
}

export class PdfCancelled extends Error {}

/**
 * @param {File|Blob} file
 * @param {{ askPassword?: (retry:boolean) => Promise<string|null>, maxPages?: number }} opts
 * @returns {Promise<{ items: {str,x,y,w,h}[], pages: number }>} 複数ページは縦につなげた座標で返す
 */
export async function extractPdfItems(file, { askPassword, maxPages = 3 } = {}) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({
    data,
    cMapUrl: base('cmaps/'),
    cMapPacked: true,
    useWorkerFetch: false, // 文字コード表はメイン側で読み込む（Android 版でも同梱ファイルから確実に読むため）
    useWasm: false, // 画像の復号は不要（文字だけを読む）
    useSystemFonts: false,
    disableFontFace: true,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    stopAtErrors: false,
  });
  let cancelled = false;
  task.onPassword = (update, reason) => {
    const retry = reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD;
    Promise.resolve(askPassword ? askPassword(retry) : null).then((pw) => {
      if (pw == null) { cancelled = true; task.destroy(); } else update(pw);
    });
  };
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    if (cancelled) throw new PdfCancelled('キャンセルしました');
    if (e?.name === 'InvalidPDFException') throw new Error('PDF ファイルとして読み込めませんでした');
    throw e;
  }
  try {
    const items = [];
    const pages = Math.min(doc.numPages, maxPages);
    let offset = 0;
    for (let i = 1; i <= pages; i += 1) {
      const page = await doc.getPage(i);
      const [, , , top] = page.view;
      const content = await page.getTextContent();
      for (const it of content.items) {
        if (!('str' in it) || !it.str.trim()) continue;
        const [a, b, c, d, x, y] = it.transform;
        const h = it.height || Math.hypot(c, d) || Math.hypot(a, b);
        items.push({ str: it.str, x, y: y - offset, w: it.width, h });
      }
      offset += top + 200; // 次のページは下に続ける（読み順を保つ）
      page.cleanup();
    }
    return { items, pages: doc.numPages };
  } finally {
    await task.destroy();
  }
}

/**
 * PDF のページを canvas に描く（保険の書類など、保存した PDF の表示用。端末内だけで処理）。
 * 画像は canvas に描くため、CSP の img-src を広げずに表示できる。
 * @param {Uint8Array} bytes
 * @param {HTMLElement} container 描いたページ（canvas）を追加する要素
 */
export async function renderPdfPages(bytes, container, { maxPages = 30, width = 900, askPassword } = {}) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: bytes,
    cMapUrl: base('cmaps/'),
    cMapPacked: true,
    useWorkerFetch: false,
    useWasm: false, // WebAssembly は CSP で許可していない
    useSystemFonts: false,
    disableFontFace: true, // 文字は図形として描く（Web フォントを読み込まない）
    enableXfa: false,
    isEvalSupported: false,
    isOffscreenCanvasSupported: false,
    stopAtErrors: false,
  });
  let cancelled = false;
  task.onPassword = (update, reason) => {
    const retry = reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD;
    Promise.resolve(askPassword ? askPassword(retry) : null).then((pw) => {
      if (pw == null) { cancelled = true; task.destroy(); } else update(pw);
    });
  };
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    if (cancelled) throw new PdfCancelled('キャンセルしました');
    if (e?.name === 'InvalidPDFException') throw new Error('PDF ファイルとして読み込めませんでした');
    throw e;
  }
  try {
    const pages = Math.min(doc.numPages, maxPages);
    const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
    for (let i = 1; i <= pages; i += 1) {
      const page = await doc.getPage(i);
      const vp1 = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: (width / vp1.width) * ratio });
      const canvas = document.createElement('canvas');
      canvas.className = 'doc-page';
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      canvas.setAttribute('aria-label', `${i} ページ目`);
      container.append(canvas);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      page.cleanup();
    }
    return { pages: doc.numPages, shown: pages };
  } finally {
    await task.destroy();
  }
}
