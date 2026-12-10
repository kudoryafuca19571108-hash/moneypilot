# 業務用アプリ共通セキュリティ仕様 v1.0（MoneyPilot 版）

> この文書は、利用者から示された「業務用アプリ共通セキュリティ仕様 v1.0」の適用依頼に書かれた要件を、MoneyPilot 向けに整理したものです。仕様の原本（別のリポジトリにあり、非公開）を写したものではありません。原本と食い違う場合は原本を優先します。
> MoneyPilot の適合状況は README 5.12、設計の詳細は README 5 章を参照してください。

## 1. 目的と前提

- 機密情報（MoneyPilot では家計・資産・給与の情報）を扱う前提で、入力・読み込んだファイル・ファイル名・計算結果・操作の履歴を端末の外に出さない。
- 防御は「宣言（CSP）」と「実装（SecurityGuard）」の二重にし、どちらか一方が効かない場合でも外部へ送られないようにする。
- 守っていることを自動テストで確かめ、検査に合格しない版は公開しない。

## 2. 最優先の制約

1. 既存の機能・操作性・計算精度・保存形式（JSON の構造、localStorage／IndexedDB のキー）・対応端末（Windows PC、iPad、Xperia）を変えない。
2. 使い勝手を悪くしない。
3. セキュリティのために機能の削除や挙動の変更が必要な場合は、実装せずに代替案とともに報告し、利用者が判断する。
4. 外部通信が機能そのもの（AI API、共有、同期など）の場合も遮断せずに報告する。選択肢は「例外として文書化する」「仕様の対象外とする」「端末内処理に置き換える」。
5. 実案件のデータを使わない。テストは生成した架空データのみ。リポジトリ内に実データらしきファイルを見つけたら、消さずに報告する。

## 3. 要件と MoneyPilot での実装

| # | 要件 | MoneyPilot での実装 |
|---|---|---|
| 1 | 外部通信なし（外部 API・CDN・Web フォント・解析・テレメトリ・AI API・エラー報告） | どれも使わない。`tools/check.mjs` がコード中の外部 URL・危険 API を検査 |
| 2 | CSP はデフォルト拒否（`default-src 'none'`） | `index.html` の meta（GitHub Pages ではヘッダーを設定できないため） |
| 3 | 原則 `connect-src 'none'` | 例外として `'self'`（pdf.js の文字コード表の読み込み）。README 5.3 の例外表に記載 |
| 4 | CSP の定義は 1 か所。ビルドがあれば書き込みと照合 | `tools/csp.mjs`（`--write` で書き込み、`tools/check.mjs` で照合） |
| 5 | `'none'` 以外の許可には、対象機能・許可範囲・必要性・残存リスクを文書化 | `tools/csp.mjs` の `CSP_EXCEPTIONS` と README 5.3 の例外表（一致を `tools/check.mjs` が検査） |
| 6 | SecurityGuard を最初のスクリプトとして入れる | `js/security/guard.js` を `index.html` の最初の `<script>` に |
| 7 | Worker を使うなら Worker 内にも SecurityGuard | pdf.js の Worker は入口 `js/security/pdf-worker.mjs` が最初に読み込む。Service Worker は `sw.js` の先頭で `importScripts` |
| 8 | リファラーを送らない | `<meta name="referrer" content="no-referrer">` |
| 9 | DNS 先読みを無効 | `<meta http-equiv="x-dns-prefetch-control" content="off">` |
| 10 | スペルチェック・翻訳を無効 | `<html translate="no" spellcheck="false">`、`<meta name="google" content="notranslate">`、`h()` で作る入力欄すべてに `spellcheck = false` |
| 11 | ライブラリは同梱し、バージョンと SHA-256 の一覧で照合 | pdf.js のみ。`vendor/pdfjs/VERSION.json`・`SHA256SUMS`、`tools/check.mjs` で照合。更新は README 5.6 |
| 12 | 保存データの一覧と削除機能（自アプリのキーだけを扱う） | 設定 →「データ」→「この端末に保存しているもの」、「アプリのキャッシュを削除」（`moneypilot-*` のみ）、「すべてのデータを削除」 |
| 13 | 一時データの削除 | PDF・CSV・JSON はメモリ上だけで処理。pdf.js の文書は読み取り後に破棄。書き出しの一時 URL は 10 秒後に破棄 |
| 14 | 外部リンク・共有・クリップボード・クラウド同期の扱い | いずれも機能なし。外部リンク・別ウィンドウは SecurityGuard でも遮断 |
| 15 | Android 版: INTERNET 権限なし、バックアップ除外、WebView の統計送信オプトアウト | 権限 0 件（CI で検査）、`allowBackup=false`・`dataExtractionRules` で除外、`MetricsOptOut`、セーフブラウジング無効、同梱ファイル以外は通信せずに遮断 |
| 16 | 自動テスト: 静的検査 | `tools/check.mjs` |
| 17 | 自動テスト: 通信監視（罠プロキシ、送信の試み、CSP だけ／Guard だけの各層、オフライン） | `tests/e2e/run.mjs` のセキュリティ E2E とオフラインの E2E |
| 18 | 自動テスト: 既存機能の回帰 | `tests/unit/`、`tests/e2e/run.mjs` |
| 19 | GitHub Actions で検査一式。リリース用ワークフローは検査不合格ならリリースしない | `.github/workflows/ci.yml`、`.github/workflows/pages.yml`（静的チェック・ユニット・E2E に合格した場合だけ公開） |
| 20 | README にセキュリティ章（適合表、通信経路の変更前後、CSP 例外表、流出経路の評価、保存データ、検証結果） | README 5 章 |
| 21 | 仕様へのリンクまたは写し、作業規則（CLAUDE.md） | 本書、`CLAUDE.md` |
| 22 | バージョンを上げ、更新履歴を書く | `docs/CHANGELOG.md` |

## 4. SecurityGuard の標準形

- 同一オリジン（アプリ自身のファイル）以外への `fetch`・`XMLHttpRequest`・`Worker`・`SharedWorker`・`importScripts` を拒否する。
- `WebSocket`・`EventSource`・`RTCPeerConnection`・`WebTransport` は常に拒否し、`navigator.sendBeacon` は送らずに `false` を返す。
- 画面では `window.open`・外部リンクのクリック・外部へのフォーム送信（`submit()` を含む）を止める。
- 止めた試みはメモリ上（`__mpGuard.blocked`）に記録するだけで、保存・送信しない。
- 対象外（CSP だけが止めるもの）: 画像・iframe・フォント・CSS からの読み込み。どちらでも止められないもの: スクリプトによる画面の遷移（外部スクリプトが入り込む経路を塞いで対策）。

## 5. 検証

1. 変更の前後で既存のテストを全件実行し、件数を比較する。
2. 実ブラウザ（Playwright Chromium）で、主要機能の動作と外部通信 0 件を確認する。罠のプロキシでは、ページ側の記録とは独立に、外部に 1 件も届いていないことを確かめる。
3. CI を実行して結果を確認する。
4. 確認できない環境（会社 PC の Edge、iPad、Xperia 実機など）は未確認として明記する。

## 6. 変更時のチェックリスト

- [ ] 外部 URL・CDN・Web フォント・外部 API を追加していない（`node tools/check.mjs`）
- [ ] CSP は `tools/csp.mjs` だけで変更し、`node tools/csp.mjs --write` で書き込んだ
- [ ] `'none'` 以外の許可を増やした場合、`CSP_EXCEPTIONS` と README 5.3 に対象機能・許可範囲・必要性・残存リスクを書いた
- [ ] SecurityGuard が `index.html` の最初のスクリプトのまま。新しい Worker は入口で `guard.js` を最初に読み込む
- [ ] 翻訳・スペルチェック・DNS 先読みの無効指定と `no-referrer` を残している
- [ ] 保存場所を増やした場合、設定画面の一覧と README 5.10 に追加した
- [ ] 新しいライブラリは同梱し、バージョンと SHA-256 を記録した（README 5 章に必要性と残存リスク）
- [ ] テストは架空データのみ。実データのファイルをリポジトリに入れていない
- [ ] `node tools/check.mjs`・`npm run test:unit`・`npm run test:e2e` に合格した
- [ ] 報告に、適合状況（README 5.12）・検査結果（件数・CI）・未確認事項を書いた。事実・推測・意見を分けた
