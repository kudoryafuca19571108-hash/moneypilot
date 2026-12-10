// 保険: 契約内容のメモと、保険証券・約款などのスキャン（画像・PDF）の保存。年間保険料の合計と、保険料の定期取引への連携。
// ファイルは端末内（IndexedDB）にだけ保存し、外部には送らない。表示は canvas に描く（CSP の img-src を広げない）。
import { h, clear, pickFile, download, blobToBase64 } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, card, kpi, empty, field, select, moneyInput, toggle, toast, confirmDialog, openSheet, badge, promptDialog } from '../ui/components.js';
import { app, accountOptions, categoryOptions, catIndex, accountName, undoAction } from '../services.js';
import { INSURANCE_KINDS, PREMIUM_CYCLES, INSURANCE_STATUS, ATTACH_MAX_BYTES, ATTACH_TOTAL_MAX_BYTES, annualPremium, annualPremiumTotal, canLinkRecurring, insuranceRecurring } from '../core/insurance.js';
import { newId } from '../core/ids.js';
import { formatYen } from '../core/money.js';
import { formatDateJa, isValidDate } from '../core/dates.js';

const IMAGE_MAX_SIDE = 2400; // 写真は長辺 2400px の JPEG に縮小して保存（書類の文字が読める大きさ）

function render(params) {
  if (params.new || params.id) {
    const x = params.id ? app.store.get('insurances', params.id) : null;
    if (params.id && !x) return h('div', { class: 'page' }, pageHeader('保険', { back: '#/insurance' }), empty('この保険は見つかりません'));
    return editForm(x);
  }
  const store = app.store;
  const list = store.list('insurances').sort((a, b) => (a.status === b.status ? (a.createdAt ?? '') < (b.createdAt ?? '') ? -1 : 1 : a.status === 'active' ? -1 : 1));
  const root = h('div', { class: 'page' }, pageHeader('保険', { back: '#/more', actions: [h('a', { class: 'btn btn-small btn-primary', href: '#/insurance?new=1', id: 'btn-insurance-add' }, icon('plus', { size: 16 }), '追加')] }));
  const active = list.filter((x) => x.status !== 'ended');
  const total = annualPremiumTotal(list);
  root.append(h('div', { class: 'kpi-row kpi-3', id: 'insurance-kpi' },
    kpi('契約中', `${active.length} 件`),
    kpi('年間保険料', formatYen(total), { sub: '契約中の合計（一時払い・払込済みを除く）' }),
    kpi('月あたり', formatYen(Math.round(total / 12)))));
  if (!list.length) {
    root.append(empty('保険の契約内容と、保険証券・約款などのスキャン（写真・PDF）を、この端末の中に保存できます。', h('a', { class: 'btn btn-primary', href: '#/insurance?new=1' }, icon('plus', { size: 18 }), '保険を追加')));
    return root;
  }
  const files = store.list('attachments');
  root.append(card(null, h('ul', { class: 'manage-list', id: 'insurance-list' }, list.map((x) => {
    const n = files.filter((f) => f.ownerType === 'insurance' && f.ownerId === x.id).length;
    const rec = x.recurringId ? store.get('recurring', x.recurringId) : null;
    return h('li', { class: x.status === 'ended' && 'archived' },
      h('a', { class: 'manage-main', href: `#/insurance?id=${encodeURIComponent(x.id)}` },
        h('strong', null, x.name, ' ', badge(INSURANCE_KINDS[x.kind], 'info'), x.status === 'ended' && badge('解約・満期', 'muted'), rec?.active && badge('定期取引', 'muted'), n ? badge(`添付 ${n}`, 'muted') : null),
        h('small', null, [x.company, x.insured && `被保険者 ${x.insured}`, x.endDate && `満期・更新 ${formatDateJa(x.endDate, { year: true })}`].filter(Boolean).join(' ・ '))),
      h('span', { class: 'amount' }, x.cycle === 'once' ? PREMIUM_CYCLES.once : `${formatYen(x.premium)}／${PREMIUM_CYCLES[x.cycle].replace('払い', '')}`, h('small', { class: 'muted block' }, x.cycle === 'once' ? '' : `年 ${formatYen(annualPremium(x))}`)));
  }))));
  return root;
}

/** 種類に合った家計のカテゴリ（既定カテゴリがあれば） */
function defaultCategory(kind) {
  const id = { life: 'cat_e_insurance_0', income: 'cat_e_insurance_0', medical: 'cat_e_insurance_1', cancer: 'cat_e_insurance_1', auto: 'cat_e_car_2' }[kind] ?? 'cat_e_insurance_2';
  return app.store.get('categories', id) ? id : app.store.get('categories', 'cat_e_insurance') ? 'cat_e_insurance' : null;
}

function editForm(x) {
  const store = app.store;
  const isNew = !x;
  const d = x ? structuredClone(x) : { id: newId('ins'), name: '', company: '', kind: 'life', status: 'active', policyNo: '', contractor: '', insured: '', beneficiary: '', startDate: '', endDate: '', coverage: '', premium: 0, cycle: 'month', payDay: 27, payMonth: null, accountId: null, categoryId: null, recurringId: null, agent: '', memo: '' };
  const prevRec = d.recurringId ? store.get('recurring', d.recurringId) : null;
  const input = (v, attrs = {}) => h('input', { class: 'input', value: v ?? '', maxlength: 200, ...attrs });
  const name = input(d.name, { maxlength: 80, placeholder: '例: 医療保険（商品名）', id: 'ins-name' });
  const company = input(d.company, { placeholder: '保険会社' });
  const kind = select(Object.entries(INSURANCE_KINDS).map(([value, label]) => ({ value, label })), d.kind, { onchange: () => { if (!catTouched) cat.value = defaultCategory(kind.value) ?? ''; } });
  const status = select(Object.entries(INSURANCE_STATUS).map(([value, label]) => ({ value, label })), d.status);
  const policyNo = input(d.policyNo, { placeholder: '証券番号' });
  const contractor = input(d.contractor);
  const insured = input(d.insured);
  const beneficiary = input(d.beneficiary);
  const startDate = h('input', { class: 'input', type: 'date', value: d.startDate ?? '' });
  const endDate = h('input', { class: 'input', type: 'date', value: d.endDate ?? '' });
  const coverage = h('textarea', { class: 'input', rows: 5, maxlength: 4000, placeholder: '例: 入院日額・手術給付金・特約・保障期間など' });
  coverage.value = d.coverage ?? '';
  const premium = moneyInput(d.premium || null, { id: 'ins-premium', 'aria-label': '保険料' });
  const cycle = select(Object.entries(PREMIUM_CYCLES).map(([value, label]) => ({ value, label })), d.cycle, { onchange: () => syncCycle() });
  const payDay = h('input', { class: 'input', type: 'number', min: 1, max: 31, value: d.payDay ?? '', id: 'ins-payday' });
  const payMonth = select(Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: `${i + 1}月` })), String(d.payMonth ?? 1));
  const payMonthField = field('支払月', payMonth, { hint: '半年払いは、この月と 6 か月後' });
  const acc = select([{ value: '', label: '（未設定）' }, ...accountOptions({ filter: (a) => a.book !== 'allowance' })], d.accountId ?? '', { id: 'ins-account' });
  let catTouched = !isNew;
  const cat = select([{ value: '', label: '（未分類）' }, ...categoryOptions('expense')], d.categoryId ?? (isNew ? defaultCategory(d.kind) ?? '' : ''), { onchange: () => { catTouched = true; } });
  let link = !!prevRec;
  const agent = input(d.agent, { placeholder: '担当者・代理店・連絡先' });
  const memo = h('textarea', { class: 'input', rows: 3, maxlength: 2000 });
  memo.value = d.memo ?? '';
  const syncCycle = () => { payMonthField.hidden = !(cycle.value === 'year' || cycle.value === 'half'); };
  syncCycle();

  // 添付（保存ボタンを押すまで確定しない）
  const files = store.list('attachments').filter((f) => f.ownerType === 'insurance' && f.ownerId === d.id).map((f) => ({ ...f }));
  const removed = new Set();
  const fileList = h('ul', { class: 'plain-list', id: 'ins-files' });
  const drawFiles = () => {
    clear(fileList);
    const shown = files.filter((f) => !removed.has(f.id));
    if (!shown.length) { fileList.append(h('li', { class: 'muted small' }, 'まだありません')); return; }
    for (const f of shown) {
      fileList.append(h('li', null,
        h('button', { type: 'button', class: 'link-btn', onclick: () => viewFile(f) }, icon(f.mime === 'application/pdf' ? 'file' : 'layers', { size: 16 }), ` ${f.name}`),
        h('span', { class: 'muted small' }, sizeText(f.size)),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${f.name} をファイルに保存`, onclick: () => download(f.name, toBlob(f), f.mime) }, icon('download', { size: 16 })),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${f.name} を削除`, onclick: () => { removed.add(f.id); drawFiles(); } }, icon('trash', { size: 16 }))));
    }
  };
  drawFiles();
  const addFile = async () => {
    const file = await pickFile('image/*,application/pdf,.pdf');
    if (!file) return;
    try {
      const rec = await toAttachment(file, d.id);
      const others = store.list('attachments').filter((f) => !files.some((g) => g.id === f.id)).reduce((s, f) => s + f.size, 0);
      const mine = files.filter((f) => !removed.has(f.id)).reduce((s, f) => s + f.size, 0);
      if (others + mine + rec.size > ATTACH_TOTAL_MAX_BYTES) throw new Error(`添付の合計が ${sizeText(ATTACH_TOTAL_MAX_BYTES)} を超えるため追加できません（バックアップを 1 ファイルに収めるため）`);
      files.push(rec);
      drawFiles();
      toast(`「${rec.name}」を追加しました（保存すると確定します）`);
    } catch (e) { toast(e.message, { type: 'error' }); }
  };

  const save = async () => {
    const amt = premium.getAmount() ?? 0;
    const rec = {
      ...d, name: name.value.trim(), company: company.value.trim(), kind: kind.value, status: status.value, policyNo: policyNo.value.trim(), contractor: contractor.value.trim(),
      insured: insured.value.trim(), beneficiary: beneficiary.value.trim(), startDate: startDate.value || '', endDate: endDate.value || '', coverage: coverage.value, premium: Math.max(0, amt),
      cycle: cycle.value, payDay: payDay.value ? Math.min(31, Math.max(1, Math.round(Number(payDay.value)))) : null,
      payMonth: cycle.value === 'year' || cycle.value === 'half' ? Number(payMonth.value) : null,
      accountId: acc.value || null, categoryId: cat.value || null, agent: agent.value.trim(), memo: memo.value,
    };
    if (!rec.name) { toast('名称を入力してください', { type: 'error' }); return; }
    if ((rec.startDate && !isValidDate(rec.startDate)) || (rec.endDate && !isValidDate(rec.endDate))) { toast('日付を正しく入力してください', { type: 'error' }); return; }
    const ops = [];
    if (link) {
      if (!canLinkRecurring(rec)) { toast('定期取引と連携するには、保険料・払込方法（月・半年・年払い）・支払日・支払月・支払口座を入力してください', { type: 'error' }); return; }
      const r = insuranceRecurring(rec, prevRec, app.today(), newId);
      rec.recurringId = r.id;
      ops.push({ store: 'recurring', put: r });
    } else {
      if (prevRec) ops.push({ store: 'recurring', del: prevRec.id }); // 連携をやめる（記録済みの取引は残る）
      rec.recurringId = null;
    }
    ops.unshift({ store: 'insurances', put: rec });
    for (const f of files) {
      const stored = store.get('attachments', f.id);
      if (removed.has(f.id)) { if (stored) ops.push({ store: 'attachments', del: f.id }); } else if (!stored) ops.push({ store: 'attachments', put: f });
    }
    try { await store.commit(ops, { label: isNew ? '保険の追加' : '保険の編集' }); } catch (e) { toast(e.message, { type: 'error' }); return; }
    toast(isNew ? '保険を追加しました' : '保険を更新しました', { action: undoAction });
    app.navigate('#/insurance');
  };

  const linkHint = h('p', { class: 'small muted' }, '保険料を、支払日に家計の支出として自動で記録します（定期取引）。明日以降の支払日から記録し、今日以前の分はさかのぼりません。');
  return h('div', { class: 'page' },
    pageHeader(isNew ? '保険を追加' : '保険を編集', { back: '#/insurance' }),
    card('契約', h('div', null,
      field('名称', name), h('div', { class: 'grid-2' }, field('保険会社', company), field('種類', kind)),
      h('div', { class: 'grid-2' }, field('証券番号', policyNo), field('状態', status)),
      h('div', { class: 'grid-3' }, field('契約者', contractor), field('被保険者', insured), field('受取人', beneficiary)),
      h('div', { class: 'grid-2' }, field('契約日', startDate), field('満期・更新日', endDate)),
      field('保障内容', coverage), field('担当者・連絡先', agent), field('メモ', memo))),
    card('保険料', h('div', null,
      h('div', { class: 'grid-2' }, field('保険料（1 回あたり）', premium), field('払込方法', cycle)),
      h('div', { class: 'grid-2' }, field('支払日（31=月末）', payDay), payMonthField),
      h('div', { class: 'grid-2' }, field('支払口座', acc), field('家計のカテゴリ', cat)),
      toggle('保険料を定期取引で自動記録する', link, (v) => { link = v; }), linkHint,
      prevRec ? h('p', { class: 'small muted' }, `連携中の定期取引: 次回 ${formatDateJa(prevRec.nextDate, { year: true })}（${accountName(prevRec.template.accountId)}・${catIndex().nameOf(prevRec.template.categoryId)}）。オフにすると定期取引を削除します（記録済みの取引は残ります）。`) : null)),
    card('書類（スキャン・PDF）', h('div', null,
      fileList,
      h('div', { class: 'form-actions' }, h('button', { type: 'button', class: 'btn btn-small', id: 'btn-ins-file', onclick: addFile }, icon('upload', { size: 16 }), '写真・PDF を追加')),
      h('p', { class: 'small muted' }, `この端末の中（ブラウザ・アプリの保存領域）にだけ保存し、外部には送りません。写真は長辺 ${IMAGE_MAX_SIDE}px に縮小して保存します。1 ファイル ${sizeText(ATTACH_MAX_BYTES)}・合計 ${sizeText(ATTACH_TOTAL_MAX_BYTES)} まで。バックアップにも含まれるため、持ち出す場合は暗号化バックアップを使ってください。`))),
    h('div', { class: 'form-actions' },
      h('button', { type: 'button', class: 'btn btn-primary btn-wide', id: 'ins-save', onclick: save }, icon('check', { size: 18 }), '保存'),
      !isNew && h('button', { type: 'button', class: 'btn btn-ghost tone-neg', onclick: async () => {
        if (!(await confirmDialog(`保険「${d.name}」を削除しますか？`, { danger: true, confirmText: '削除', detail: '添付した書類と、保険料の定期取引も削除します（記録済みの取引は残ります）。直後なら「元に戻す」で戻せます。' }))) return;
        const ops = [{ store: 'insurances', del: d.id }, ...store.list('attachments').filter((f) => f.ownerType === 'insurance' && f.ownerId === d.id).map((f) => ({ store: 'attachments', del: f.id }))];
        if (prevRec) ops.push({ store: 'recurring', del: prevRec.id });
        await store.commit(ops, { label: '保険の削除' });
        toast('保険を削除しました', { action: undoAction });
        app.navigate('#/insurance');
      } }, icon('trash', { size: 18 }), '削除')));
}

const sizeText = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

function toBlob(f) {
  const bin = atob(f.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: f.mime });
}

/** 選んだファイルを添付レコードにする。写真は縮小して JPEG に、PDF はそのまま（先頭が %PDF- であることを確認） */
async function toAttachment(file, ownerId) {
  const base = { id: newId('att'), ownerType: 'insurance', ownerId, createdAt: new Date().toISOString() };
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (isPdf) {
    if (file.size > ATTACH_MAX_BYTES) throw new Error(`PDF は ${sizeText(ATTACH_MAX_BYTES)} までです`);
    const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
    if (String.fromCharCode(...head) !== '%PDF-') throw new Error('PDF ファイルとして読み込めませんでした');
    return { ...base, name: file.name.slice(0, 200), mime: 'application/pdf', size: file.size, data: await blobToBase64(file) };
  }
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('画像として読み込めませんでした（JPEG・PNG・WebP の写真か、PDF を選んでください）'); }
  const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  const blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('画像を保存できませんでした'))), 'image/jpeg', 0.85));
  if (blob.size > ATTACH_MAX_BYTES) throw new Error(`画像が大きすぎます（${sizeText(ATTACH_MAX_BYTES)} まで）`);
  const name = `${file.name.replace(/\.[^.]+$/, '') || 'scan'}.jpg`.slice(0, 200);
  return { ...base, name, mime: 'image/jpeg', size: blob.size, data: await blobToBase64(blob) };
}

/** 書類の表示（画像も PDF も canvas に描く） */
async function viewFile(f) {
  const box = h('div', { class: 'doc-view', id: 'doc-view' }, h('p', { class: 'muted small' }, '表示しています…'));
  openSheet(f.name, box, { wide: true, actions: [
    { label: 'ファイルに保存', onClick: () => { download(f.name, toBlob(f), f.mime); return false; } },
    { label: '閉じる', primary: true },
  ] });
  try {
    const blob = toBlob(f);
    if (f.mime === 'application/pdf') {
      const { renderPdfPages } = await import('../ui/pdf.js');
      const pages = h('div');
      const r = await renderPdfPages(new Uint8Array(await blob.arrayBuffer()), pages, { askPassword: (retry) => promptDialog(retry ? 'パスワードが違います。もう一度入力してください' : 'この PDF のパスワード', { title: 'パスワード付き PDF', type: 'password' }) });
      box.replaceChildren(pages, r.pages > r.shown ? h('p', { class: 'muted small' }, `先頭の ${r.shown} ページを表示しています（全 ${r.pages} ページ）`) : '');
    } else {
      const bmp = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.className = 'doc-page';
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      canvas.getContext('2d').drawImage(bmp, 0, 0);
      bmp.close?.();
      box.replaceChildren(canvas);
    }
  } catch (e) {
    box.replaceChildren(h('p', { class: 'tone-neg small' }, `表示できませんでした: ${e.message}`));
  }
}

// 一覧はデータの変更で描き直す。編集中の画面は描き直さない（入力が消えないように）
export default { title: '保険', get live() { return !/[?&](id|new)=/.test(location.hash); }, render };
