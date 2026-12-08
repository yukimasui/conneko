# 図面データ（JSON）の形式

図面 JSON は、図面の **保存の形式** です（型定義は `src/model/diagram.ts`）。

- 図面は「1 つのモデル・1 つの検査経路・2 つの書き方」で扱います。
- 配線言語（`.cnk`）は、人と生成 AI が読み書きする書き方です。配置（機器の位置・電線の曲がりなど）以外のすべてを書けます（[wiring-language.md](wiring-language.md)）。
- 図面 JSON は、配線言語の内容に配置を足した保存用の形式です。
- どちらで書いても同じ検査を通り、同じ誤りには同じ `code`・同じ文が返ります。
- AI に書かせるなら、配線言語のほうが短くて誤りにくいです。JSON は保存と、配置まで含めたやりとりに使います。

`npm run cnk -- print 図面.json` で JSON を配線言語にでき、`npm run cnk -- build 入力.cnk 出力.json` で配線言語を JSON にできます。

## 最小の完全な例

単相 AC100V の電源から、サーキットプロテクタを通して表示灯をつなぐ図面です（機器 3 台・電線 4 本）。

```json
{
  "format": "conneko-diagram",
  "version": 1,
  "settings": { "title": "表示灯の回路", "author": "山田", "revision": "A" },
  "sheets": [{ "id": "S1", "name": "主回路" }],
  "devices": [
    { "id": "PS1", "type": "generic.power-source.1p100v", "x": 0, "y": 0, "sheet": "S1" },
    { "id": "CP1", "type": "mitsubishi.cp30-ba.2p", "x": 0, "y": 200, "sheet": "S1", "params": { "ratedCurrent": 3 } },
    { "id": "PL1", "type": "generic.pilot-lamp.ac", "x": 0, "y": 400, "sheet": "S1", "params": { "voltage": 100, "lensColor": "green" }, "note": "運転表示" }
  ],
  "wires": [
    { "from": "PS1.L", "to": "CP1.1", "wireNo": "L", "color": "black", "sizeSq": 1.25, "wireType": "KIV", "fromTermination": "ferrule" },
    { "from": "PS1.N", "to": "CP1.3", "wireNo": "N", "color": "white", "sizeSq": 1.25 },
    { "from": "CP1.2", "to": "PL1.X1", "wireNo": "L1", "color": "red", "sizeSq": 0.75 },
    { "from": "CP1.4", "to": "PL1.X2", "wireNo": "N1", "color": "white", "sizeSq": 0.75 }
  ]
}
```

`npm run cnk -- check` に通すと、指摘なしになります（確かめた例）。

```
図面.json: 指摘なし（機器 3 台、電線 4 本）。確認した項目: 未接続、短絡・混触、電圧・極性、保護機器、電線の太さ、接点・出力の定格、信号の種類、安全回路、PLC、エア、線番
```

- `sheets` と `settings` は省けます。省くと、シートは 1 枚（最初のシート）になり、設定は空になります。
- `x`・`y`・`sheet`・`wireType`・`color`・`sizeSq` も省けます。省いた電線は KIV 2sq 黒になります。
- 同じ図面を配線言語で書くと、次のようになります（`npm run cnk -- print 図面.json` の出力）。

```
title "表示灯の回路"
author "山田"
revision "A"

sheet S1 "主回路" {
  PS1 = generic.power-source.1p100v
  CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
  PL1 = generic.pilot-lamp.ac(voltage=100, lensColor=green) "運転表示"

  wire KIV 1.25sq black {
    L: PS1.L -- CP1.1 from=ferrule
  }

  wire KIV 1.25sq white {
    N: PS1.N -- CP1.3
  }

  wire KIV 0.75sq red {
    L1: CP1.2 -- PL1.X1
  }

  wire KIV 0.75sq white {
    N1: CP1.4 -- PL1.X2
  }
}
```

## JSON のキーと配線言語の書き方

| JSON | 配線言語 |
|---|---|
| `devices[].id` | `名前 = …` の名前 |
| `devices[].type` | `名前 = 機器種別` |
| `devices[].params` | `種別(パラメータ=値, …)` |
| `devices[].note` | 機器の行の最後の `"コメント"` |
| `devices[].x`, `y` | `at x,y`（配線言語では省けます） |
| `devices[].mount` | 親の `{ … }` の中に宣言する（書いた順が位置）。ブロックの外では `on 親 slot 位置` |
| `devices[].sheet`、`sheets` | `sheet ID "名前" { … }` |
| `devices[].comments`（`"CN1#1": "…"`） | `comment 端子 "…"` |
| リンク（`type: "generic.link"`、`params.name`） | 電線の端に `<名前>` |
| `wires[].from`, `to` | `端子 -- 端子` |
| `wires[].wireNo` | 電線の前の `線番:`（または `no=…`） |
| `wires[].color` | 色（`black`・`黒`） |
| `wires[].sizeSq` | 太さ（`3.5sq`） |
| `wires[].wireType` | 電線の種類（`KIV`）。JSON でも配線言語でも、端子の役割から決まるので省けます |
| `wires[].fromTermination`, `toTermination` | 端末処理（`ferrule`・`ring`・`fork`・`bare`）。両端は属性として、片方は `from=ferrule` / `to=ferrule` |
| `wires[].cable` | `cable=…`（変換ケーブルの種類） |
| ケーブル（`wireType: "CABLE"`） | コネクタどうしの `--`（種類は書かない） |
| チューブ（`tubeOD`、`color`） | エアのポートどうしの `--` と `6mm` |
| `wires[].bend`, `route`, `fromSide`, `toSide` | 書きません（配置です。反映のとき元の図面から引き継ぎます） |
| `settings.title`・`author`・`revision`・`requiredPL` | `title "…"`・`author "…"`・`revision "…"`・`requiredPL d` |
| `settings.tubeRoll` | `tubeRoll 100` |
| `settings.operation` | `operation "搬送" 10s off M2` |
| `settings.expect` | `expect "運転と停止" { PB2 => MC1 on }` |
| `schematic`（展開図の配置） | 書きません（JSON だけに残ります） |

- 並び（`[R, S, T]: PS1.[R, S, T] -- ELB1.[1, 3, 5]`）、渡り配線（`A -- B -- C`）、`wire … { }` のまとめ書きは、配線言語だけの書き方です。JSON では電線を 1 本ずつ `wires` に書きます。
- 色・太さ・電線の種類などの値の一覧は、手で写さず `npm run cnk -- values` で見てください（配線言語と JSON で同じ値です）。代表的な値は次のとおりです。

| 項目 | 代表的な値 |
|---|---|
| 色 | `black` `red` `blue` `white` `gray` `yellow` `orange` `brown` `green` `green-yellow` |
| 電線の種類 | `KIV` `IV` `HIV` `VCT` `CV`（種類ごとに選べる太さが違います） |
| 太さ | KIV は 0.5 / 0.75 / 1.25 / 2 / 3.5 / 5.5 sq など |
| 端末処理 | `ferrule` `ring` `fork` `bare` |
| チューブ | 種類 `TU` `T`、外径 4 / 6 / 8 / 10 / 12 mm |

## 端子の書き方

`from` / `to` は `"機器名.端子"` の文字列でも、`{ "device": …, "terminal": … }` でもかまいません。端子は、配線言語と同じ書き方が JSON でも使えます。

- 端子 ID（`"MC1.1/L1"`）。
- 端子 ID の一部や印字（`"MC1.L1"` は `1/L1` になります）。2 つ以上に当たると `ambiguous-terminal` になります。
- 片側だけの印字（`/` で区切った一方）。
- PLC の入出力番号（`"IN1.R000"`、`"PLC1.R000"`）。ケーブルでつないだ変換端子台の、そのピンと導通するネジ端子になります（読み込むと正式な端子 ID になります）。

使える端子 ID と入出力番号は `npm run cnk -- terminals 機器種別` で見られます。

## 確かめ方と誤りの返り方

```bash
npm run cnk -- check 図面.json                 # 構造・名前の解決・配線チェック
cat 図面.json | npm run cnk -- check -         # 標準入力から読む（AI の返答をパイプで渡せる）
```

誤りは「ファイル:行:桁」と `code` つきで返ります。JSON では、どの値かを `= 場所:` に示します。電線の端子を打ち間違え、キーも 1 つ打ち間違えた例です。

```
図面.json:14:30: error[unknown-terminal]: PL1（Φ22 LED AC100V / AC200V）に端子 X3 はありません（もしかして: X1、X2）。端子: X1、X2
   14 |     { "from": "CP1.2", "to": "PL1.X3", "wireNo": "L1", "color": "red", "sizeSq": 0.75 },
      |                              ^^^^^^^^
      = 場所: wires[2].to

図面.json:15:40: warning[unknown-key]: 知らないキー "wirNo" は読み飛ばします（もしかして: wireNo）
   15 |     { "from": "CP1.4", "to": "PL1.X2", "wirNo": "N1", "color": "white", "sizeSq": 0.75 }
      |                                        ^^^^^^^
      = 場所: wires[3].wirNo

図面.json: エラー 1 件、警告 1 件（機器 3 台、電線 4 本）。構文・名前のエラーがあるため、電気的なチェックはまだ行っていません
```

最後のカンマが余分なときは、そのカンマを指します。

```
図面.json:15:90: error[syntax]: JSON の構文の誤り: ここのカンマが余分です（最後の要素の後ろに , は書けません）
   15 |     { "from": "CP1.4", "to": "PL1.X2", "wireNo": "N1", "color": "white", "sizeSq": 0.75 },
      |                                                                                          ^
```

`wireNo` を数値で書くなど、型が違うときも行・桁つきです。

```
図面.json:50:17: error[syntax]: wires[0].wireNo は文字列で書きます（"wireNo": "…" のように、引用符で囲みます）
```

- 名前の解決は配線言語と同じです。同じ誤りには同じ `code`・同じ文が返ります（`unknown-device`・`unknown-terminal`・`invalid-param`・`pin-wire` など。一覧は [wiring-language.md](wiring-language.md) の「コンパイラが調べること」）。
- JSON だけの指摘があります。構造の誤りは `syntax`、知らないキーは `unknown-key`（警告。読み飛ばします）です。
- 構文・名前にエラーがあると、電気的なチェックは行いません。
- 読み込むときの正規化（電線の種類を端子から決める、シートをまたぐ電線をリンクに置き換える、別名を正式な端子 ID にする）は、配線言語と同じです（`src/model/normalize.ts`）。

## devices（機器）

| キー | 必須 | 説明 |
|---|---|---|
| `id` | ○ | 機器名。図面内で一意（例: `ELB1`）。空白と `.` は使えない |
| `type` | ○ | 機器種別。`src/devices/catalog/` の各定義の `type` |
| `x`, `y` |  | キャンバス上の位置（左上, px）。省略時は自動で並べる |
| `params` |  | 機器パラメータ（定格電流など）。キーと選択肢は機器定義の `params`。装着していない I/O ユニット（と、KV-EC01 のように相対番号しか付けない親に装着したユニット）の先頭番号は `ioIn` / `ioOut`（点数）で指定できる |
| `mount` |  | 増設ユニットの連結・ベースユニットへの装着。`{ "device": 親の機器名, "slot": 位置（1 から） }` |
| `sheet` |  | 配置するシートの id（`sheets`）。省略時は最初のシート |
| `comments` |  | 端子・ピンごとのコメント（PLC の入出力の用途など）。`{ "CN1#1": "PH1 ワーク検出" }` |
| `note` |  | 機器のコメント（何をするものか。例: `"ワーク検出（コンベア入口）"`） |

### シートとリンク

図面は回路の意味ごとにシート（タブ）に分けられる。

```json
"sheets": [{ "id": "S1", "name": "主回路" }, { "id": "S2", "name": "PLC" }]
```

- 電線は同じシートの機器どうしだけをつなぐ。別のシートへは **リンク**（`type: "generic.link"`）を両方のシートに置き、
  同じ名前（`params.name`）にしてそれぞれ電線でつなぐ。名前が同じリンクどうしは、いくつ置いてもすべて導通する（同じシートの中で使ってもよい）。
  `params.orientation` は向き（`"horizontal"`（既定。横）/ `"vertical"`（縦。上下で電線をつなぐ細いリンクで、PLC の I/O の
  ように上下に端子が並ぶ機器の下へ横に詰めて並べるのに使う））。
  `params.side` は電線をつなぐ側（`"auto"`（既定。つないだ相手の端子のある側。横なら左右、縦なら上下）/ `"left"` / `"right"` /
  `"top"` / `"bottom"`）。`"top"` / `"bottom"` を書くと縦、`"left"` / `"right"` を書くと横のリンクになる（`orientation` より優先）。
  ネットワークリンク・エアのリンクも同じ。
- シートをまたぐ電線を書いて読み込んだ場合は、アプリが自動で両端にリンクを置いた形に置き換える。
- 相手のいないリンク・名前のないリンク・電線のつながっていないリンクは警告する。
- LAN ケーブルには **ネットワークリンク**（`type: "generic.network-link"`、端子 `LAN`）を使う。名前が同じネットワークリンクに LAN ケーブル
  （`wireType: "CABLE"`）でつないだ機器どうしは、同じネットワーク（スイッチングハブでまとめたもの）にあるとみなす。
  電線用のリンクとは名前の空間が別。ネットワークにある通信ポートどうしで共通の通信方式（`connector.protocols`）がなければ警告する。
  シートをまたぐ LAN ケーブルも、読み込み時にネットワークリンクの組に置き換える。

### 装着（mount）

CPU の右に連結する増設ユニットや、ベースユニットに装着するユニットは `mount` で親を指定する。

```json
{ "id": "PLC1", "type": "keyence.kv-8000.cpu", "x": 600, "y": 0 },
{ "id": "IN1", "type": "keyence.kv-c32xc.input", "x": 0, "y": 0, "mount": { "device": "PLC1", "slot": 1 } },
{ "id": "OUT1", "type": "keyence.kv-c32tc.output", "x": 0, "y": 0, "mount": { "device": "PLC1", "slot": 2 } }
```

- 装着したユニットは親の横（ベースユニットなら上）に位置の順で並べて描く（`x` / `y` は無視される）。
- 入出力の先頭番号は位置の順に自動で割り付けられ、端子・ピンの名前に反映される。
- 親と同じ系列（バス）のユニットだけを装着できる。スロット数・内部電源（5V など）の消費電流の合計もチェックする。

電磁弁のマニホールドも同じ書き方をする。親がマニホールドベース、装着した機器 1 台が 1 連（ベース配管形の電磁弁またはブランクプレート）で、`slot` が連の番号（1 が D 側＝左）。

```json
{ "id": "MF1", "type": "smc.ss5y3-41", "x": 300, "y": 0 },
{ "id": "SOL1", "type": "smc.sy3140-5lz", "x": 0, "y": 0, "mount": { "device": "MF1", "slot": 1 }, "params": { "portAB": 6 } },
{ "id": "SOL2", "type": "smc.sy3240-5lz", "x": 0, "y": 0, "mount": { "device": "MF1", "slot": 2 } },
{ "id": "BP1", "type": "smc.sy3000-26-9a", "x": 0, "y": 0, "mount": { "device": "MF1", "slot": 3 } }
```

- マニホールドの型式（例: `SS5Y3-41-03-C6`）の連数・A/B ポートの継手は、装着した連から自動で決まる（params に書かない）。
- 装着した電磁弁の P・EA・EB はマニホールドの中で SUP（`P`）・EXH（`EA`・`EB`）につながるので、チューブはつながない。
  エア源からマニホールドの `P` へ、各電磁弁の `A`・`B` からシリンダなどへチューブでつなぐ。ソレノイドは各弁のリード線（`A+`・`A-`・`B+`・`B-`）に電線でつなぐ。

通信タイプ（SI ユニット付き）のマニホールド（`smc.ss5y3-10s` など）には、プラグイン形の電磁弁（`smc.sy3100-5u1` など）とブランクプレート（`smc.sy30m-26-1a`）を同じ書き方で装着する。

```json
{ "id": "MF2", "type": "smc.ss5y3-10s", "x": 300, "y": 0, "params": { "protocol": "D", "points": "A", "polarity": "NPN", "wiring": "double" } },
{ "id": "SOL5", "type": "smc.sy3100-5u1", "x": 0, "y": 0, "mount": { "device": "MF2", "slot": 1 } },
{ "id": "SOL6", "type": "smc.sy3200-5u1", "x": 0, "y": 0, "mount": { "device": "MF2", "slot": 2 } },
{ "id": "CBL1", "type": "smc.ex500-ap050-s", "x": 300, "y": 200 }
```

- `params`: `protocol`（`D` = EtherCAT、`E` = EtherNet/IP、`F` = PROFINET）、`points`（`A` = 32 点、`B` = 16 点）、`polarity`（`NPN` / `PNP`）、
  `wiring`（`double` = ダブル配線。どの連も 2 点、`specified` = 配線指定。シングルの連は 1 点）。
- プラグイン形の弁にはソレノイドの端子がない（電線をつながない）。SI ユニットの出力番号は連 1 から順に自動で決まる
  （ダブル配線なら SOL5 = 出力 0（出力 1 は空き）、SOL6 = 出力 2・3）。
- SI ユニットの通信ポート `IN`（`OUT` は渡り配線）を PLC の通信ポート（KV-X の `PORT3` など、プロトコルが同じもの）へケーブル（`"wireType": "CABLE"`）でつなぐ。
  電源コネクタ `PWR` には電源ケーブル `smc.ex500-ap050-s` の `CN` をケーブルでつなぎ、芯線（`BN`・`WH`・`BU`・`BK`）を DC24V 電源へ電線でつなぐ
  （EtherCAT・PROFINET は BN = 電磁弁用 +24V、WH = 電磁弁用 0V、BU = 制御用 +24V、BK = 制御用 0V）。

## settings（図面の設定）

| キー | 説明 |
|---|---|
| `requiredPL` | 安全機能に要求するパフォーマンスレベル（ISO 13849-1。`"a"`〜`"e"`）。これを下回る安全機器を警告する |
| `title`, `author`, `revision` | 図面名・作成者・版（印刷の図面枠に入る） |
| `tubeRoll` | 部品表のチューブの巻の長さ（`20` か `100`[m]）。省略時は 20m 巻。配線言語では `tubeRoll 100` |
| `operation` | 運転の工程（同時に使う機器の組）の配列。`{ "name": "搬送", "seconds": 10, "off": ["M2"] }` のように、工程の名前・時間[秒]・その工程で止まっている機器 ID を書く（書いていない機器は動いているとみなす）。遮断器ごとに工程ごとの電流の合計を定格と比べる（`breaker-capacity`）。省略時はすべての機器を同時に使うとみなす。配線言語では `operation "搬送" 10s off M2` |
| `expect` | 動きの期待（設計の意図）の配列。`{ "name": "運転と停止", "steps": [{ "do": ["PB2"], "see": { "MC1": "on", "M1": "on" } }, { "do": ["PB1"], "see": { "MC1": "off" } }] }` のように、名前と、行（`steps`）を書く。`do` は操作（`"PB2"` 押して離す・タイマーは時間がたつ、`"+EMG1"` / `"-EMG1"` 動作させたまま / 戻す、`"COS1=2"` 切り換えスイッチの位置。空の配列なら操作なし）、`see` は、そのあとの状態（名前 → `"on"`・`"off"`、6 本出しの電動機は `"star"`・`"delta"`、三相の電動機は回る向き `"forward"`・`"reverse"` も）。期待ごとに何も操作していない状態から始め、`steps` は前の行の続きとして動かす。配線チェックが同じ操作をして確かめ、合わなければ `expect-failed`、名前が図面になければ `expect-invalid`、機器はあるがまだ電線をつないでいなければ `expect-unwired`（どれもエラー。場所は `settings.expect[0].steps[1]` のように示す）。配線言語では `expect "運転と停止" { PB2 => MC1 on, M1 on }`（[wiring-language.md](wiring-language.md) の「動きの期待」） |

`requiredPL`・`tubeRoll`・`operation`・`expect` の値・形の誤りは `invalid-setting`、`off` の宣言していない機器は警告。`do` は空白で区切った 1 つの文字列（`"PB2 PB1"`）、状態は `true` / `false` でも読む。

## wires（電線）

| キー | 必須 | 説明 |
|---|---|---|
| `from`, `to` | ○ | 接続する端子 `{ "device": 機器名, "terminal": 端子ID }`。`"ELB1.1"` のような文字列でもよい。端子 ID のほか、配線言語と同じ端子の別名（`"MC1.L1"`、入出力番号 `"IN1.R000"`・`"PLC1.R000"` など）でも書ける（読み込むと正式な端子 ID になる） |
| `id` |  | 電線ID（例: `W1`）。省略・重複時は自動採番 |
| `wireNo` |  | 線番 |
| `color` |  | 電線色ID（`src/data/wires.ts` の `WIRE_COLORS`）。既定は黒（`black`） |
| `sizeSq` |  | 太さ（公称断面積 mm²）。既定は 2 |
| `wireType` |  | 電線の種類ID（`src/data/wires.ts` の `WIRE_TYPES`）。既定は KIV。**省いてよい**: 種類は両端の端子の役割から決まる（下の注） |
| `bend` |  | 配線の曲がり位置の調整量[px]。ユーザーが手で調整した場合のみ |
| `route` |  | 手で曲げた経路（両端の端子から少し出た点どうしの間の頂点 `[{ "x", "y" }, …]`）。ユーザーが手で曲げた場合のみ |
| `fromTermination`, `toTermination` |  | 電線の端末処理（`"ferrule"` フェルール / `"ring"` 丸形圧着端子 / `"fork"` Y 形圧着端子 / `"bare"` むき線）。端子の受け入れる方式と合わなければ警告し、フェルール・圧着端子は部品表に数える |
| `cable` |  | 変換ケーブルの種類（ケーブルのとき。下の「ケーブル」を参照） |
| `fromSide`, `toSide` |  | 端子から電線を出す向き（`"top"` / `"bottom"` / `"left"` / `"right"`）。省略時は自動（端子の向き。相手がリンクなら左右はリンクのある側） |

電線に向きはない（`from` と `to` を入れ替えても同じ）。1つの端子に複数の電線をつないでもよい（渡り配線）。

電線の種類は、両端の端子の役割から決まる（配線言語と同じ）。コネクタどうしはケーブル（`"CABLE"`）、エアのポートどうしはチューブ、
それ以外の電気の端子どうしは電線になる。`wireType` を省けばそのまま決まり、電気の端子どうしに `"CABLE"` やチューブの種類を書いた場合は既定の電線（KIV）に直す。

入出力番号（PLC のコネクタのピンの表示名。`R000`・`COM0` など）で書いた端子は、そのコネクタにケーブルでつないだ変換端子台の、
そのピンと導通するネジ端子になる（変換端子台がなければエラー）。ピンと番号の対応は `npm run cnk -- terminals keyence.kv-c32xc.input` などで見られる。

### ケーブル（コネクタ間の接続）

MIL コネクタや LAN ポートなど、`role: 'connector'` の端子どうしはケーブルでつなぐ。ケーブルも `wires` の1要素として書く
（`wireType` は `"CABLE"`。省けば端子から決まる。`color` / `sizeSq` は使わない。`wireNo` はケーブル名として表示される）。

```json
{ "from": { "device": "IN1", "terminal": "CN1" }, "to": { "device": "TB2", "terminal": "CN" }, "wireType": "CABLE", "wireNo": "CBL1" }
```

- 同じ種類（`connector.kind`）のコネクタどうしだけをつなげる。変換ケーブルがある組み合わせ（三菱 FCN40 と MIL40 など、機器定義の `connector.mates`）もつなげる。
- 通信ポートは、両端に共通の通信方式（`connector.protocols`。Ethernet と EtherCAT など）がないと警告する。
- ケーブルでつなぐと、両端の同じ番号のピンどうしが導通する（例: PLC 側 `CN1#1` ↔ 変換端子台側 `CN#1`）。
- 製品によってピンの対応が違う変換ケーブル（三菱 FCN40 ⇔ MIL40）は、`"cable"` にケーブルの種類 ID（`src/data/cables.ts`）を書く:
  `"misumi.pthas-f40-m40"`（三菱 B20 → MIL 1、同じ番号）/ `"toyogiken.kb40n-4f1h"`（三菱 B20 → MIL 40、41 − 番号）。
  省略時は、コネクタの `defaultCable`（東洋技研の三菱用 MIL 40 極端子台は KB40N-4F1H）、なければ同じ番号。種類の決まったケーブルは部品表に載る。
- MIL ケーブルは、コネクタ付近で色付きの芯線が広がり黒いシースにまとまる多芯ケーブルとして描画される。M8 / M12 の丸形コネクタは灰色のセンサーケーブルとして描画される。

### チューブ（エア配管）

エアのポート（端子の役割が `air`）どうしは、チューブでつなぐ。チューブも `wires` に電線と同じ形で書き、次の項目を使う。

| キー | 説明 |
|---|---|
| `wireType` | チューブの種類ID。`TU`（ポリウレタンチューブ、最高使用圧力 0.8MPa）・`T`（ナイロンチューブ、1.0MPa） |
| `tubeOD` | チューブの外径[mm]（4 / 6 / 8 / 10 / 12）。ポートの適合チューブ外径と違えば警告する |
| `color` | チューブの色ID（`blue`・`black`・`white`・`clear`・`red`・`yellow`・`green`・`orange`） |
| `sizeSq` | 使わない（0） |
| `wireNo` | 配管番号（任意） |

```json
{ "from": { "device": "SOL1", "terminal": "A" }, "to": { "device": "CY1", "terminal": "HEAD" }, "wireType": "TU", "tubeOD": 6, "color": "blue", "sizeSq": 0 }
```

- エアのポートどうしを `wireType` や `tubeOD` を省いて書いた場合は、読み込み時にポリウレタンチューブ・ポートの適合外径に補う。
- エアのポートと電気の端子をつなぐと誤りとして指摘する。
- おねじのポート（サイレンサ `smc.an` の `IN`、エルボ形スピードコントローラの `CYL`）を相手のポートにつないだものは、チューブではなく直結（ねじ込み）として扱う。書き方はチューブと同じ（`wireType` は `TU` のままでよい）。部品表・線番表ではチューブに数えず、ねじの大きさが合わなければ指摘する。
- 部品表のチューブは、種類・外径・色ごとに 1 巻（`settings.tubeRoll`。省略時は 20m 巻。例: `TU0604BU-20`）として載り、図面上の本数を仕様に書く。ねじのポートにつないだチューブの端には、ワンタッチ管継手（例: `KQ2H06-01AS`）が載る。
- 別のシートへは、エアのリンク（`generic.air-link`、端子 `T`）を両方のシートに置き、同じ名前にしてチューブでつなぐ。電線のリンクとは名前の空間が別。
- チェックでは、エア源（`generic.air-source` など）の供給圧力から、レギュレータの設定圧力・電磁弁の切り換えを通って各ポートの圧力を求め、使用圧力範囲・チューブの最高使用圧力・未接続のポート・エアの届かない機器・排気ポートへの給気を指摘する。
- 真空のポート（エジェクタの `V`、吸着パッド、真空用圧力スイッチ）どうしもチューブでつなぐ。真空は圧力の計算の対象外で、真空の配管の途中の継手はエアが届かなくても指摘しない。
- スピードコントローラは、記号の `in` → `out` が自由流れ。インライン形（`smc.as-f.inline`）はメータアウトなら `IN` を電磁弁側、`OUT` をシリンダ側につなぐ。エルボ形は `CYL`（おねじ）をシリンダのポートに、`TUBE` を電磁弁側につなぐ（`smc.as2201f` がメータアウト、`smc.as2211f` がメータイン）。
- シリンダ・エアチャック・ロータリテーブルのポートにエルボ形スピードコントローラを付けるだけなら、別の機器を置かず、アクチュエータの `params.speedController` を `"meter-out"`（メータアウト）か `"meter-in"`（メータイン）にする（既定は `"none"`）。
  型式はポートのねじと `params.fitting`（チューブ外径）で決まり、部品表に 1 ポート 1 個で載る。チューブはそのままポート（`HEAD`・`ROD` など）につなぐ。
  例: `{ "id": "CY1", "type": "smc.cm2", "x": 0, "y": 0, "params": { "bore": 25, "fitting": 6, "speedController": "meter-out" } }`（ヘッド側・ロッド側に AS2201F-01-06SA）
- シリンダなどアクチュエータ（分類 `actuator`）の 2 つの作業ポートは、同じ電磁弁の A・B に 1 本ずつつなぐ。2 つとも同じポートにつなぐと警告、別々の電磁弁（または片方だけ電磁弁）につなぐと注意を出す（スピードコントローラ・分岐継手など電磁弁でない機器は通り抜けてたどる）。

#### SMC のシリンダ・オートスイッチの端子

SMC のエアシリンダ（`smc.cj2`・`smc.cm2`・`smc.mb`・`smc.cq2`・`smc.mgp`）は、ポート `HEAD`（ヘッド側: 給気で前進）と `ROD`（ロッド側: 給気で後退）を持つ。
エアチャック `smc.mhz2` は `OPEN`・`CLOSE`、ロータリテーブル `smc.msq` は `A`・`B`。単動はエアを入れる側のポートだけになる。

オートスイッチは機器のパラメータ `switch`（`"M9N"`・`"M9P"`・`"M9B"` など）と `switchPos`（`"both"`・`"head"`・`"rod"`）で付け、リード線が同じ機器の端子になる。
`SW1` はヘッド側（後退端。エアチャックは開側、ロータリは A 側の回転端）、`SW2` はロッド側（前進端。閉側、B 側の回転端）を検出する。
端子IDは `SW1.BN`（茶 +V）・`SW1.BK`（黒 出力）・`SW1.BU`（青 0V）、2 線式は `SW1.BN`（茶 OUT+）・`SW1.BU`（青 OUT−）。
電線の `from` / `to` を文字列で書く場合は `"CY1.SW1.BK"`（最初の `.` までが機器名）。

```json
{ "id": "CY1", "type": "smc.cm2", "x": 0, "y": 0, "params": { "bore": 25, "stroke": 100, "switch": "M9N" } },
{ "from": "CY1.SW1.BK", "to": "IN1.0" }, { "from": "PSU1.+V1", "to": "CY1.SW1.BN" }, { "from": "PSU1.-V1", "to": "CY1.SW1.BU" }
```

## schematic（展開図の配置）

展開図を作ると、記号の配置が任意キー `schematic` に入る。接続は持たず（`devices` / `wires` から求める）、置いた位置だけを持つ。
詳しくは [schematic-dxf.md](schematic-dxf.md) の「図面 JSON への保存」。

```json
"schematic": {
  "settings": { "paper": "A3" },
  "sheets": [
    {
      "id": "D1",
      "name": "制御回路",
      "rails": { "supply": "PSU1.+V1", "common": "PSU1.-V1" },
      "items": [{ "element": "MC1:A1-A2", "x": 330, "y": 30 }]
    }
  ]
}
```

- `kind` のあるシートは内容を自動で作る: `"terminal"` 端子台接続図（`blocks` に端子台の機器名を書くとそれだけ）、`"io"` PLC の I/O 図（`plc`・`units`）、
  `"rack"` PLC のユニット構成図（`plc`）、`"bom"` 部品表、`"cover"` 表紙・図面目次、`"pneumatic"` 空圧回路図。
- 用紙は `settings.paper`（図面の既定）と、シートごとの `paper` で選ぶ: `"A4"`（297×210）/ `"A3"`（420×297。省略時）/ `"A2"`（594×420）/ `"A1"`（841×594）/ `"A0"`（1189×841）。どれも横置き・mm。
  図面枠・表題欄・行番号・自動配置・表のページ分けは用紙に合わせて広がる。
- 空圧回路図の `items` は、エディタで動かした記号のまとまりの位置: `{ "element": "CY1:pneumatic", "x": 250, "y": 60 }`
  （`機器名:pneumatic`。x・y は記号の外形の左上。マニホールドに装着した弁はマニホールドの機器名で動かす）。`items` にない機器は自動で置く。
- `element` は `機器名:キー`（コイル `A1-A2`、接点 `13-14`、遮断器などの極 `main`、PLC の入出力点はピン ID など）。座標は用紙上の mm（左上原点・下向き）。
- 生成AIに図面を渡すときは、`schematic` はそのまま残すか、削除してもよい（削除すると展開図の配置がなくなる）。

## 生成AIとのやりとり

AI に渡す文面は、既定では配線言語です（図面 JSON にもできます）。

1. 上のバーの「AI」から「AI に頼む…」を開き、頼むことを選んで、書き方を「図面 JSON」にしてコピーします（コマンドでは `npm run cnk -- prompt 図面.json --json`）。
2. ChatGPT や Claude に貼り付けます。
3. 返ってきた JSON を「AI」の「AI の返答を貼り付け…」で読み込みます（` ```json ` のコードブロックのままでよい）。誤りは行・桁つきで出るので、「指摘をコピー」で AI に返して直してもらえます。

JSON で返してもらう場合は、`schematic` はそのまま残すか、削除してもかまいません（削除すると展開図の配置がなくなります）。
