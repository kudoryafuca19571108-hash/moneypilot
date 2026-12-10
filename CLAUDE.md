# MoneyPilot: 作業規則

## セキュリティ（必須。README 5 章、docs/SECURITY_BASELINE.md。業務用アプリ共通セキュリティ仕様 v1.0 を適用済み）
- 家計・資産データは機密情報。データ・入力・ファイル名を端末の外へ出す処理を追加しない。外部 API・CDN・Web フォント・解析・テレメトリ・外部 AI への自動送信は使わない。
- CSP は `tools/csp.mjs` だけで変更し（`node tools/csp.mjs --write` で index.html に書き込む）、'none' 以外の許可は `CSP_EXCEPTIONS` と README 5.3 の例外表に対象機能・許可範囲・必要性・残存リスクを同じ内容で書く（`node tools/check.mjs` が照合）。
- SecurityGuard（`js/security/guard.js`）は index.html の最初のスクリプトのまま。Worker を追加するときは入口で guard.js を最初に読み込む（pdf.js は `js/security/pdf-worker.mjs`、Service Worker は `sw.js` 先頭の importScripts）。
- 翻訳・スペルチェック・DNS 先読みの無効指定（index.html、`h()` の入力欄）と `no-referrer` を外さない。
- セキュリティのために既存機能を削る・挙動を変える必要があるときは実装せず、代替案とともに利用者へ報告する。外部通信が機能そのもの（同期・AI など）の場合も同様。
- 保存データの一覧・削除（設定画面）は MoneyPilot 自身の保存場所（IndexedDB `moneypilot`、Cache Storage `moneypilot-*`）だけを扱う。保存場所を増やしたら README 5.10 と一覧に追加する。
- DOM は `js/ui/dom.js` の `h()` で生成する。innerHTML 等は使わない（`node tools/check.mjs` で検査）。
- テスト・画面確認は `tests/fixtures/make-demo.mjs`・`make-payslip-pdf.mjs` などの架空データのみ。実データのバックアップ・CSV・給与明細 PDF・利用者の勤務先の書式テンプレートをリポジトリに入れない（実明細での確認はローカルで行い、金額を出力しない）。

## 開発
- 既存の機能・保存形式（IndexedDB `moneypilot`、バックアップ形式 `moneypilot-backup`）を壊さない。データ形式の変更は `DATA_SCHEMA_VERSION` + `MIGRATIONS`（js/core/schema.js）、ストア追加は `DB_VERSION`（js/core/db.js）。
- 家計の集計（収支・予算・分析・ホーム・シミュレーション）は `householdTxs()`（js/services.js）を使い、`txs()` をそのまま集計しない（おこづかいの取引が混ざる）。口座の残高は `txs()` で計算する。
- 金額は整数円、日付は `YYYY-MM-DD`。計算は js/core/ の純粋関数に置き、ユニットテストを書く。
- 新しい JS ファイルは sw.js の `ASSETS` に追加。
- 同梱ライブラリは pdf.js のみ（`vendor/pdfjs`）。直接編集しない。更新は README 5.6（`node tools/update-pdfjs.mjs <版>` → 差分確認 → `npm test`）。ライブラリの追加は README 5 章に必要性と残存リスクを書いてから。
- テスト: `node tools/check.mjs` → `npm run test:unit` → `npm run test:e2e`（Playwright Chromium。セキュリティ E2E を含む）。Pages の公開は E2E 合格が条件（`.github/workflows/pages.yml`）。
- 変更の報告には、セキュリティ仕様（README 5.12）への適合状況と検査結果（check・unit・e2e の件数、CI）を含める。事実・推測・意見を分ける。
- バージョン: package.json・js/version.js・sw.js の CACHE・README の「バージョン:」を揃える。更新履歴は docs/CHANGELOG.md。
