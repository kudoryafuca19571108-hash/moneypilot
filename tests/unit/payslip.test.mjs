// 給与明細: 解析・集計・保存形式（架空データのみ）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tokenize, pairLabels, parsePayslipItems, buildFromPairs, classifyLabel, detectHeader, deductionGroup,
  yearlyPayslipReport, draftFromPrevious, computeNet, netGap, normalizeLabel,
  pickTemplate, parseTemplateFile, templateFile, updateTemplate, templateFromRows, datesFromPairs, hintFromFileName,
} from '../../js/core/payslip.js';
import { validateRecord, migrateData, DATA_SCHEMA_VERSION, STORES } from '../../js/core/schema.js';
import { buildBackup, validateBackup } from '../../js/core/backup.js';
import { Store } from '../../js/core/store.js';
import { MemoryBackend } from '../../js/core/db.js';
import { payslipItems, formTemplate, SAMPLE, SAMPLE_GROSS, SAMPLE_DEDUCTION, SAMPLE_NET } from '../fixtures/make-payslip-pdf.mjs';

for (const layout of ['grid', 'list']) {
  test(`PDF の文字片から明細を読み取る（${layout === 'grid' ? '見出しが左端・金額が項目名の下' : '左右の表・金額が項目名の右'}）`, () => {
    const r = parsePayslipItems(payslipItems({ layout }));
    assert.equal(r.kind, 'salary');
    assert.equal(r.month, '2026-11');
    assert.equal(r.payDate, '2026-11-25');
    const b = buildFromPairs(r.pairs);
    assert.equal(b.gross, SAMPLE_GROSS);
    assert.equal(b.net, SAMPLE_NET);
    assert.deepEqual(b.deductions, SAMPLE.deductions.map(([name, amount]) => ({ name, amount })));
    assert.ok(b.checks.length >= 3 && b.checks.every((c) => c.ok), JSON.stringify(b.checks));
    assert.match(b.payMemo, /^基本給 320,000\n役職手当 20,000\n時間外手当 45,678\n通勤手当 12,340$/);
    // 勤怠（日数・時間）と社員番号は保存対象にしない
    for (const l of ['出勤日数', '残業時間', '社員番号']) assert.equal(r.pairs.find((p) => p.label === l)?.cls ?? 'ignore', 'ignore', l);
  });
}

test('賞与明細・令和表記・支給日の検出', () => {
  const r = parsePayslipItems(payslipItems({ layout: 'list', kind: 'bonus', month: '2026-12', payDate: '2026-12-10' }));
  assert.equal(r.kind, 'bonus');
  assert.equal(r.month, '2026-12');
  assert.equal(r.payDate, '2026-12-10');
  assert.deepEqual(detectHeader('給与明細 令和8年4月分\n支給日 令和8年4月24日'), { kind: 'salary', month: '2026-04', payDate: '2026-04-24' });
  assert.deepEqual(detectHeader('支給日：2026/05/25 2026年5月分'), { kind: 'salary', month: '2026-05', payDate: '2026-05-25' });
});

test('利用者が付けた分類を最優先し、次回は自動で分類する', () => {
  const items = payslipItems({ layout: 'list' });
  // 「持株会」を対象外に、「通勤手当」を控除に（極端な例）した学習結果
  const learned = { 持株会: 'ignore', 通勤手当: 'deduction' };
  const r = parsePayslipItems(items, { learned });
  assert.equal(r.pairs.find((p) => p.label === '持株会').cls, 'ignore');
  assert.equal(r.pairs.find((p) => p.label === '持株会').by, 'learned');
  const b = buildFromPairs(r.pairs);
  assert.ok(b.deductions.some((d) => d.name === '通勤手当'));
  assert.ok(b.checks.some((c) => !c.ok), '分類を変えると検算で不一致を知らせる');
});

test('項目名の分類規則・控除の区分', () => {
  assert.equal(classifyLabel('総支給額').cls, 'gross');
  assert.equal(classifyLabel('控除合計').cls, 'deductionTotal');
  assert.equal(classifyLabel('差引支給額').cls, 'net');
  assert.equal(classifyLabel('振込額').cls, 'net');
  assert.equal(classifyLabel('社会保険計').cls, 'ignore'); // 小計は二重計上になるため対象外
  assert.equal(classifyLabel('課税対象額').cls, 'ignore');
  assert.equal(classifyLabel('厚生年金保険').cls, 'deduction');
  assert.equal(classifyLabel('子ども・子育て支援金').cls, 'deduction');
  assert.equal(classifyLabel('財形貯蓄').cls, 'ignore'); // 見出しがなければ不明 → 対象外（確認画面で選ぶ）
  assert.equal(classifyLabel('財形貯蓄', { section: 'deduction' }).cls, 'deduction');
  assert.equal(deductionGroup('健康保険料'), 'social');
  assert.equal(deductionGroup('市民税'), 'tax');
  assert.equal(deductionGroup('持株会'), 'other');
  assert.equal(normalizeLabel(' 厚生 年金： '), '厚生年金');
});

test('文字片の分割（項目名と金額が 1 片・全角・△ のマイナス）', () => {
  const t = tokenize([{ str: '健康保険 12,345', x: 0, y: 0, w: 140, h: 10 }, { str: '年調過不足税額△３，２１０', x: 0, y: -20, w: 120, h: 10 }]);
  assert.deepEqual(t.map((x) => [x.text, x.kind, x.amount]), [['健康保険', 'text', null], ['12,345', 'num', 12345], ['年調過不足税額', 'text', null], ['△3,210', 'num', -3210]]);
  const pairs = pairLabels(t);
  assert.deepEqual(pairs.map((p) => [p.label, p.amount]), [['健康保険', 12345], ['年調過不足税額', -3210]]);
});

test('年間集計（支給日の年・項目別・区分別）と前月コピー', () => {
  const mk = (id, payDate, kind, deductions, gross) => ({ id, kind, month: payDate.slice(0, 7), payDate, gross, deductions, net: computeNet(gross, deductions) });
  const list = [
    mk('p1', '2026-01-23', 'salary', [{ name: '健康保険', amount: 100 }, { name: '所得税', amount: 50 }, { name: '持株会', amount: 30 }], 1000),
    mk('p2', '2026-02-25', 'salary', [{ name: '健康保険', amount: 100 }, { name: '所得税', amount: 60 }], 1100),
    mk('p3', '2026-06-30', 'bonus', [{ name: '健康保険', amount: 300 }, { name: '所得税', amount: 200 }], 5000),
    mk('p4', '2025-12-25', 'salary', [{ name: '所得税', amount: 999 }], 9999),
  ];
  const r = yearlyPayslipReport(list, 2026);
  assert.equal(r.rows.length, 3);
  assert.equal(r.gross, 7100);
  assert.equal(r.deductionTotal, 840);
  assert.deepEqual(r.groups, { social: 500, tax: 310, other: 30 });
  assert.equal(r.net, 7100 - 840);
  assert.deepEqual(r.items.map((i) => [i.name, i.total, i.count]), [['健康保険', 500, 3], ['所得税', 310, 3], ['持株会', 30, 1]]);

  const d = draftFromPrevious({ ...list[1], payDate: '2026-01-31', month: '2026-01', accountId: 'acc_bank' }, '2026-02-10');
  assert.equal(d.month, '2026-02');
  assert.equal(d.payDate, '2026-02-28'); // 31 日 → 月末に丸める
  assert.equal(d.net, 1100 - 160);
  assert.equal(d.accountId, 'acc_bank');
  assert.equal(draftFromPrevious({ ...list[1], month: '2026-12', payDate: '2026-12-25' }, '2026-12-30').month, '2027-01');
  assert.equal(netGap({ gross: 1000, deductions: [{ name: 'a', amount: 100 }], net: 950 }), 50);
});

test('保存形式: 検証・スキーマ 1 → 2 の移行・バックアップの往復', async () => {
  const ok = { id: 'pay_1', kind: 'salary', month: '2026-11', payDate: '2026-11-25', gross: SAMPLE_GROSS, deductions: SAMPLE.deductions.map(([name, amount]) => ({ name, amount })), net: SAMPLE_NET, payMemo: '', accountId: null, txId: null };
  assert.deepEqual(validateRecord('payslips', ok), []);
  assert.ok(validateRecord('payslips', { ...ok, month: '2026-13' }).length);
  assert.ok(validateRecord('payslips', { ...ok, deductions: [{ name: '', amount: 1 }] }).length);
  assert.ok(validateRecord('payslips', { ...ok, gross: 1.5 }).length);
  assert.equal(DATA_SCHEMA_VERSION, 2);
  assert.ok(STORES.includes('payslips'));

  // v0.2.0 以前（スキーマ 1）のバックアップは payslips なしで読み込める
  const s = new Store(new MemoryBackend());
  await s.init();
  const old = buildBackup(s.dump());
  old.schemaVersion = 1;
  delete old.data.payslips;
  const restored = validateBackup(JSON.parse(JSON.stringify(old)));
  assert.deepEqual(restored.data.payslips, []);
  assert.deepEqual(migrateData({ accounts: [] }, 1).payslips, []);

  // 明細を含むバックアップの往復
  await s.commit([{ store: 'payslips', put: { ...ok, accountId: s.list('accounts')[0].id } }], { label: 't' });
  const b = validateBackup(JSON.parse(JSON.stringify(buildBackup(s.dump()))));
  assert.equal(b.data.payslips.length, 1);
  assert.equal(b.data.payslips[0].net, SAMPLE_NET);
  // 存在しない入金口座は参照整合性で拒否
  const bad = buildBackup(s.dump());
  bad.data.payslips[0].accountId = 'acc_none';
  assert.throws(() => validateBackup(JSON.parse(JSON.stringify(bad))), /入金口座が存在しません/);
  assert.equal(SAMPLE_GROSS - SAMPLE_DEDUCTION, SAMPLE_NET);
});

test('全件置き換え（復元・移行）が失敗しても元のデータが残る', async () => {
  const backend = new MemoryBackend();
  const s = await new Store(backend).init();
  const acc = s.list('accounts')[0].id;
  await s.commit([{ store: 'transactions', put: { id: 'tx_keep', date: '2026-12-01', type: 'expense', amount: 100, accountId: acc } }], { label: 't' });
  const data = s.dump();
  data.transactions = [];
  backend.failNext = true;
  await assert.rejects(() => s.replaceAll(data));
  const reloaded = await new Store(backend).init();
  assert.ok(reloaded.get('transactions', 'tx_keep'), '保存先のデータは消えていない');
});

test('書式テンプレート: 項目名が画像の PDF を欄の位置で読み取る', () => {
  const items = payslipItems({ layout: 'form', month: '2026-10' });
  // テンプレートなしでは項目名がないため読み取れない（検算が通らない）
  assert.ok(!buildFromPairs(parsePayslipItems(items).pairs).checks.every((c) => c.ok));
  const tpl = formTemplate();
  const other = { ...formTemplate({ id: 'tpl_other', name: '別の書式' }), cells: [{ x0: 0, y0: 0, x1: 10, y1: 10, cls: 'gross', label: 'x' }] };
  const r = parsePayslipItems(items, { templates: [other, tpl] });
  assert.deepEqual(r.template, { id: tpl.id, name: tpl.name });
  assert.equal(r.kind, 'salary');
  assert.equal(r.month, '2026-10'); // 年・月の欄から
  assert.equal(r.payDate, null); // 支給日の欄がない書式
  const b = buildFromPairs(r.pairs);
  assert.ok(b.checks.length === 3 && b.checks.every((c) => c.ok), JSON.stringify(b.checks));
  assert.deepEqual(b.deductions, SAMPLE.deductions.map(([name, amount]) => ({ name, amount })));
  assert.equal(b.net, SAMPLE_NET);
  // 欄の外の数値（勤怠・口座番号）は対象外
  assert.deepEqual(r.pairs.filter((p) => p.by === 'outside').map((p) => p.cls), ['ignore', 'ignore']);
  // 総支給額・差引支給額の欄に値がない書式は選ばない
  assert.equal(pickTemplate(tokenize(payslipItems({ layout: 'list' })), [tpl]), null);
});

test('書式テンプレート: 直した分類の反映・新規作成・ファイルの検証', () => {
  const tpl = formTemplate();
  const r = parsePayslipItems(payslipItems({ layout: 'form' }), { templates: [tpl] });
  // 「持株会」を対象外に、欄の外の値（勤怠）を支給に（例）
  const rows = r.pairs.map((p) => ({ ...p }));
  const mochikabu = rows.find((p) => p.label === '持株会');
  Object.assign(mochikabu, { cls: 'ignore', by: 'user' });
  const outside = rows.find((p) => p.by === 'outside' && p.amount === 20);
  Object.assign(outside, { cls: 'payment', label: '休日出勤', by: 'user' });
  const t2 = updateTemplate(tpl, rows);
  assert.equal(t2.cells.length, tpl.cells.length + 1);
  const r2 = parsePayslipItems(payslipItems({ layout: 'form' }), { templates: [t2] });
  assert.equal(r2.pairs.find((p) => p.label === '持株会').cls, 'ignore');
  assert.equal(r2.pairs.find((p) => p.label === '休日出勤').cls, 'payment');

  // 項目名のない PDF で、確認画面で付けた分類から書式を新しく作る
  const plain = parsePayslipItems(payslipItems({ layout: 'form' })).pairs.map((p) => ({ ...p }));
  const g = tpl.cells.find((c) => c.cls === 'gross');
  assert.ok(plain.length >= 15 && plain.every((p) => p.cls === 'ignore' && p.by === 'unknown'), '項目名のない値も一覧に出る');
  for (const p of plain) {
    const c = tpl.cells.find((x) => p.x + p.w / 2 > x.x0 && p.x + p.w / 2 < x.x1 && p.y > x.y0 && p.y < x.y1);
    if (c) Object.assign(p, { cls: c.cls, label: c.label, by: 'user' });
  }
  const created = templateFromRows(plain, { id: 'tpl_new', name: '新しい書式', kind: 'salary' });
  assert.ok(created.cells.some((c) => c.cls === 'gross') && g);
  const again = parsePayslipItems(payslipItems({ layout: 'form', month: '2026-09' }), { templates: [created] });
  assert.equal(again.template.id, 'tpl_new');
  assert.ok(buildFromPairs(again.pairs).checks.every((c) => c.ok));

  // ファイル形式の往復と不正なファイルの拒否
  assert.deepEqual(parseTemplateFile(JSON.parse(JSON.stringify(templateFile([tpl]))))[0].cells.length, tpl.cells.length);
  assert.throws(() => parseTemplateFile({ format: 'x', templates: [] }), /書式ファイルではありません/);
  assert.throws(() => parseTemplateFile(templateFile([{ ...tpl, cells: [{ x0: 1, y0: 1, x1: 0, y1: 2, cls: 'gross' }] }])), /不正/);
  assert.throws(() => parseTemplateFile(templateFile([{ ...tpl, cells: [{ x0: 0, y0: 0, x1: 1, y1: 1, cls: 'evil' }] }])), /不正/);
  assert.throws(() => parseTemplateFile(templateFile([{ ...tpl, id: '<script>' }])), /不正/);
});

test('年月・支給日の欄、ファイル名からの推定', () => {
  assert.deepEqual(datesFromPairs([{ cls: 'payYear', amount: 2026 }, { cls: 'payMonth', amount: 12 }, { cls: 'payDay', amount: 10 }, { cls: 'ymYear', amount: 2026 }]), { month: '2026-12', payDate: '2026-12-10' });
  assert.deepEqual(datesFromPairs([{ cls: 'ymYear', amount: 2026 }, { cls: 'ymMonth', amount: 13 }]), { month: null, payDate: null });
  assert.deepEqual(datesFromPairs([{ cls: 'payYear', amount: 2026 }, { cls: 'payMonth', amount: 2 }, { cls: 'payDay', amount: 30 }]), { month: null, payDate: null });
  assert.deepEqual(hintFromFileName('2026.11.pdf'), { kind: null, month: '2026-11' });
  assert.deepEqual(hintFromFileName('202612_syoyo_000.pdf'), { kind: 'bonus', month: '2026-12' });
  assert.deepEqual(hintFromFileName('明細.pdf'), { kind: null, month: null });
});
