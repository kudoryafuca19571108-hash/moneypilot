// 取引の入力・編集。片手で素早く入力できるよう、種別 → 金額 → カテゴリ（よく使う順のチップ）→ 保存 の順に配置。
import { h, clear } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { field, select, moneyInput, segmented, toggle, pageHeader, toast, confirmDialog, openSheet } from '../ui/components.js';
import { app, accountOptions, categoryOptions, saveTransaction, deleteTransactions, txs, catIndex } from '../services.js';
import { newId } from '../core/ids.js';
import { addDays, isValidDate, parts } from '../core/dates.js';
import { ACCOUNT_TYPES, PAYMENT_METHODS, TX_TYPE_LABEL } from '../core/schema.js';
import { frequentCategories, suggestCategory, payeeCandidates, itemCandidates } from '../core/suggest.js';
import { formatYen } from '../core/money.js';
import { firstDate } from '../core/recurring.js';
import { bookOf, isPointsAccount } from '../core/books.js';
import { splitParts, splitError, buildSplit } from '../core/split.js';

function defaultAccount(type) {
  const s = app.store.settings;
  const id = s.lastAccount?.[type] ?? s.defaultAccountId;
  const acc = id ? app.store.get('accounts', id) : null;
  if (acc && !acc.archived && acc.book !== 'allowance') return id;
  // 初回は種別に合った口座を優先（収入・振替元 → 銀行、支出 → 先頭の口座）。おこづかいの口座は既定にしない
  const list = app.store.list('accounts').filter((a) => !a.archived && a.book !== 'allowance').sort((a, b) => a.order - b.order);
  const pref = type === 'expense' ? null : list.find((a) => a.type === 'bank');
  return (pref ?? list[0])?.id ?? null;
}

/** 編集・削除のあとに戻る一覧（おこづかいの中の取引はおこづかい画面） */
function listRoute(t) {
  const book = (id) => app.store.get('accounts', id)?.book;
  return book(t.accountId) === 'allowance' && (t.type !== 'transfer' || book(t.toAccountId) === 'allowance') ? '#/allowance' : '#/tx';
}

function methodFor(accountId) {
  const a = app.store.get('accounts', accountId);
  return a ? ACCOUNT_TYPES[a.type].method : '';
}

function fromTemplate(tpl) {
  return {
    type: tpl.type, amount: tpl.amount || null, categoryId: tpl.categoryId ?? null, accountId: tpl.accountId ?? defaultAccount(tpl.type),
    toAccountId: tpl.toAccountId ?? null, payee: tpl.payee ?? '', item: tpl.item ?? '', memo: tpl.memo ?? '', paymentMethod: tpl.paymentMethod ?? '', excluded: !!tpl.excluded,
  };
}

/** ポイント併用の 2 件なら、支払元の取引を基に「総額 + 併用したポイント」の入力状態にする（js/core/split.js） */
function splitState(t) {
  const parts = splitParts(t, txs(), (id) => app.store.get('accounts', id));
  if (!parts) return null;
  const { main, points } = parts;
  return { main, total: main.amount + points.amount, split: { on: true, accountId: points.accountId, amount: points.amount, id: points.id, createdAt: points.createdAt } };
}

function initialState(params) {
  const today = app.today();
  if (params.id) {
    const t = app.store.get('transactions', params.id);
    const sp = t && splitState(t);
    if (sp) return { ...structuredClone(sp.main), amount: sp.total, split: sp.split, editing: true, catManual: true };
    if (t) { const st = { ...structuredClone(t), editing: true, catManual: true }; delete st.pairId; return st; }
  }
  if (params.copy) {
    const t = app.store.get('transactions', params.copy);
    const sp = t && splitState(t);
    if (sp) return { ...fromTemplate(sp.main), amount: sp.total, split: { on: true, accountId: sp.split.accountId, amount: sp.split.amount }, date: today, catManual: true };
    if (t) return { ...fromTemplate(t), date: today, catManual: true };
  }
  if (params.template) {
    const tp = app.store.get('templates', params.template);
    if (tp) return { ...fromTemplate(tp.template), date: today, catManual: !!tp.template.categoryId, templateId: tp.id };
  }
  const type = ['income', 'expense', 'transfer'].includes(params.type) ? params.type : 'expense';
  // ?account= で口座を指定（おこづかい画面からの入力など）
  const accountId = params.account && app.store.get('accounts', params.account) ? params.account : defaultAccount(type);
  return {
    type, amount: null, date: isValidDate(params.date) ? params.date : today, categoryId: null, accountId,
    toAccountId: type === 'transfer' ? app.store.settings.lastAccount?.transferTo ?? null : null,
    payee: '', item: '', memo: '', paymentMethod: methodFor(accountId), excluded: false, catManual: false,
  };
}

function render(params) {
  const st = initialState(params);
  const root = h('div', { class: 'page page-entry' });
  const linked = st.editing && st.linkId;

  const draw = () => {
    clear(root);
    const title = st.editing ? '取引の編集' : '入力';
    root.append(pageHeader(title, { back: st.editing ? '#/tx' : null }));
    if (linked) {
      root.append(h('div', { class: 'notice notice-info' }, icon('info', { size: 18 }),
        h('span', null, `この取引は${st.linkId.kind === 'dividend' ? '配当金' : 'ボーナス'}の記録と連携しています。金額・日付・口座は`,
          h('a', { href: st.linkId.kind === 'dividend' ? '#/dividends' : '#/bonus' }, st.linkId.kind === 'dividend' ? '配当金画面' : 'ボーナス画面'), 'で編集してください（二重計上防止のため）。')));
    }

    const typeSeg = segmented([
      { value: 'expense', label: '支出', cls: 'seg-expense' },
      { value: 'income', label: '収入', cls: 'seg-income' },
      { value: 'transfer', label: '振替', cls: 'seg-transfer' },
    ], st.type, (v) => {
      st.type = v;
      if (!st.editing) {
        st.accountId = defaultAccount(v);
        st.paymentMethod = methodFor(st.accountId);
        if (v === 'transfer') st.toAccountId = app.store.settings.lastAccount?.transferTo ?? null;
      }
      st.categoryId = null;
      st.catManual = false;
      draw();
    }, { cls: 'type-seg', name: '取引種別' });
    if (linked) typeSeg.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    root.append(typeSeg);

    // テンプレート・前回コピー
    if (!st.editing) {
      const tpls = app.store.list('templates').filter((t) => t.template.type === st.type).sort((a, b) => (b.useCount ?? 0) - (a.useCount ?? 0) || a.order - b.order).slice(0, 12);
      const last = txs().filter((t) => t.type === st.type && !t.linkId).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
      if (tpls.length || last) {
        root.append(h('div', { class: 'chip-row scroll-x', 'aria-label': 'テンプレート' },
          last && h('button', { type: 'button', class: 'chip chip-ghost', onclick: () => { Object.assign(st, fromTemplate(last), { catManual: true }); draw(); } }, icon('copy', { size: 16 }), '前回をコピー'),
          tpls.map((tp) => h('button', { type: 'button', class: 'chip', onclick: () => { Object.assign(st, fromTemplate(tp.template), { catManual: !!tp.template.categoryId, templateId: tp.id }); draw(); } },
            tp.name, tp.template.amount ? h('span', { class: 'chip-sub' }, formatYen(tp.template.amount)) : null))));
      }
    }

    const amount = moneyInput(st.amount, { class: `amount-big tone-${st.type === 'expense' ? 'neg' : st.type === 'income' ? 'pos' : 'muted'}`, placeholder: '0', 'aria-label': '金額', readOnly: linked, id: 'entry-amount' });
    amount.addEventListener('input', () => { st.amount = amount.getAmount(); });
    root.append(h('div', { class: 'amount-row' }, h('span', { class: 'yen-mark' }, '¥'), amount));

    // 日付
    const dateInput = h('input', { type: 'date', class: 'input', value: st.date, readOnly: linked, onchange: () => { st.date = dateInput.value; } });
    const today = app.today();
    const dateChips = linked ? null : h('div', { class: 'chip-row' }, [['今日', today], ['昨日', addDays(today, -1)], ['一昨日', addDays(today, -2)]].map(([l, d]) =>
      h('button', { type: 'button', class: ['chip', st.date === d && 'active'], onclick: () => { st.date = d; dateInput.value = d; root.querySelectorAll('.date-chips .chip').forEach((c) => c.classList.toggle('active', c.textContent === l)); } }, l)));
    dateChips?.classList.add('date-chips');
    root.append(field('日付', h('div', { class: 'date-row' }, dateInput, dateChips)));

    // カテゴリ
    let catSel = null;
    let catHint = null;
    if (st.type !== 'transfer') {
      const freq = frequentCategories(txs(), st.type, { today, limit: 8 });
      const idx = catIndex();
      const fallback = app.store.list('categories').filter((c) => c.kind === st.type && !c.parentId && !c.archived).sort((a, b) => a.order - b.order).map((c) => c.id);
      const chips = [...new Set([...freq, ...fallback])].filter((id) => idx.byId.get(id) && !idx.byId.get(id).archived).slice(0, 10);
      if (st.categoryId && !chips.includes(st.categoryId)) chips.unshift(st.categoryId);
      catSel = select([{ value: '', label: '未分類' }, ...categoryOptions(st.type)], st.categoryId ?? '', { 'aria-label': 'カテゴリ（すべて）', onchange: () => { st.categoryId = catSel.value || null; st.catManual = true; syncChips(); } });
      const chipWrap = h('div', { class: 'chip-row wrap cat-chips' }, chips.map((id) => h('button', { type: 'button', class: ['chip', 'cat-chip', st.categoryId === id && 'active'], dataset: { id }, onclick: () => { st.categoryId = id; st.catManual = true; catSel.value = id; syncChips(); } }, shortName(idx, id))));
      const syncChips = () => chipWrap.querySelectorAll('.cat-chip').forEach((c) => c.classList.toggle('active', c.dataset.id === st.categoryId));
      catHint = h('span', { class: 'field-hint' });
      root.append(h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'カテゴリ'), chipWrap, catSel, catHint));
      root._applySuggestion = (sug) => {
        if (st.catManual || !sug) return;
        st.categoryId = sug.categoryId;
        catSel.value = sug.categoryId;
        syncChips();
        catHint.textContent = `自動推定: ${idx.nameOf(sug.categoryId)}（${sug.reason}）`;
      };
    }

    // 口座
    let drawSplit = null;
    const accLabel = st.type === 'income' ? '入金先' : st.type === 'transfer' ? '振替元（出金）' : '支払元';
    const accSel = select(accountOptions(), st.accountId, { disabled: linked, onchange: () => { st.accountId = accSel.value; if (st.type !== 'transfer') { st.paymentMethod = methodFor(st.accountId); pm.value = st.paymentMethod; } drawSplit?.(); } });
    if (st.type === 'transfer') {
      const toSel = select([{ value: '', label: '選択してください' }, ...accountOptions()], st.toAccountId ?? '', { onchange: () => { st.toAccountId = toSel.value || null; } });
      root.append(h('div', { class: 'grid-2' }, field(accLabel, accSel), field('振替先（入金）', toSel, { hint: 'カードの引き落としは「銀行 → カード」の振替で記録します' })));
    } else root.append(field(accLabel, accSel));

    // ポイント併用（支出のみ）: 総額のうち一部をポイントで支払う。保存すると支払元とポイントの口座の 2 件の取引になる
    if (st.type === 'expense' && !linked) {
      const splitBox = h('div', { class: 'split-box', id: 'entry-split' });
      let splitHint = null;
      const updateHint = () => {
        if (!splitHint || !st.split?.on) return;
        const total = amount.getAmount();
        const main = app.store.get('accounts', st.accountId);
        const pt = app.store.get('accounts', st.split.accountId);
        const err = total ? splitError({ total, points: st.split.amount, mainAccount: main, pointsAccount: pt }) : null;
        splitHint.classList.toggle('tone-neg', !!err);
        splitHint.textContent = err ?? (total && st.split.amount
          ? `${main?.name ?? '支払元'}から ${formatYen(total - st.split.amount)}、${pt?.name ?? 'ポイント'}から ${st.split.amount.toLocaleString()} ポイント（合計 ${formatYen(total)}）として記録します`
          : '支払総額を上の金額に、ポイントで支払った分をここに入力します');
      };
      drawSplit = () => {
        clear(splitBox);
        splitHint = null;
        const main = app.store.get('accounts', st.accountId);
        if (isPointsAccount(main)) { if (st.split) st.split.on = false; return; } // 全額ポイント払い
        const pts = app.store.list('accounts').filter((a) => !a.archived && isPointsAccount(a) && bookOf(a) === bookOf(main)).sort((a, b) => a.order - b.order);
        const on = !!st.split?.on;
        splitBox.append(toggle('ポイントを併用する（一部をポイントで支払う）', on, (v) => {
          if (v && !pts.length) { st.split = { on: false }; drawSplit(); return; }
          st.split = { ...(st.split ?? {}), on: v, accountId: st.split?.accountId && pts.some((a) => a.id === st.split.accountId) ? st.split.accountId : pts[0]?.id };
          drawSplit();
          if (v) splitBox.querySelector('#entry-split-points')?.focus();
        }));
        if (!pts.length) {
          splitBox.append(h('p', { class: 'field-hint' }, 'ポイントの口座がありません（資産 → 口座を追加 → 種別「ポイント」）'));
          return;
        }
        if (!on) return;
        if (!pts.some((a) => a.id === st.split.accountId)) st.split.accountId = pts[0].id;
        const ptSel = select(pts.map((a) => ({ value: a.id, label: a.name })), st.split.accountId, { 'aria-label': 'ポイントの口座', onchange: () => { st.split.accountId = ptSel.value; updateHint(); } });
        const ptAmt = moneyInput(st.split.amount, { id: 'entry-split-points', placeholder: '0', 'aria-label': '使ったポイント', oninput: () => { st.split.amount = ptAmt.getAmount(); updateHint(); } });
        splitHint = h('span', { class: 'field-hint', id: 'entry-split-hint' });
        splitBox.append(h('div', { class: 'grid-2' }, field('ポイントの口座', ptSel), field('使ったポイント', ptAmt)), splitHint);
        updateHint();
      };
      amount.addEventListener('input', () => updateHint());
      root.append(splitBox);
      drawSplit();
    }

    // 店舗名（入力候補 + カテゴリ推定）
    const listId = 'payee-list';
    const payee = h('input', { class: 'input', value: st.payee, list: listId, autocomplete: 'off', placeholder: st.type === 'income' ? '例: 給与 ○○株式会社' : '例: スーパー○○', maxlength: 200 });
    const dl = h('datalist', { id: listId }, payeeCandidates(txs(), '', 30).map((p) => h('option', { value: p })));
    const suggest = () => {
      if (st.type !== 'transfer') root._applySuggestion?.(suggestCategory(st.payee, { rules: app.store.list('rules'), txs: txs(), type: st.type, item: st.item }));
    };
    const onPayee = () => {
      st.payee = payee.value;
      suggest();
      fillItems();
    };
    payee.addEventListener('change', onPayee);
    payee.addEventListener('blur', onPayee);
    root.append(field(st.type === 'transfer' ? '内容' : '店舗名・取引先', h('div', null, payee, dl)));

    // 購入品名（支出・収入。候補はその店舗での購入品を優先）
    const itemDl = h('datalist', { id: 'item-list' });
    const item = h('input', { class: 'input', id: 'entry-item', value: st.item ?? '', list: 'item-list', autocomplete: 'off', maxlength: 200,
      placeholder: st.type === 'income' ? '例: 売却した品物（任意）' : '例: 牛乳・パン（任意）', oninput: () => { st.item = item.value; } });
    const onItem = () => { st.item = item.value; suggest(); };
    item.addEventListener('change', onItem);
    item.addEventListener('blur', onItem);
    function fillItems() {
      const all = txs();
      const here = payee.value.trim() ? itemCandidates(all, '', 20, { payee: payee.value }) : [];
      const rest = itemCandidates(all, '', 30).filter((x) => !here.includes(x));
      itemDl.replaceChildren(...[...here, ...rest].slice(0, 30).map((p) => h('option', { value: p })));
    }
    if (st.type !== 'transfer') {
      fillItems();
      root.append(field(st.type === 'income' ? '品名' : '購入品名', h('div', null, item, itemDl)));
    }

    // 支払方法「ポイント」は支払元をポイントの口座にする（支払方法は表示用で、残高は支払元の口座で計算するため）
    const pmHint = h('span', { class: 'field-hint', id: 'pm-hint' });
    const pm = select([{ value: '', label: '（口座から自動）' }, ...PAYMENT_METHODS.map((m) => ({ value: m, label: m }))], st.paymentMethod ?? '', { onchange: () => {
      st.paymentMethod = pm.value;
      pmHint.textContent = '';
      if (pm.value !== 'ポイント' || linked) return;
      const cur = app.store.get('accounts', st.accountId);
      if (cur && ACCOUNT_TYPES[cur.type].group === 'points') return;
      const pts = app.store.list('accounts').filter((a) => !a.archived && ACCOUNT_TYPES[a.type].group === 'points').sort((a, b) => a.order - b.order);
      const pt = pts.find((a) => (a.book ?? 'household') === (cur?.book ?? 'household')) ?? pts[0];
      if (!pt) { pmHint.textContent = 'ポイントの口座がないため、ポイントの残高には反映されません（資産 → 口座を追加 → 種別「ポイント」）'; return; }
      st.accountId = pt.id;
      accSel.value = pt.id;
      drawSplit?.();
      pmHint.textContent = `支払元をポイントの口座「${pt.name}」にしました（残高から減ります）`;
    } });
    const memo = h('textarea', { class: 'input', rows: 2, maxlength: 2000, placeholder: 'メモ（任意）', oninput: () => { st.memo = memo.value; } });
    memo.value = st.memo ?? '';
    const details = h('details', { class: 'more-fields', open: !!(st.memo || st.excluded || (st.editing && st.paymentMethod)) },
      h('summary', null, '詳細（支払方法・メモ・集計対象）'),
      st.type !== 'transfer' && field('支払方法', h('div', null, pm, pmHint)),
      field('メモ', memo),
      st.type !== 'transfer' && toggle('集計対象外にする（立替・精算など。残高には反映）', st.excluded, (v) => { st.excluded = v; }));
    root.append(details);

    const save = async (cont) => {
      st.amount = amount.getAmount();
      st.date = dateInput.value;
      st.payee = payee.value.trim();
      st.item = item.value.trim();
      const err = validate(st);
      if (err) { toast(err, { type: 'error' }); return; }
      const useSplit = st.type === 'expense' && !linked && st.split?.on;
      if (useSplit) {
        const e2 = splitError({ total: st.amount, points: st.split.amount, mainAccount: app.store.get('accounts', st.accountId), pointsAccount: app.store.get('accounts', st.split.accountId) });
        if (e2) { toast(e2, { type: 'error' }); return; }
      }
      const tx = {
        id: st.id ?? newId('tx'), date: st.date, type: st.type, amount: st.amount, categoryId: st.type === 'transfer' ? null : st.categoryId,
        accountId: st.accountId, toAccountId: st.type === 'transfer' ? st.toAccountId : null, payee: st.payee, item: st.type === 'transfer' ? '' : st.item ?? '', memo: st.memo ?? '',
        paymentMethod: st.type === 'transfer' ? '' : st.paymentMethod ?? '', excluded: st.type === 'transfer' ? false : !!st.excluded,
        tags: st.tags ?? [], source: st.source ?? { kind: st.templateId ? 'template' : 'manual', ref: null },
        ...(st.linkId ? { linkId: st.linkId } : {}), ...(st.recurringId ? { recurringId: st.recurringId } : {}), ...(st.createdAt ? { createdAt: st.createdAt } : {}),
      };
      let extra = null;
      if (useSplit) {
        const [main, pt] = buildSplit(tx, { points: st.split.amount, pointsAccountId: st.split.accountId, pointsId: st.split.id ?? newId('tx'), pairId: st.pairId ?? newId('pair'), pointsCreatedAt: st.split.createdAt });
        Object.assign(tx, main);
        extra = { puts: [pt] };
      } else {
        delete tx.pairId;
        if (st.split?.id) extra = { dels: [st.split.id] }; // 併用をやめた・種別を変えた
      }
      try {
        await saveTransaction(tx, { extra });
      } catch (e) { toast(e.message, { type: 'error' }); return; }
      if (st.templateId) {
        const tp = app.store.get('templates', st.templateId);
        if (tp) await app.store.commit([{ store: 'templates', put: { ...tp, useCount: (tp.useCount ?? 0) + 1, lastUsedAt: new Date().toISOString() } }], { undoable: false });
      }
      if (cont) {
        Object.assign(st, { id: undefined, amount: null, payee: '', item: '', memo: '', categoryId: null, catManual: false, excluded: false, templateId: null, split: st.split ? { on: false, accountId: st.split.accountId } : undefined, pairId: undefined, createdAt: undefined });
        draw();
        root.querySelector('#entry-amount')?.focus();
      } else app.navigate(st.editing ? listRoute(st) : app.prevHash ?? '#/home');
    };

    root.append(h('div', { class: 'form-actions sticky-actions' },
      !st.editing && h('button', { type: 'button', class: 'btn', onclick: () => save(true) }, '保存して続けて入力'),
      h('button', { type: 'button', class: 'btn btn-primary btn-wide', id: 'entry-save', onclick: () => save(false) }, icon('check', { size: 20 }), st.editing ? '更新する' : '保存する')));

    if (st.editing) {
      root.append(h('div', { class: 'form-actions secondary-actions' },
        h('a', { class: 'btn btn-ghost', href: `#/entry?copy=${encodeURIComponent(st.id)}` }, icon('copy', { size: 18 }), '複製して新規入力'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => saveAsTemplate(st, amount.getAmount()) }, icon('star', { size: 18 }), 'テンプレートに登録'),
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => makeRecurring(st, amount.getAmount()) }, icon('repeat', { size: 18 }), '定期取引にする'),
        h('button', { type: 'button', class: 'btn btn-ghost tone-neg', onclick: async () => {
          if (await confirmDialog(st.split?.id ? 'この支払い（支払元とポイントの 2 件の取引）を削除しますか？（直後なら「元に戻す」で復元できます）' : 'この取引を削除しますか？（直後なら「元に戻す」で復元できます）', { danger: true, confirmText: '削除' })) {
            await deleteTransactions([st.id]);
            app.navigate(listRoute(st));
          }
        } }, icon('trash', { size: 18 }), '削除')));
    } else {
      root.append(h('div', { class: 'form-actions secondary-actions' },
        h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => saveAsTemplate(st, amount.getAmount()) }, icon('star', { size: 18 }), '入力内容をテンプレートに登録')));
    }
  };
  draw();
  setTimeout(() => { if (!st.editing && window.matchMedia('(pointer:fine)').matches) root.querySelector('#entry-amount')?.focus(); }, 50);
  return root;
}

function shortName(idx, id) {
  const c = idx.byId.get(id);
  return c?.name ?? '未分類';
}

function validate(st) {
  if (!isValidDate(st.date)) return '日付を正しく入力してください';
  if (st.amount == null || st.amount <= 0) return '金額を入力してください（1円以上の整数）';
  if (!Number.isSafeInteger(st.amount)) return '金額が大きすぎます';
  if (!st.accountId || !app.store.get('accounts', st.accountId)) return '口座を選択してください';
  if (st.type === 'transfer') {
    if (!st.toAccountId || !app.store.get('accounts', st.toAccountId)) return '振替先口座を選択してください';
    if (st.toAccountId === st.accountId) return '振替元と振替先が同じです';
  }
  return null;
}

async function saveAsTemplate(st, amount) {
  const name = h('input', { class: 'input', value: st.payee || TX_TYPE_LABEL[st.type], maxlength: 80 });
  const keepAmount = h('input', { type: 'checkbox', checked: !!amount });
  openSheet('テンプレートに登録', h('div', null, field('テンプレート名', name), h('label', { class: 'check' }, keepAmount, `金額（${formatYen(amount ?? 0)}）も保存する`)), {
    actions: [{ label: 'キャンセル' }, { label: '登録', primary: true, onClick: async () => {
      if (!name.value.trim()) { toast('名前を入力してください', { type: 'error' }); return false; }
      const tpl = { type: st.type, amount: keepAmount.checked ? amount ?? 0 : 0, categoryId: st.categoryId, accountId: st.accountId, toAccountId: st.toAccountId, payee: st.payee, item: st.type === 'transfer' ? '' : st.item ?? '', memo: st.memo, paymentMethod: st.paymentMethod, excluded: st.excluded };
      await app.store.commit([{ store: 'templates', put: { id: newId('tpl'), name: name.value.trim(), order: app.store.list('templates').length, useCount: 0, template: tpl } }], { label: 'テンプレートの登録' });
      toast('テンプレートに登録しました');
      return true;
    } }],
  });
}

function makeRecurring(st, amount) {
  const { d } = parts(st.date);
  const rec = {
    id: newId('rec'), name: st.payee || TX_TYPE_LABEL[st.type], active: true, autoPost: true, frequency: 'monthly', interval: 1, dayOfMonth: d, month: null,
    startDate: addDays(st.date, 1), endDate: null, isSubscription: false,
    template: { type: st.type, amount: amount ?? st.amount, categoryId: st.categoryId, accountId: st.accountId, toAccountId: st.toAccountId, payee: st.payee, item: st.type === 'transfer' ? '' : st.item ?? '', memo: st.memo, paymentMethod: st.paymentMethod, excluded: st.excluded },
  };
  rec.nextDate = firstDate(rec);
  app.pendingRecurring = rec;
  app.navigate('#/recurring?new=1');
}

export default { title: '入力', live: false, render };
