// テスト用の架空の給与明細 PDF を生成する（実在の人物・会社・金額ではない）。
// 日本語は埋め込みなしの CID フォント（Adobe-Japan1 / UniJIS-UCS2-H）で書くため、
// 読み取りには pdf.js の文字コード表（vendor/pdfjs/cmaps）が必要になる＝その経路も検査できる。
//
//   makePayslipPdf({ layout: 'grid' | 'list', month: '2026-11', payDate: '2026-11-25' }) → Buffer

export const SAMPLE = {
  payments: [['基本給', 320000], ['役職手当', 20000], ['時間外手当', 45678], ['通勤手当', 12340]],
  deductions: [['健康保険', 19800], ['介護保険', 3100], ['厚生年金', 36600], ['雇用保険', 2388], ['所得税', 9870], ['住民税', 21500], ['持株会', 10000], ['組合費', 3000]],
  attendance: [['出勤日数', 20], ['残業時間', 18]],
};
const total = (rows) => rows.reduce((s, [, v]) => s + v, 0);
export const SAMPLE_GROSS = total(SAMPLE.payments); // 398,018
export const SAMPLE_DEDUCTION = total(SAMPLE.deductions); // 106,258
export const SAMPLE_NET = SAMPLE_GROSS - SAMPLE_DEDUCTION; // 291,760

const yen = (v) => v.toLocaleString('en-US');
const hex = (s) => [...s].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');

/** 明細の文字の配置 [x, y, size, text]（PDF 座標）。PDF 生成とユニットテストで共通に使う */
export function payslipTexts({ layout = 'grid', month = '2026-11', payDate = '2026-11-25', kind = 'salary', sample = SAMPLE } = {}) {
  const [y, m] = month.split('-').map(Number);
  const [py, pm, pd] = payDate.split('-').map(Number);
  const texts = []; // [x, y, size, text]
  const put = (x, yy, s, size = 9) => texts.push([x, yy, size, String(s)]);
  // 右寄せ（全角・半角とも 1 文字 = 1em 幅のフォント指標になる）
  const putR = (right, yy, s, size = 9) => put(right - String(s).length * size, yy, s, size);
  const title = kind === 'bonus' ? '賞与明細書' : '給与明細書';
  put(40, 800, `${title} ${y}年${m}月分`, 14);
  put(40, 780, `支給日 ${py}年${pm}月${pd}日`);
  put(300, 780, '社員番号 000123');
  put(420, 780, '氏名 テスト 太郎');
  const gross = total(sample.payments);
  const ded = total(sample.deductions);

  if (layout === 'form') {
    // 項目名が背景の画像として印刷され、値だけが文字になっている書式の再現（項目名の文字を入れない）
    const f = formGeometry(sample);
    texts.length = 0; // 見出し（年月分・支給日・氏名）も画像側にある想定で、文字にしない
    put(f.year.x, f.year.y, String(y));
    put(f.month.x, f.month.y, String(m));
    for (const v of f.values) putR(v.right, v.y, yen(v.amount));
    put(470, 600, '20'); // 勤怠（欄の外の数値）
    put(400, 820, '1234567'); // 口座番号など（欄の外）
    return { texts, rects: f.cells };
  }
  if (layout === 'grid') {
    // 見出しが左端（行の帯の中央）にあり、項目名の真下に金額がある形
    const band = (header, top, rows, last) => {
      put(40, top - 16, header);
      const cols = [...rows, ...(last ? [last] : [])];
      cols.forEach(([label, v], i) => {
        const r = i % 6;
        const rowTop = top - Math.floor(i / 6) * 36;
        const x = 90 + r * 80;
        put(x, rowTop, label);
        putR(x + 72, rowTop - 14, typeof v === 'number' ? yen(v) : v);
      });
      return top - Math.ceil(cols.length / 6) * 36 - 14;
    };
    let top = 740;
    top = band('勤怠', top, sample.attendance);
    top = band('支給', top, sample.payments, ['総支給額', gross]);
    top = band('控除', top, sample.deductions, ['控除合計', ded]);
    put(380, top - 10, '差引支給額');
    putR(552, top - 10, yen(gross - ded));
  } else {
    // 支給表と控除表が左右に並び、項目名の右に金額がある形（見出しは表の上）
    put(110, 740, '支給');
    put(380, 740, '控除');
    sample.payments.forEach(([l, v], i) => { put(40, 720 - i * 16, l); putR(270, 720 - i * 16, yen(v)); });
    sample.deductions.forEach(([l, v], i) => { put(310, 720 - i * 16, l); putR(552, 720 - i * 16, yen(v)); });
    const by = 720 - Math.max(sample.payments.length, sample.deductions.length) * 16 - 10;
    put(40, by, '総支給額'); putR(270, by, yen(gross));
    put(310, by, '控除合計'); putR(552, by, yen(ded));
    put(310, by - 24, '差引支給額'); putR(552, by - 24, yen(gross - ded));
  }

  return texts;
}

/** 架空の書式の配置（欄の矩形と値の位置）。テンプレートと PDF で共通に使う */
function formGeometry(sample = SAMPLE) {
  const cells = [];
  const values = [];
  const cell = (x0, base, cls, label, amount) => {
    cells.push({ x0, y0: base - 3, x1: x0 + 80, y1: base + 11, cls, label });
    if (amount != null) values.push({ right: x0 + 76, y: base, amount });
  };
  const gross = total(sample.payments);
  const ded = total(sample.deductions);
  cell(120, 760, 'gross', '支給合計', gross);
  cell(280, 760, 'deductionTotal', '控除合計', ded);
  cell(440, 760, 'net', '差引支給額', gross - ded);
  sample.payments.forEach(([l, v], i) => cell(120, 720 - i * 15, 'payment', l, v));
  cell(120, 720 - sample.payments.length * 15, 'payment', '特別手当', null); // 今月は値のない欄
  sample.deductions.forEach(([l, v], i) => cell(360, 720 - i * 15, 'deduction', l, v));
  cells.push({ x0: 50, y0: 795, x1: 95, y1: 812, cls: 'ymYear', label: '年' }, { x0: 95, y0: 795, x1: 120, y1: 812, cls: 'ymMonth', label: '月' });
  return { cells, values, year: { x: 60, y: 800 }, month: { x: 100, y: 800 } };
}

/** 架空の書式テンプレート（layout: 'form' の PDF 用） */
export function formTemplate({ id = 'tpl_test_form', name = 'テスト株式会社 給与明細', kind = 'salary' } = {}) {
  return { id, name, kind, cells: formGeometry().cells };
}

/** pdf.js の getTextContent と同じ形の文字片（ユニットテスト用。全角・半角とも 1 文字 = 1em） */
const textsOf = (r) => (Array.isArray(r) ? r : r.texts);
export const payslipItems = (opts) => textsOf(payslipTexts(opts)).map(([x, y, size, str]) => ({ str, x, y, w: str.length * size, h: size }));

export function makePayslipPdf(opts = {}) {
  const r = payslipTexts(opts);
  const texts = textsOf(r);
  // 書式の罫線（項目名の代わりに枠だけを描く）
  const rects = (r.rects ?? []).map((c) => `${c.x0 - 80} ${c.y0} 80 ${c.y1 - c.y0} re ${c.x0} ${c.y0} ${c.x1 - c.x0} ${c.y1 - c.y0} re S`).join('\n');
  const content = (rects ? `${rects}\n` : '') + texts.map(([x, yy, size, s]) => `BT /F1 ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${yy} Tm <${hex(s)}> Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /UniJIS-UCS2-H /DescendantFonts [6 0 R] >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 7 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 6 /FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>',
  ];
  let pdf = '%PDF-1.7\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(pdf, 'latin1')); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
