// pdf.js の Worker の入口。SecurityGuard を先に読み込んでから、同梱の pdf.js Worker を読み込む
// （ES モジュールは import の順に実行されるため、pdf.js より先に Guard が有効になる）。
// 同梱ファイル（vendor/pdfjs）は変更しない。
import './guard.js';
import '../../vendor/pdfjs/pdf.worker.min.mjs';
