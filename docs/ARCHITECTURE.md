# MoneyPilot 設計資料（アーキテクチャ・データモデル）

## 1. 全体構成

```
┌──────────── ブラウザ（端末内で完結）────────────┐
│ views/*  画面（DOM 生成のみ。計算は core に委譲）   │
│   │                                                │
│ services.js  操作（保存・連携・バックアップ）       │
│   │                                                │
│ core/store.js  メモリキャッシュ + commit/undo       │──▶ IndexedDB "moneypilot"
│ core/*.js  計算（純粋関数。Node で単体テスト）      │
└────────────────────────────────────────────────┘
sw.js: アプリ本体の静的ファイルのみキャッシュ（家計データは扱わない）
```

- セキュリティ（v0.8.0、README 5 章）: CSP の定義は `tools/csp.mjs` だけ（`index.html` の meta に書き込み、`tools/check.mjs` が照合）。`js/security/guard.js`（SecurityGuard）を画面の最初のスクリプト・pdf.js の Worker の入口 `js/security/pdf-worker.mjs`・`sw.js` の先頭で読み込み、同一オリジン以外への通信・別ウィンドウ・外部へのフォーム送信を止める。

- Android 版（`android/`）: 同じ画面一式を APK の `assets/www` に同梱し、`MainActivity`（WebView）が `https://appassets.androidplatform.net/` として返す。インターネット権限なし。Web 側の差分は `js/platform.js` の判定による 3 点だけ（Service Worker を使わない・ファイル保存を OS の保存画面へ渡す・戻るボタンでシートを閉じる）。データ形式・保存処理は共通。

- ビルド不要の ES Modules。同梱ライブラリは pdf.js のみ（`vendor/pdfjs`、給与明細 PDF の読み取り時だけ読み込む）。
- 起動時に全データをメモリへ読み込み、画面はメモリから計算して描画する（家計規模 = 数万件程度を想定）。
- 変更は `store.commit(ops)`: 検証 → IndexedDB に 1 トランザクションで保存 → 成功後にメモリ反映 → 画面再描画。逆操作を記録し「元に戻す」に使う。
- ルーティングは `location.hash`（`#/tx?month=2026-12` 形式）。GitHub Pages のサブパスでもそのまま動く。

## 2. データモデル

すべてのレコードは `id`（文字列）、`createdAt`・`updatedAt`（ISO 文字列）を持つ。金額は**円の整数**、日付は `YYYY-MM-DD`。

### accounts（口座）

| フィールド | 型 | 説明 |
|---|---|---|
| name | string | 口座名 |
| type | string | cash / bank / emoney / securities / stock_jp / stock_foreign / fund / points / other_asset / credit_card / mortgage / auto_loan / other_loan |
| institution | string | 金融機関名 |
| openingBalance | int | 開始残高（**符号付き**: 資産は正、負債は負） |
| openingDate | date | 開始日（この日以降の残高に開始残高を含める） |
| valuation | 'flow' \| 'snapshot' | 取引から計算 / 評価額を記録（UI 上の区別。どちらも評価額記録があれば優先） |
| card | object \| null | カードのみ: closingDay, paymentDay, paymentMonthOffset, paymentAccountId |
| includeInNetWorth | bool | 資産集計に含める（種別「ポイント」とおこづかいの口座は設定によらず含めない） |
| archived, order, note | | 非表示・並び順・メモ |

### categories（カテゴリ）

| フィールド | 説明 |
|---|---|
| kind | 'income' \| 'expense' |
| name | 名前 |
| parentId | null = 大分類、ID = 小分類（2 階層） |
| costType | 支出のみ 'fixed' \| 'variable'（大分類の値を小分類にも反映） |
| order, archived | 並び順・非表示 |

既定カテゴリはマネーフォワード ME に近い構成で、固定 ID（`cat_e_food` など）を持つ。

### transactions（取引）

| フィールド | 説明 |
|---|---|
| date | 日付 |
| type | 'income' \| 'expense' \| 'transfer' |
| amount | 整数円。収入・支出は 0 以外（負は返金などの取消）、振替は正 |
| categoryId | 大分類または小分類の ID（振替は null） |
| accountId | 支出: 支払元 / 収入: 入金先 / 振替: 振替元 |
| toAccountId | 振替先（振替のみ） |
| pairId | ポイント併用の 2 件の取引を結ぶ ID（v0.15.0。任意） |
| paymentMethod, payee, item, memo | 支払方法・店舗名/取引先・購入品名（v0.11.0。任意・200 文字まで。振替は空。ない取引は空として扱う）・メモ |
| excluded | 集計対象外（収支に含めないが残高には反映） |
| tags | 文字列配列（将来の集計用） |
| source | { kind: manual/template/recurring/csv/dividend/bonus/card-payment, ref } ref は重複防止キー（CSV の ID、定期取引の `<id>:<日付>`） |
| recurringId | 生成元の定期取引 |
| linkId | { kind: 'dividend'\|'bonus', id } 連携元。連携取引の金額等は連携元で編集 |

### その他のストア

| ストア | 主なフィールド |
|---|---|
| recurring | name, active, autoPost, frequency(monthly/yearly/weekly), interval, dayOfMonth(31=月末), month, startDate, endDate, nextDate, isSubscription, template{type, amount, categoryId, accountId, toAccountId, payee, item, memo, paymentMethod, excluded} |
| templates | name, order, useCount, template{…} |
| budgets | categoryId(大分類 ID または '*'=全体), period('month'\|'year'), key('default'\|'YYYY-MM'\|'YYYY'), amount |
| valuations | accountId, date, value(符号付き。評価額の口座はその日の終了時点、取引から計算する口座は記録した時点の残高), note, createdAt |
| holdings | code, name, assetClass, accountId, shares, avgCost, price, priceDate, dividendPerShare, taxType（'nisa' \| 'taxable' \| なし。v0.5.0）, extKey（取り込み元の識別子。配当カレンダーは `divcal:証券会社:区分:コード`。v0.5.0） |
| dividends | holdingId, code, name, accountId, date, gross, tax, net, reinvest, txId(連携取引) |
| bonuses | title, payDate, plannedGross, plannedNet, actualGross, actualNet, accountId, allocations[{key,label,planned,actual}], txId, payslipId（反映した賞与明細。v0.6.0。あれば実績は明細が正で、収入取引は明細側の 1 件だけ） |
| rules | pattern, match(contains/startsWith/equals), type, categoryId, priority |
| attachments | 保険の書類（v0.10.0）: ownerType('insurance'), ownerId, name, mime(image/jpeg・png・webp・application/pdf), size(バイト。8MB まで), data(base64), createdAt。写真は長辺 2400px の JPEG に縮小して保存 |
| payslips | kind('salary'\|'bonus'), month('YYYY-MM' 明細の年月), payDate, gross(総支給額), payMemo(支給内訳のメモ), deductions[{name, amount}](控除。名前は明細の表記), net(差引支給額), accountId, txId(連携取引), txAdopted(既存取引を紐付けた場合 true。明細削除時は取引を残す), memo。v0.3.0（スキーマ 2・DB バージョン 2）で追加 |
| insurances | name, company, kind(life・medical・cancer・income・education・pension・auto・fire・accident・other), status('active'\|'ended'), policyNo, contractor, insured, beneficiary, startDate, endDate, coverage, premium(1 回あたり), cycle('month'\|'half'\|'year'\|'once'), payDay, payMonth, accountId, categoryId, recurringId(保険料の定期取引。recurring 側は insuranceId), agent, memo。v0.10.0（スキーマ 3・DB バージョン 3）で追加 |
| meta | schemaVersion, settings（payslipLabels: 給与明細 PDF の項目名 → 分類の学習結果、payslipTemplates: 給与明細の書式テンプレート [{id, name, kind, cells:[{x0,y0,x1,y1(PDF 座標), cls, label}]}]、monthStartDay: 集計月の開始日 1〜28、dividendCalendarAccounts: 配当カレンダーの「証券会社:区分」→ 口座 ID、allowance.categoryId: 家計からおこづかいへ渡した額を家計で数える支出カテゴリ を含む）, createdAt, lastBackupAt |

### 帳簿（家計／おこづかい。v0.10.0）

- 口座の `book`（'household' | 'allowance'。未設定は家計）で帳簿を決める。取引そのものは帳簿を持たない。
- 集計（収支・予算・分析・ホーム・シミュレーション・資産画面の月別増減）は `services.householdTxs()`（`js/core/books.js` の `bookView`）を使う。帳簿をまたぐ振替は、出ていく帳簿では支出、入ってくる帳簿では収入に変換する（元の取引は変えない。変換したものは編集に使わない）。
- 口座の残高は元の取引（振替のまま）で計算する。おこづかいの口座は `netWorthFrom` で純資産から除く。
- ポイントの口座（種別 points）の収入・支出は、ほかの口座と同じく収支に含める（v0.15.0。v0.14.0 は除いていた）。資産・純資産には含めない（`netWorthFrom`）。予算の着地予測の定期支出は `householdRecurring()` でおこづかいの口座を除く。
- **ポイント併用の支払い**（v0.15.0、js/core/split.js）: 1 回の支払いを「支払元の支出（総額 − ポイント）」と「ポイントの口座の支出（ポイント、paymentMethod 'ポイント'）」の 2 件の取引にし、同じ `pairId` で結ぶ。残高・収支・CSV は既存の計算のまま。入力画面はどちらの取引から開いても 2 件まとめて編集し、`deleteTransactions` は相手の取引も削除する。

## 3. 計算ルール

- **収支**: `excluded` でない収入・支出のみ。振替は数えない。
- **集計月**: 設定の開始日 s（1〜28）で決まる。s = 1 は暦月、s > 1 は「前月 s 日〜当月 s−1 日」を当月とする（土日祝の補正なし）。`dates.js` の `periodOf / periodStart / periodEnd` に集約し、収支・予算・レポート・取引一覧・純資産推移（集計月の末日時点）・定期取引の月内予定で使う。給与明細の対象月・カードの締め日・配当の年集計は `ymOf`（暦月）。
- **配当カレンダー取り込み**: `divcal.js`。銘柄は `extKey` で対応付け、初回は同じ口座・コードの手入力銘柄にひも付け。前回取り込んで今回無い銘柄は削除候補（利用者が選択）。取り込み先の口座には、取得額の合計を当日の評価額として記録できる（`valuations.source = 'holdings-cost'`、同じ日は置き換え）。
- **保有銘柄**: 取得額 = 数量 × 平均取得単価 で管理（v0.7.0）。予想配当 = 数量 × 1株配当、取得利回り = 予想配当 ÷ 取得額。`price` / `priceDate` は保存データに残すが使わない。投資口座の残高は、銘柄の追加・編集・削除・取り込みと同じ commit で、その日の評価額（`source: 'holdings-cost'`、口座ごとに 1 日 1 件）として記録する（v0.9.0）。
- **口座残高（日付 D 時点）**: D 以前に評価額記録があれば「最新の評価額 + 評価日より後の取引の増減」（取引から計算する口座の残高修正は、評価日と同じ日の取引のうち `createdAt` が記録の `createdAt` より後のものも加える。v0.13.0）、なければ「(D ≥ 開始日なら開始残高) + D 以前の取引の増減」。収入 +、支出 −、振替は元 −・先 +。
- **純資産**: 資産集計に含める口座の残高合計（種別「ポイント」は含めず `netWorthFrom().points` に合計を返す。v0.13.0）。資産口座の残高が正なら総資産、負債口座の残高が負なら総負債。
- **月別資産増減**: 純資産の増減 = 収支 + 「評価損益・その他」（評価額変動・集計対象外取引・残高修正）。
- **予算の着地予測**: 固定費は実績 + 予定済み定期支出。変動費は 実績 + 残り日数 × (w × 今月の日次ペース + (1−w) × 予算（なければ過去3か月平均）/ 日数)、w = 経過日数 / 集計月の日数、さらに予定済み定期支出を加算。
- **定期取引**: 月末を超える日は月末に丸める（31 日 → 2 月は 28/29 日）。`source.ref` で二重生成を防止。
- **シミュレーション**: 月次複利。forecast.js の冒頭コメントに前提を記載。

## 4. 拡張の考え方（Phase 4 以降）

| 機能 | 拡張ポイント |
|---|---|
| AI 生成 JSON の取り込み | `importer.js` の NormRow 形式に変換すれば、プレビュー・重複判定・カテゴリ対応付け・commit を CSV と共有できる。`source.kind = 'ai-json'` |
| レシート読み取り | `attachments` ストア（予約済み）に画像を保存し、取引から参照。OCR は端末内処理を前提に検討 |
| 複数端末同期 | 全レコードが `id` と `updatedAt` を持つため、レコード単位のマージが可能。暗号化した差分を利用者が選ぶストレージに置く方式を想定 |
| BonusAllocation 連携 | `bonuses.allocations` を key/label/planned/actual の配列で保持。相手の形式確認後に変換関数を追加 |

データ形式の変更は `DATA_SCHEMA_VERSION` + `MIGRATIONS`、ストア追加は `DB_VERSION` + `upgrade()` で行い、既存データを保持する。
