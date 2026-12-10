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
