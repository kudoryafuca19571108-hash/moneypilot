# MoneyPilot: 作業規則

## セキュリティ（必須。README 5 章）
- 家計・資産データは機密情報。データ・入力・ファイル名を端末の外へ出す処理を追加しない。外部 API・CDN・Web フォント・解析・テレメトリ・外部 AI への自動送信は使わない。
- CSP（index.html）を緩める変更をする場合は README 5.3 の表に対象機能・許可範囲・必要性・残存リスクを書く。
- DOM は `js/ui/dom.js` の `h()` で生成する。innerHTML 等は使わない（`node tools/check.mjs` で検査）。
- テスト・画面確認は `tests/fixtures/make-demo.mjs`・`make-payslip-pdf.mjs` などの架空データのみ。実データのバックアップ・CSV・給与明細 PDF・利用者の勤務先の書式テンプレートをリポジトリに入れない（実明細での確認はローカルで行い、金額を出力しない）。

## 開発
- 既存の機能・保存形式（IndexedDB `moneypilot`、バックアップ形式 `moneypilot-backup`）を壊さない。データ形式の変更は `DATA_SCHEMA_VERSION` + `MIGRATIONS`（js/core/schema.js）、ストア追加は `DB_VERSION`（js/core/db.js）。
- 金額は整数円、日付は `YYYY-MM-DD`。計算は js/core/ の純粋関数に置き、ユニットテストを書く。
- 新しい JS ファイルは sw.js の `ASSETS` に追加。
- 同梱ライブラリは pdf.js のみ（`vendor/pdfjs`）。直接編集しない。更新は README 5.6（`node tools/update-pdfjs.mjs <版>` → 差分確認 → `npm test`）。ライブラリの追加は README 5 章に必要性と残存リスクを書いてから。
- テスト: `node tools/check.mjs` → `npm run test:unit` → `npm run test:e2e`（Playwright Chromium）。
- バージョン: package.json・js/version.js・sw.js の CACHE・README の「バージョン:」を揃える。更新履歴は docs/CHANGELOG.md。
