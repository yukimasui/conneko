<p align="center">
  <img src="docs/images/logo.png" width="240" alt="Conneko のロゴ（ケーブルをくわえた猫）">
</p>

<h1 align="center">Conneko</h1>

<p align="center">
  <b>つなぐ、ひろがる、ものづくり</b><br>
  生産設備の電気配線とエア回路を、専門知識や専用 CAD なしで手軽に描ける作図ツール
</p>

<p align="center">
  <a href="https://github.com/yukimasui/conneko/releases/latest"><b>ダウンロード</b></a> ·
  <a href="docs/features.md">機能の詳しい説明</a> ·
  <a href="docs/wiring-language.md">配線言語</a> ·
  <a href="docs/data-format.md">データ形式</a> ·
  <a href="#ライセンス">ライセンス</a>
</p>

![Conneko の画面（主回路の概念図）](docs/images/diagram.png)

実物に近い見た目の機器をキャンバスに置き、端子どうしをつなぐだけ。配線の誤りはその場でチェックされます。

## 使い方

1. [Releases](https://github.com/yukimasui/conneko/releases/latest) から `conneko-v*.html` をダウンロードします。
2. ブラウザで開きます（インストール・サーバー・インターネット接続は不要）。
3. 起動すると、例の図面（サンプル）が開きます。ファイル▾「新規」で空の図面から始められます。
4. 機器を置き、端子どうしをドラッグしてつなぎます。操作は下の「はじめての 5 分」と [docs/features.md](docs/features.md) を見てください。

### はじめての 5 分

三相モーターの直入れ始動の回路を、回路テンプレートで作ります。

1. ファイル▾「新規」を押します。
2. 空の図面のカード「回路テンプレートから始める」を押します（ツール▾「回路テンプレートを入れる…」でも開きます）。
3. 「受電（三相 AC200V・漏電遮断器）」、「直入れ始動（三相モーター）」を順に押します。押すたびに、空いている場所に入ります（窓は開いたままです。入れ終えたら「閉じる」を押します）。回路どうしは同じ名前のリンク（R1・R2・E など）でつながります。
4. 下の「配線チェック」を見ます。2 つを入れ終えると「問題なし」になります（途中では、まだ相手のないリンクの注意が出ます）。
   非常停止で切る回路にするときは、「受電」→「DC24V 電源」→「非常停止（セーフティリレー + 接触器 2 台）」→「直入れ始動」の順に入れます。モーターの回路が、非常停止の接触器の二次側（R3/S3/T3・R4/S4）から受電するようにつながります。
5. 出力▾「印刷・PDF…」を開き、「印刷・PDF に保存…」を押すと、ブラウザの印刷画面が開きます。送信先を「PDF に保存」にすると、図面枠つきの PDF になります。

### 機器を足す・つなぐ・探す

- **クイック追加**: 上のバーの「＋ 置く」を押すか、キャンバスをダブルクリック（または `/` キー）します。機器の名前・略号・型式（`MC`、`漏電`、`NV32`）を打つと、候補が出ます。Enter で、その場所に置きます。「正逆」「PLC」「モーター」などと打つと、回路テンプレートも出ます。「ブレーカー 50A」のように電流を足すと、その定格の機種に絞って、その定格で置きます。
- **電線を引く**: 端子（機器の上の小さな丸）から端子へドラッグします。色と太さは、回路に合わせて自動で決まります（接地は緑/黄、直流の制御回路は青、保護機器の定格に足りない太さは太く）。
- **指摘を直す**: 下の「配線チェック」の指摘をクリックすると、その機器・電線を選びます。色・太さの指摘は「直す」ボタンで直せます。
- **コピー・貼り付け・複製**: Ctrl+C / Ctrl+X / Ctrl+V、複製は Ctrl+D です。選んだ機器と、その間の電線がコピーされます。コピーした中身は配線言語の文字なので、メモ帳やほかのタブ、AI にも貼れます。
- **線番の自動付け**: ツール▾「線番を自動で付ける」。同じ線に同じ線番を付けます。
- **図面の中を探す**: ツール▾「図面の中を探す…」（Ctrl+F）。機器名・コメント・機種・線番で探し、Enter でそこへ移ります。
- キー操作の一覧は、右上の「?」キーで見られます。

## できること

- **実物そっくりの機器 600 種以上** — 三菱電機・KEYENCE・オムロン・SMC・IAI・ファナック・安川電機ほか（[下の表](#収録している機器)）
- **配線をその場でチェック** — 短絡・地絡、電圧・極性、電線の太さ、NPN/PNP、安全回路（2 チャンネル・PL）など
- **動かして確かめる** — 画面下の「動きの確認」で、押しボタン・非常停止・切り換えスイッチなどを操作して、どの機器に電圧がかかるかをその場で確認（自己保持・インタロック・非常停止の復帰）
- **まとめてつなぐ** — 2 台の機器をクリックすると、相・極・電圧を合わせて一気に配線
- **電流の余裕** — 同時に動く機器を工程で選び、遮断器の余裕をグラフで確認
- **展開図と DXF** — 概念図から JIS 記号の展開接続図を起こし、DXF に書き出し
- **PLC の I/O** — ユニット構成・I/O 割付・I/O 表をまとめて管理
- **出力** — 印刷・PDF（図面枠付き）、部品表・線番表・I/O 表の CSV、シートの画像（SVG）
- **回路テンプレート** — 受電・DC24V 電源・直入れ始動・正逆転・スターデルタ始動・PLC・非常停止など 10 種類をまとめて入れる
- **配線言語（.cnk）** — 機器と電線を文字で書く言語。コピー・貼り付け、保存、AI とのやりとりに使い、誤りを行番号つきで示す（[docs/wiring-language.md](docs/wiring-language.md)）
- **読み込み** — 図面 JSON でも配線言語でも、開ける・貼れる。誤りは行:桁つきで出る
- **生成 AI と連携** — 「AI に頼む…」で図面と頼みごとをコピーして AI に貼り、返事を「AI の返答を貼り付け…」で読み込む（下の「AI に配線を頼む」）

| 概念図（PLC のシート） | 展開図（主回路） |
|---|---|
| ![PLC と入出力ユニット・タッチパネルの概念図](docs/images/plc.png) | ![JIS 記号の展開接続図](docs/images/schematic.png) |
| **まとめてつなぐ** | **電流の余裕** |
| ![相を合わせた接続案の確認画面](docs/images/bulk-connect.png) | ![工程ごとの電流と遮断器の定格のグラフ](docs/images/current.png) |

操作の詳しい説明は [docs/features.md](docs/features.md) にあります。

## AI に配線を頼む

アプリから AI の API は呼びません。コピーと貼り付けで、ChatGPT や Claude などとやりとりします。

1. 機器を置いておきます（未配線のままでかまいません）。
2. AI▾「AI に頼む…」を開き、頼むことを選んでコピーします。「AI 用にすぐコピー」なら、窓を開かずに、未配線の機器を配線する依頼をコピーします。書き方は既定が配線言語です（短くて誤りにくい）。図面 JSON も選べます。
3. AI に貼り付けて、返事（配線言語または図面 JSON）をコピーします。
4. AI▾「AI の返答を貼り付け…」（Ctrl+V でも可）に貼ります。誤りがあれば、行:桁つきで出ます。
5. 「指摘をコピー」を押すと、誤りを AI に返す文ができます。AI に貼って、直った返事をもう一度読み込みます。
6. 「図面を置き換える」か「いまの図面に追加する」で取り込みます。取り込む前に、いまの図面から増える・なくなる機器と電線の一覧が出ます。

![AI の返答を読み込む窓。誤りが行:桁つきで出る](docs/images/import.png)

図面は、ファイル▾「保存」で図面 JSON（配置を含む）、「配線言語で保存（.cnk）」で配線言語（配置を含まない）に保存できます。
どちらも同じ検査を通ります。データの形式は [docs/data-format.md](docs/data-format.md)、配線言語は [docs/wiring-language.md](docs/wiring-language.md) です。

## 収録している機器

| 分野 | 主なメーカー・機種 | 一覧 |
|---|---|---|
| ブレーカー・開閉器・計器 | 三菱電機（WS-V・FA・CP30-BA・S-T・MSO-T・TH-T・NV-ZBA・EMU4）、富士電機、パナソニック BBW・BJW | [三菱電機・富士電機](docs/mitsubishi-catalog.md) |
| 盤の電源・保護・つなぎ部品 | オムロン S8VK-G・G7TC・G3PE・XW2R、IDEC PS5R、フエニックス・コンタクト CBMC、エム・システム技研 W2VS、トランス・ヒューズ・計器 | [電源・保護](docs/power-catalog.md) |
| PLC・タッチパネル | KEYENCE KV-8000 / KV-X・VT5、三菱電機 iQ-R / iQ-F・GOT、オムロン NX1P2・NX102・CP2E・NB、シーメンス S7-1200 | [KEYENCE](docs/keyence-catalog.md)・[三菱電機](docs/mitsubishi-plc-catalog.md)・[オムロン](docs/omron-plc-catalog.md)・[通信](docs/network-catalog.md) |
| センサー・計測 | KEYENCE、オムロン、パナソニック、SICK、SMC、エー・アンド・デイ（ロードセルと指示計） | [KEYENCE](docs/keyence-catalog.md)・[センサー](docs/sensor-catalog.md) |
| 操作・表示・制御機器 | オムロン A22N・MY・H3CR・E5CC、IDEC、富士電機 AR22、パトライト | [汎用・制御](docs/generic-catalog.md)・[表示・操作](docs/control-catalog.md) |
| 安全機器 | KEYENCE、オムロン（NX-SL ほか）、IDEC、Pilz、三菱電機 | [安全機器](docs/safety-catalog.md) |
| モーター・駆動 | 三菱電機 FR-E820・FR-A820・FR-F820・MR-J5、安川電機 GA500・Σ-7、パナソニック MINAS A6、オリエンタルモーター | [駆動機器](docs/drive-catalog.md) |
| ロボット | ファナック LR Mate 200iD・SR-3iA（スカラ）・M-1iA（パラレルリンク）、安川電機 GP7、デンソー VS-060、川崎重工 RS007N、IAI ロボシリンダ | [ロボット](docs/robot-catalog.md)・[IAI](docs/iai-catalog.md) |
| 空圧 | SMC（SY・VQC1000 プラグイン形・ITV・ISE30A・AV ほか）、CKD、コガネイ | [SMC](docs/generic-catalog.md)・[CKD・コガネイほか](docs/air-catalog.md) |
| 端子台 | 東洋技研、フエニックス・コンタクト、MIL 変換端子台 | [東洋技研](docs/toyogiken-catalog.md)・[オムロン PLC と端子台](docs/omron-plc-catalog.md) |

メーカーの資料で確かめられなかった値は「推定」と表示します。実際の設計に使う前に、カタログ・実機で確かめてください。

## ライセンス

[Conneko License 1.1](LICENSE)（ソースコード公開。OSI の定義するオープンソースではありません）

- 個人・教育機関・研究機関・非営利団体は、無償で使用・改変・再配布できます。
- **企業での利用は、試用・評価・社内での紹介を含めて、使う前に作成者（[@yukimasui](https://github.com/yukimasui)）に連絡し、許諾を得てください。**
  従業員が個人の端末で業務のために使う場合も同じです。許諾を得た企業も、取引先・グループ会社などへ渡すには作成者の同意が必要です。
- 許諾は、作成者がサポートや結果への責任を引き受けることを意味しません。
- 無保証です。配線チェックの結果や機器のデータは参考であり、法令・規格への適合や安全を保証するものではありません。
- 同梱している外部ライブラリ（React、React Flow など）のライセンスは、アプリ左上のバージョンを押すと表示される「Conneko について」で確認できます。

## 開発

Node.js 24 以降が必要。

```sh
npm install
npm run dev        # 開発サーバー
npm test           # ユニットテスト（配線チェック）
npm run typecheck  # 型チェック
npm run build      # dist/index.html を生成
npm run cnk -- check examples/motor-starter.cnk  # 配線言語（または図面 JSON）のコンパイルとチェック
npm run cnk -- sim examples/motor-starter.cnk PB2 PB1  # 動かして確かめる（運転を押して離す → 停止を押して離す）
npm run cnk -- --help                            # コマンドの一覧
```

機器の追加方法は [docs/device-authoring.md](docs/device-authoring.md) を参照。

## 構成

```
src/
  devices/        機器定義（catalog/ に1機器1ファイル）と型・レジストリ・パラメータの解決（resolve）
  data/wires.ts   電線の種類・許容電流・色の基礎データ
  check/          配線の電気的チェック（model: 同電位グループ、states: 接点の開閉、signals: 信号、safety: 安全回路、logic: 動きの読み返し、simulate: 動かして確かめる、behaviour: 自動で動かすチェック）
  model/          図面データ（JSON）の型と読み書き、装着（bus）、サンプル図面
  templates/      回路テンプレート（配線言語のソース）
  editor/         キャンバス、機器ノード、電線の描画と経路計算、各パネル
  io/             配線言語・図面 JSON を同じ経路で読む（source.ts）、生成AI用プロンプトの組み立て
  lang/           配線言語（.cnk）のコンパイラ（字句・構文解析、図面データへの変換、行番号つきの診断、図面からの逆変換、入力候補、書き方ガイド）
scripts/
  render-device.ts  機器定義のプレビュー画像出力・整合性検査
  cnk.ts            配線言語のコマンドライン（check / build / print / devices / terminals / values / guide / rules / prompt / io / nets / logic / templates / template）
examples/           配線言語の見本（.cnk）
```
