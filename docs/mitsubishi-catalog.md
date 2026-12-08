# 三菱電機 機器定義の一覧（PLC 以外）

`src/devices/catalog/mitsubishi-*.ts` のうち、PLC（MELSEC）以外の三菱電機の機器 — ブレーカー（ノーヒューズ遮断器・漏電遮断器・
サーキットプロテクタ）、開閉器（電磁接触器・電磁継電器・サーマルリレー）、インバーター — の一覧と、型式の選び方・出典・推定の内容をまとめる。
PLC は [mitsubishi-plc-catalog.md](mitsubishi-plc-catalog.md)、安全コントローラー MELSEC-WS とミラー接点の扱いは [safety-catalog.md](safety-catalog.md) を参照。

## 1. 一覧

### ブレーカー

| type | 型式 | 種類 | 外形（W×H mm） | 定格電流（パラメータ） | 端子 | 出典 |
|---|---|---|---|---|---|---|
| `mitsubishi.nf32-sv.2p` | NF32-SV 2P | ノーヒューズ遮断器 WS-V 汎用品 32AF | 50×130 | 3〜32A | 1/3・2/4 | [B1] p.22 |
| `mitsubishi.nf32-sv.3p` | NF32-SV 3P | 同上 | 75×130 | 3〜32A | 1/3/5・2/4/6 | [B1] p.22 |
| `mitsubishi.nf63-cv.2p` | NF63-CV 2P | ノーヒューズ遮断器 WS-V 経済品 50AF（60・63A は 60/63AF） | 50×130 | 3〜63A | 1/3・2/4 | [B1] p.22、[B2] p.18 |
| `mitsubishi.nf63-cv.3p` | NF63-CV 3P | 同上 | 75×130 | 3〜63A | 1/3/5・2/4/6 | [B1] p.22、[B2] p.18 |
| `mitsubishi.nf125-sv.3p` | NF125-SV 3P | ノーヒューズ遮断器 WS-V 汎用品 100AF（125A は 125AF） | 90×130 | 15〜125A | 1/3/5・2/4/6（M8） | [B1] p.26、[B2] p.21 |
| `mitsubishi.nv32-sv.3p` | NV32-SV 3P | 漏電遮断器 WS-V 汎用品 32AF | 75×130 | 5〜32A、感度 15/30/100・200・500mA | 1/3/5・2/4/6 | [B1] p.24 |
| `mitsubishi.nv63-cv.3p` | NV63-CV 3P | 漏電遮断器 WS-V 経済品 50AF | 75×130 | 5〜63A、感度 30 / 100・200・500mA 切換 | 1/3/5・2/4/6 | [B1] p.24、[B2] p.28 |
| `mitsubishi.nv125-sv.3p` | NV125-SV 3P | 漏電遮断器 WS-V 汎用品 100AF（125A は 125AF）。主幹用 | 90×130 | 15〜125A、感度 30 / 100・200・500mA 切換 | 1/3/5・2/4/6（M8） | [B5]、NF125-SV と同じ外形 [B1] p.26 |
| `mitsubishi.nf250-sv.3p` | NF250-SV 3P | ノーヒューズ遮断器 WS-V 汎用品 225AF（250A は 250AF）。主幹用 | 105×165 | 125〜250A | 1/3/5・2/4/6。極間ピッチ 35mm・端子の位置は推定 | [B5] |
| `mitsubishi.nv250-sv.3p` | NV250-SV 3P | 漏電遮断器 WS-V 汎用品 225AF（250A は 250AF）。主幹用 | 105×165 | 125〜250A、感度 30 / 100・200・500mA 切換 | 1/3/5・2/4/6。極間ピッチ 35mm・端子の位置は推定 | [B5] |
| `mitsubishi.nf30-fa.2p` | NF30-FA 2P | 制御盤用ノーヒューズ遮断器（FA シリーズ）30AF、AC/DC 共用 | 40×72 | 5〜30A | 1/3・2/4（推定） | [B3] p.7・p.11 |
| `mitsubishi.nf30-fa.3p` | NF30-FA 3P | 同上 | 60×72 | 5〜30A | 1/3/5・2/4/6 | [B3] p.3・p.7・p.11 |
| `mitsubishi.nv30-fa.2p` | NV30-FA 2P | 制御盤用漏電遮断器（FA シリーズ）30AF、1φ2W | 40×72 | 5〜30A、感度 15/30mA | 1/3・2/4（推定） | [B3] p.7・p.11 |
| `mitsubishi.nv30-fa.3p` | NV30-FA 3P | 同上、3φ3W・1φ2W・1φ3W | 60×72 | 5〜30A、感度 15/30mA | 1/3/5・2/4/6 | [B3] p.7・p.11 |
| `mitsubishi.cp30-ba.1p` | CP30-BA 1P | サーキットプロテクタ（AC/DC） | 17.5×73 | 0.1〜30A、動作特性 I/M/S/F | 1・2 | [B4] p.4・p.8 |
| `mitsubishi.cp30-ba.2p` | CP30-BA 2P | 同上（AC/DC） | 35×73 | 同上 | 1/3・2/4 | [B4] p.4・p.8 |
| `mitsubishi.cp30-ba.3p` | CP30-BA 3P | 同上（AC 専用） | 52.5×73 | 同上 | 1/3/5・2/4/6（推定） | [B4] p.4・p.8 |

### 開閉器

| type | 型式 | 種類 | 外形（W×H mm） | 端子 | 出典 |
|---|---|---|---|---|---|
| `mitsubishi.s-t10.ac200v` | S-T10 AC200V 1a | 電磁接触器（AC-3 11A） | 36×75 | 1/L1 3/L2 5/L3 13NO / 2/T1 4/T2 6/T3 14NO、A1・A2 | [K1] |
| `mitsubishi.s-t12.ac200v` | S-T12 AC200V 1a1b | 電磁接触器（AC-3 13A）。21-22 はミラー接点 | 44×75 | 13NO 1/L1 3/L2 5/L3 21NC / 14NO 2/T1 4/T2 6/T3 22NC、A2・A1 | [K1] p.18・p.57 |
| `mitsubishi.s-t20.ac200v` | S-T20 AC200V 1a1b | 電磁接触器（AC-3 18A）。S-T12 と同じ外形 | 44×75 | S-T12 と同じ | [K1] p.18・p.57 |
| `mitsubishi.s-t21.ac200v` | S-T21 AC200V 2a2b | 電磁接触器（AC-3 25A） | 63×81 | 主回路は中央、補助は左 13・21 / 22・14、右 43・31 / 32・44 | [K1] p.18・p.58 |
| `mitsubishi.s-t25.ac200v` | S-T25 AC200V 2a2b | 電磁接触器（AC-3 30A）。S-T21 と同じ外形 | 63×81 | S-T21 と同じ | [K1] p.19・p.58 |
| `mitsubishi.s-t32.ac200v` | S-T32 AC200V | 電磁接触器（AC-3 32A）。補助接点は標準でなし。前面の補助接点ユニット UT-AX2 1a1b・UT-AX4 2a2b をパラメータで選べる | 43×81 | 1/L1 3/L2 5/L3 / 2/T1 4/T2 6/T3、A2・A1。ユニットは 53-54・61-62（・71-72・83-84） | [K1] p.19・p.59、[K3] |
| `mitsubishi.s-t35.ac200v` | S-T35 AC200V 2a2b | 電磁接触器 中容量（AC-3 220V 35A、コイル保持 10VA）。補助接点の端子番号・位置は推定 | 75×89 | S-T21 と同じ端子 ID（主回路は中央、補助は左 13・21 / 22・14、右 43・31 / 32・44） | [K4]・[K5] |
| `mitsubishi.s-t50.ac200v` | S-T50 AC200V 2a2b | 電磁接触器 中容量（AC-3 220V 50A）。外形・コイル保持は S-T35 と同じとした推定 | 75×89 | 同上 | [K4]・[K5] |
| `mitsubishi.s-t65.ac200v` | S-T65 AC200V 2a2b | 電磁接触器 中容量（AC-3 220V 65A）。コイル保持 14VA は推定 | 88×106 | 同上 | [K4]・[K5] |
| `mitsubishi.s-t80.ac200v` | S-T80 AC200V 2a2b | 電磁接触器 中容量（AC-3 220V 80A）。コイル保持 14VA は推定 | 88×106 | 同上 | [K4]・[K5] |
| `mitsubishi.s-t100.ac200v` | S-T100 AC200V 2a2b | 電磁接触器 中容量（AC-3 220V 100A）。外形は S-T80 と同じとした推定、コイル保持 18VA も推定 | 88×106 | 同上 | [K4] |
| `mitsubishi.mso-t10.ac200v` | MSO-T10 AC200V | 電磁開閉器（盤組込用）= S-T10（1a）+ TH-T18 | 45×127（絵） | S-T10 の一次側・コイル・補助、TH-T18 の二次側・95-96・97-98 | [K1]、[K5] |
| `mitsubishi.mso-t20.ac200v` | MSO-T20 AC200V | 電磁開閉器 = S-T20（1a1b）+ TH-T18 | 53×129（絵） | 同上（S-T20 + TH-T18） | [K1]、[K5] |
| `mitsubishi.mso-t21.ac200v` | MSO-T21 AC200V | 電磁開閉器 = S-T21（2a2b）+ TH-T25。TH-T25 の補助接点の位置は推定 | 75×118（絵。実機 63×128） | 同上（S-T21 + TH-T25） | [K1]、[K5] |
| `mitsubishi.mso-t25.ac200v` | MSO-T25 AC200V | 電磁開閉器 = S-T25（2a2b）+ TH-T25。TH-T25 の補助接点の位置は推定 | 75×118（絵） | 同上（S-T25 + TH-T25） | [K1]、[K5] |
| `mitsubishi.sd-t12.dc24v` | SD-T12 DC24V 1a1b | 直流操作形電磁接触器 | 44×75 | S-T12 と同じ、A1(+)・A2(−) | [K1]（safety-catalog.md） |
| `mitsubishi.sd-t20.dc24v` | SD-T20 DC24V 1a1b | 直流操作形電磁接触器（AC-3 18A、コイル 2.2W） | 44×75 | S-T20 と同じ、A1(+)・A2(−) | [K1] p.20・p.23・p.63 |
| `mitsubishi.sd-t21.dc24v` | SD-T21 DC24V 2a2b | 直流操作形電磁接触器 | 63×81 | S-T21 と同じ、A1(+)・A2(−) | [K1]（safety-catalog.md） |
| `mitsubishi.sr-t5.5a.ac200v` | SR-T5 AC200V 5a | 電磁継電器（コンタクタリレー） | 44×75 | 13 23 33 43 53 / 14 24 34 44 54 | [K1] p.34・p.35・p.69 |
| `mitsubishi.sr-t5.4a1b.ac200v` | SR-T5 AC200V 4a1b | 同上 | 44×75 | 13 23 33 43 51 / 14 24 34 44 52 | 同上 |
| `mitsubishi.sr-t5.3a2b.ac200v` | SR-T5 AC200V 3a2b | 同上 | 44×75 | 11 23 33 43 51 / 12 24 34 44 52 | 同上 |
| `mitsubishi.srd-t5.4a1b.dc24v` | SRD-T5 DC24V 4a1b | 直流操作形電磁継電器（コイル 2.2W） | 44×75 | SR-T5 4a1b と同じ、A1(+)・A2(−) | [K1] p.23・p.34・p.69 |
| `mitsubishi.th-t18` | TH-T18 | サーマルリレー（S-T10/T12/T20 用、ヒーター 0.12〜15A） | 45×55 | 上部ピン 1/L1 3/L2 5/L3、下 2/T1 4/T2 6/T3、95-96(b)・97-98(a) | [K1] p.70 |
| `mitsubishi.th-t25` | TH-T25 | サーマルリレー（S-T21/T25 用、ヒーター 0.24〜22A） | 63×53 | 上 1/L1 3/L2 5/L3、下 2/T1 4/T2 6/T3、96・95 / 98・97 | [K1] p.33・p.70 |
| `mitsubishi.th-t50` | TH-T50 | サーマルリレー（S-T50 用、ヒーター 29・35・42A） | 75×60（推定） | TH-T25 と同じ並び | 機種一覧（呼びの範囲・組み合わせる電磁接触器）。ほかは推定 |
| `mitsubishi.th-t65` | TH-T65 | サーマルリレー（S-T65/T80 用、ヒーター 15〜54A） | 88×66（推定） | 同上 | 同上 |
| `mitsubishi.th-t100` | TH-T100 | サーマルリレー（S-T100 用、ヒーター 67・82A） | 100×72（推定） | 同上 | 同上 |

### インバーター

| type | 型式 | 種類 | 外形（W×H mm） | 端子 | 出典 |
|---|---|---|---|---|---|
| `mitsubishi.fr-e820-0.75k` | FR-E820-0.75K-1 | FR-E800 標準品 三相 200V 0.75kW（FM 出力タイプ） | 68×128 | 主回路 R/L1 S/L2 T/L3 U V W・N/- P1 P/+ PR・接地、制御回路 25 点 | [V1] 2.4・2.5・2.6・4.4 |

## 2. 型式の選び方

- **WS-V の 50A フレーム（NF63-CV / NV63-CV）**: 制御盤の主幹で最もよく使う経済品。外形・端子位置は NF32-SV / NV32-SV と同じ（[B1] の同じ外形図に載っている）ので、
  見た目は共通部品 `buildWsvBreaker`（`src/devices/mitsubishi/wsv-breaker.ts`）で NF32-SV と同じ描き方にした。
- **NF125-SV 3P**: 容量の大きい盤の主幹用。極間ピッチ 30mm・W90。主端子は M8 ねじ。
- **FA 用の小形のブレーカー**: 三菱電機の「制御盤用遮断器 FA シリーズ」（NF30-FA / NV30-FA）を選んだ。高さ 72mm と WS-V の半分ほどで、IEC 35mm レールに付き、
  制御盤内の制御電源・DC24V 回路の主幹・分岐に使う。NF30-FA は AC/DC 共用（DC65V 1.5kA）、NV30-FA は AC100〜200V の漏電遮断器。
  共通部品 `buildFaBreaker`（`src/devices/mitsubishi/fa-breaker.ts`）。同じ外形の 50A フレーム（NF50-FA / NV50-FA）と海外規格品（-FAU）は未収録。
- **サーキットプロテクタ**: CP30-BA の 3 極品を追加（AC 専用）。
- **電磁接触器**: 盤でよく使う T20・T21・T25・T32 フレームを追加（AC200V コイル）。T20 は T12 と、T25 は T21 と外形・端子配列が同じなので、
  `buildMsT20Frame`（`mitsubishi-s-t20.ts`）・`buildMsT21Frame`（`mitsubishi-s-t21.ts`）で作る。直流操作品は SD-T20 DC24V を追加（SD-T12・SD-T21 は収録済み）。
  共通の描画部品・コイルの受電条件は `src/devices/mitsubishi/ms-t.ts`。
  直流操作形（SD-T12・SD-T20・SD-T21、SRD-T5）は、コイルのサージ吸収素子を内蔵するものとして扱う（`coilSurgeSuppressed: true`。外付けのサージキラーがなくても注意 `surge-missing` を出さない）。
  これは「PLC のトランジスタ出力で直接駆動できる」という資料の記述からの推定で、内蔵と明記した箇所は確かめられていない（機器定義の `estimated` に書いてある）。
- **補助継電器**: 電磁継電器 SR-T5 の 3 種類の接点配列（5a / 4a1b / 3a2b）と、PLC のトランジスタ出力で直接駆動できる直流操作形 SRD-T5 4a1b DC24V。
  接点配列で端子番号が変わる（a 接点 13-14 と b 接点 11-12 など）ので、配列ごとに別の type にした（`buildSrT5`）。
- **サーマルリレー**: S-T21 / S-T25 と組み合わせる TH-T25 を追加。
- **インバーター**: 小形の汎用インバーターの代表として FR-E800 の三相 200V 0.75kW 標準品（国内向けの FM 出力タイプ -1）。
- **主幹の大容量の遮断器**: 100A を超える盤の主幹として NV125-SV（NF125-SV と同じ外形）、225A フレームの NF250-SV・NV250-SV。
  `buildWsvBreaker` に外形の高さ（`heightMm`）を足し、高さ 165mm の外形では前面（ハンドル・銘板）を上下の中央へずらして描く。
- **中容量の電磁接触器**: S-T35・S-T50・S-T65・S-T80・S-T100（補助接点 2a2b 標準）。共通部品 `buildMsTMid`（`src/devices/mitsubishi/ms-t-mid.ts`）。
  端子 ID は S-T21 と同じなので、「電磁接触器」のファミリーで機種を変えても電線はつながったまま。
- **補助接点ユニット**: S-T32（補助接点なし）に前面の UT-AX2（1a1b）・UT-AX4（2a2b）をパラメータ「補助接点ユニット」で付けられる。
  ユニットの接点は S-T32 のコイルで動く接点として表し（自己保持・インタロックに使える）、部品表にはユニットを付属品（`accessories`）として別の行で載せる。
- **電磁開閉器 MSO-T**: MSO-T10・T20・T21・T25（盤組込用）。収録済みの電磁接触器とサーマルリレーの定義を組み合わせる共通部品 `buildMsoT`
  （`src/devices/mitsubishi/mso-t.ts`）で作る。「電磁接触器」のファミリーに入れ、観点「サーマルリレー」（付き／なし）で選ぶ。

## 3. 電気的な表現

- **ブレーカー**: 各極を `{ from: 一次側, to: 二次側, directed: true, protects: true }`、`protectionCurrent: { param: 'ratedCurrent' }`。
  定格電流（と漏電遮断器の定格感度電流、サーキットプロテクタの動作特性）はパラメータで選び、銘板の表示に反映する。漏電遮断器は `schematic: { earthLeakage: true }`。
- **電磁接触器**: 主接点は `line` → `load` の `switch: 'NO'`（`ratedCurrent` は AC-3 AC220〜240V の定格使用電流）、補助 a 接点は `switch: 'NO'`、
  補助 b 接点は `switch: 'NC'` + `linked: 'mirror'`（MS-T シリーズの b 接点はミラー接点。[K2]）。
  交流操作コイルは AC200V 品の定格 200〜240V（[K1] p.8 のコイル呼び）、`distinctGroups: [['A1', 'A2']]`。
  直流操作コイルは DC24V の 85〜110%（20.4〜26.4V）で、A1 が +・A2 が −（[K1] p.23 の注記）。
  `loadCurrent` はコイルの保持電流（AC は保持 VA ÷ 200V、DC は消費電力 ÷ 24V）。
- **電磁継電器 SR-T5**: 接点は `signal` + `switch: 'NO'` / `'NC'`（強制ガイドの指定はしていない）。接点定格は AC-15 AC240V 3A・DC-13 DC24V 3A。
- **サーマルリレー**: 主回路は `protects: true`（`protectionCurrent` はヒーター呼び）、95-96 は `switch: 'NC'`、97-98 は `switch: 'NO'`。
- **電磁開閉器 MSO-T**: 主回路は 1/L1 → 2/T1 などを「主接点とヒーターの直列」1 本の経路（`switch: 'NO'` + `protects: true`、`ratedCurrent` は接触器の AC-3、
  `protectionCurrent` はヒーター呼び）で表す。展開図では主接点の記号になり、熱動素子の記号は出ない。サーマルリレーの 95-96・97-98 は接触器の補助接点と同じく、
  機器が動作した状態（コイルに通電）で切り換わる接点として扱う（短絡の状態検査の上の簡略化）。
- **インバーター**（category は `load`）:
  - R/L1・S/L2・T/L3 は `input`（AC170〜264V、`distinctGroups`）、`loadCurrent` は定格入力電流 7.0A（DC リアクトルなし・ND）。
  - U・V・W は `supply`（AC200V、R/S/T、`limitCurrent` は定格出力電流 5.0A）。モーターの端子をつなぐと電源が届くとみなす。
  - STF・STR・RH・RM・RL・MRS・RES は無電圧接点入力（`signal: { dir: 'in', kind: 'dry' }`。出荷時のシンクロジック）。PC は DC24V（0.1A）の `supply` `+`、SD は `-`。
  - RUN・FU・SO はオープンコレクタ（NPN）出力で、`{ from: 出力, to: SE / SOC, switch: 'output', ratedCurrent: 0.1 }`。
  - A-B-C は異常出力の切換接点（C-A が a 接点、C-B が b 接点。AC240V 2A）。
  - 10 は周波数設定用電源（DC5V 10mA）の `supply`、2 はアナログ電圧入力、4 はアナログ電流入力、5 はその共通（`signal`）。
  - S1・S2（安全停止入力）は通常の `signal`（安全入力の `function` は付けていない）。P1・P/+・PR・N/- は `signal`（任意）。

## 4. 推定を含む機器

| type | 推定の内容 |
|---|---|
| `mitsubishi.nf30-fa.2p` / `mitsubishi.nv30-fa.2p` | 2 極品の端子記号（1/3・2/4）。3 極品の写真（[B3] p.3 の NF50-FAU、上 1・3・5、下 2・4・6）から推定 |
| `mitsubishi.cp30-ba.3p` | 端子記号（1/3/5・2/4/6）。収録済みの 1P（1・2）・2P（1/3・2/4）の定義にそろえた |
| `mitsubishi.th-t25` | 補助接点 98・97 の位置（96・95 の下側）。外形図の引出線から推定 |
| `mitsubishi.th-t50` / `mitsubishi.th-t65` / `mitsubishi.th-t100` | 呼びごとの整定電流範囲（同じ呼びの TH-T25・TH-N シリーズと同じ値とした）、外形、主回路端子・補助接点の位置。絵は TH-T25 を枠の大きさに合わせて伸ばしたもの（定義は `src/devices/mitsubishi/th-t.ts` の `buildThT`）。メーカーの資料は、この版では確かめていない |
| `mitsubishi.nf250-sv.3p` / `mitsubishi.nv250-sv.3p` | 極間ピッチ 35mm と主端子ネジの位置（上下の端から 9mm）。外形 W105×H165 は販売店の仕様表 |
| `mitsubishi.s-t35.ac200v` | 補助接点の端子番号（13-14・21-22・31-32・43-44）と位置、主回路・コイル端子の位置。外形・2a2b・コイル保持 10VA は販売店の仕様表 |
| `mitsubishi.s-t50.ac200v` | 外形（S-T35 と同じ 75×89 とした）、コイル保持 10VA、補助接点の端子番号と位置 |
| `mitsubishi.s-t65.ac200v` / `mitsubishi.s-t80.ac200v` | コイル保持 14VA、補助接点の端子番号と位置。外形 88×106・2a2b は販売店の仕様表 |
| `mitsubishi.s-t100.ac200v` | 外形（S-T80 と同じとした）、コイル保持 18VA、補助接点の端子番号と位置 |
| `mitsubishi.mso-t21.ac200v` / `mitsubishi.mso-t25.ac200v` | TH-T25 の補助接点 98・97 の位置（TH-T25 と同じ） |
| `mitsubishi.fr-e820-0.75k` | 制御回路端子の位置。実機はカバー内のばね式端子台（[V1] 2.6.5）だが、図面で配線しやすいよう左右の縁に並べた。SD は 3 か所を 2 つ（SD・SD2）にまとめた |

補助接点ユニット UT-AX2・UT-AX4 の端子番号（a 接点 53-54・83-84、b 接点 61-62・71-72）は資料で確かめられず推定
（S-T32 の端子の説明と部品表の付属品に推定と出る。ユニットを付けないときの S-T32 は推定を含まない）。

外形・端子の位置は外形図から 1mm = 2px で読み取った（読み取りの誤差は ±1px 程度）。

## 5. 表せなかったもの・収録しなかったもの

- **補助接点ユニット UT-AX2 / UT-AX4 / UT-AX11**（電磁接触器・電磁継電器の前面・側面に付ける）: 接点の開閉が取り付けた接触器のコイルに連動するので、
  単独の機器ではなく接触器のパラメータとして付ける。今は補助接点が標準で付かない S-T32 だけに付けられる（S-T10〜S-T50 の他の機種・UT-AX11 は未対応）。
- **コイル電圧の違い**（AC24V・AC100V・AC400V、DC12V・DC100V など）: type に AC200V / DC24V を含めた。`loadCurrent` がパラメータの関数にできないため、
  コイル電圧をパラメータにするとコイル電流を正しく書けない。必要な電圧は `buildMsT20Frame` などで type を増やせる。
- **NV32-SV 2P**: WS-V の NV32-SV は 3 極品だけ（単相 2 線も 3 極品で使う。[B2] p.30）なので作っていない。NV63-CV の 2 極品（1φ2W）は外形図を確認できず未収録。
- **可逆形（S-2×T□）**: 接触器を 2 台置いて表す。機械的インタロック（UT-ML）は表せない。開放形電磁開閉器は MSO-T10〜T25 を収録した（T35 以上は未収録）。
- **サーマルリレーと接触器の直結**: TH-T18 / TH-T25 を接触器の二次側に直結する場合も、図面では電線でつなぐ。
- **インバーターの機能**: 入力端子の機能の割付け（Pr.178〜）、シンク/ソースの切換、電圧/電流入力の切換スイッチ、安全停止（STO）の 2 チャンネル入力の安全チェックは表していない。

## 6. 出典

- [B1] ノーヒューズ遮断器・漏電遮断器 WS-V シリーズ 新旧比較資料 Y-0694 https://dl.mitsubishielectric.co.jp/dl/fa/document/catalog/lvcb/yn-c-0694/y06940911.pdf
  （p.22 NF32-SV / NF63-CV / NF63-SV / NF63-HV、p.24 NV32-SV / NV63-CV、p.26 NF125-CV / NF125-SV / NF125-HV の外形寸法図）
- [B2] General Catalog Molded Case Circuit Breakers and Earth Leakage Circuit Breakers Y-0720 https://www.mitsubishielectric.com.au/wp-content/uploads/2022/03/Brochure_y0720f2102.pdf
  （p.18 NF-C、p.20〜21 NF-S、p.28 NV-C、p.30 NV-S の仕様表）
- [B3] 三菱制御盤用遮断器 FA/FHU シリーズ Y-0660 https://dl.mitsubishielectric.co.jp/dl/fa/document/catalog/lvcb/yn-c-0660/y0660f2209.pdf
  （p.3 製品写真、p.7 仕様、p.11 外形寸法図）。NF30-FA 仕様ページ https://www.mitsubishielectric.co.jp/fa/products/faspec/detail.page?kisyu=%2Flvcb&formNm=NF-F_NF30-FA_1&category=ex&id=spec
- [B4] 三菱サーキットプロテクタ Y-0573 https://dl.mitsubishielectric.co.jp/dl/fa/document/catalog/lvcb/yn-c-0573/y0573k1603.pdf （p.4 仕様、p.8 外形図）
- [K1] MS-T シリーズ カタログ L(NA)02030ENG-K https://dl.mitsubishielectric.co.jp/dl/fa/document/catalog/lvsw/l02030/L(NA)02030ENG-K.pdf
  （p.8 コイル呼び、p.18〜20 仕様一覧、p.23 直流操作コイル、p.33 ヒーター呼び、p.34・35 電磁継電器、p.57〜59・p.63 接触器の外形図、p.69 電磁継電器の外形図、p.70 サーマルリレーの外形図）
- [B5] 三菱電機 FA 低圧遮断器の仕様ページ（NV125-SV・NF250-SV・NV250-SV）https://www.mitsubishielectric.co.jp/fa/products/faspec/detail.page?kisyu=/lvcb&formNm=NF-S_NF250-SV_5275&category=ex&id=spec
  と販売店の仕様表（外形 W×H×D: NV125-SV 90×130×90、NF250-SV・NV250-SV 105×165×92、定格電流・定格感度電流）
- [K3] UT-AX2 / UT-AX4 補助接点ユニット取扱要領書 https://www.mitsubishielectric.co.jp/fa/products/lvd/lvsw/support/QR/pdf/utax2utax4.pdf （接点構成。端子番号は確かめられなかった）
- [K4] 三菱電機 低圧開閉器 製品特長・形式一覧 https://www.mitsubishielectric.co.jp/fa/products/lvd/lvsw/pmerit/lvmc/lineup.html （AC-3 220V の定格使用電流の区分 35〜100A）、
  MS-T シリーズ中容量機種のお知らせ https://www.mitsubishielectric.co.jp/fa/document/sales/lvsw/108/108.pdf
- [K5] 販売店の仕様表（S-T35 75×89×91mm・2a2b・S-2×T35 のコイル 常時 10VA、S-T65・S-T80 88×106mm・2a2b、MSO-T21 63×128×82mm、MSO-T10 1a・MSO-T20 1a1b・MSO-T21/T25 2a2b）、
  MS-T 技術資料集 SH-020005（MSO-T の構成: T10・T20 は TH-T18、T21・T25 は TH-T25）
- [K2] MS-T 技術資料 L(NA)02031ENG（ミラー接点）https://dl.mitsubishielectric.co.jp/dl/fa/document/catalog/lvsw/l02031eng/L(NA)02031ENG-L_21B.pdf
- [V1] FR-E800 Instruction Manual (Connection) IB-0600865ENG-C https://eu-assets.contentstack.com/v3/assets/blt5412ff9af9aef77f/blt45e2f3922a086c8e/6172b59eb04cff6af9e6a2aa/6442e518-18ed-11eb-901c-b8ca3a62a094_ib0600865engc.pdf
  （2.4 端子接続図、2.5 主回路端子、2.6 制御回路端子、4.1 定格、4.4 外形寸法図）

## 7. 漏電リレー・零相変流器・電力計測ユニット

主回路の漏電を検出して知らせる漏電リレーと零相変流器（ZCT）、盤の電力を計る計測ユニットを追加した（issue #74・#79）。
メーカーのサイト（PDF）には届かなかったため、検索結果に引用された製品ページ・仕様ページ・取扱説明書の内容と販売店の仕様表で値を確かめた。

| type | 型式 | 種類 | 外形（W×H mm） | 端子 | 推定 | 出典 |
|---|---|---|---|---|---|---|
| `mitsubishi.nv-zba` | NV-ZBA（30mA 高速形 / 100・200・500mA 切換 時延形） | 漏電リレー（互換形・電気式自己保持）。内蔵接点 1c、AC100・200V 5A（cosφ=1）/ 2A（cosφ=0.4）、DC24V 5A | 52×75（絵） | 操作電源 1・2（100V）・3（200V）、ZCT 入力 Z1・Z2、接点 c・a・b | 推定: 外形と端子の並び、操作電源の端子（1-2 = AC100V、1-3 = AC200V）、接点の端子記号、消費電流（約 3VA） | [E1]・[E2]・[E3] |
| `mitsubishi.zt-b` | ZT15B・ZT30B・ZT40B・ZT60B・ZT80B・ZT100B（穴径をパラメータで選ぶ） | 零相変流器（ZCT） | 62×70（絵） | 貫通する主回路 1・3・5（電源側・K 側）→ 2・4・6、二次 k・l | 推定: 外形と二次端子 k・l の位置 | [E2]・[E4] |
| `mitsubishi.emu4-bd1-mb` | EMU4-BD1-MB | エネルギー計測ユニット（EcoMonitorLight 基本計測、MODBUS RTU）。単相 2 線・単相 3 線・三相 3 線 | 75×90 | 電圧 P1・P2・P3、補助電源 MA・MB、電流 1k・1L・3k・3L、485+・485−・SLD | 推定: 外形（EMU4-HD1-MB の値とした）、端子の並び、補助電源の消費（10VA） | [E5] |

### 電気的な表現

- **漏電リレー NV-ZBA**: 分類は遮断器（`breaker`）だが保護の経路（`protects`）は持たない（漏電リレーは遮断しない）。内蔵接点 1c を `c → a`（`NO`）・`c → b`（`NC`）、
  `ratedCurrent: 5` で表す。漏電で回路を切るには、b 接点を電磁接触器のコイル回路に入れるか、a 接点で遮断器の電圧引外し装置・警報を動かす（テストあり）。
  操作電源は 1（共通）と 2（AC100V）または 3（AC200V）の受電端子（`distinctGroups: [['1','2'],['1','3']]`）。200V の端子に AC100V をつなぐと `voltage-mismatch`。
  Z1・Z2 は信号の端子（電源の有無は見ない）。
- **零相変流器 ZT-B**: 貫通する主回路を、電源側 1・3・5 と負荷側 2・4・6 の端子の常時導通の経路で表す（実物には主回路の端子はない。図面では ZCT を通る電線を 2 本に分けて描く）。
  端子 ID を遮断器とそろえたので、「まとめてつなぐ」で遮断器の二次側 → ZCT → 電磁接触器の一次側が相を合わせてつながる（テストあり）。二次の k・l は信号の端子。
- **EMU4-BD1-MB**: 電圧入力 P1・P2・P3 は受電端子（AC90〜242V。110V・220V は直接つなげる）で、端子ごとの消費（`loadCurrent` 0.002A）を書き、補助電源 MA・MB（AC100〜240V、10VA）とは別の回路にした。
  P2 は単相 2 線で使わないので任意（`optional`）。電流入力は専用電流センサの二次をつなぐ信号の端子（5A の CT の二次は EMU-CT5-A を通す。CT と電流センサの組み合わせはチェックしない）。
  485+・485− は `port: 'RS485'`・`protocols: ['modbus-rtu']`。

### 出典

- [E1] 三菱電機 低圧遮断器 仕様から探す NV-ZBA https://www.mitsubishielectric.co.jp/fa/products/faspec/detail.page?kisyu=%2Flvcb&formNm=NV-ZB_NV-ZBA_5216&popup=1
  （制御電圧 100・200 切換、内蔵接点 1c、連続通電電流 5A、接点容量）
- [E2] 三菱電機 漏電リレー 製品特長・形式一覧 https://www.mitsubishielectric.co.jp/fa/products/lvd/lvcb/pmerit/elrly/index.html
  （ZBA シリーズは電気式自己保持形、ZCT と自由に組み合わせられる。穴径 15mm は ZT15B、30mm は ZT30B）
- [E3] 三菱電機 取扱いと保守（ノーヒューズ遮断器・漏電遮断器・漏電アラーム遮断器）Y-0388 https://dl.mitsubishielectric.co.jp/dl/fa/document/catalog/lvcb/yn-c-0388/y0388p1709.pdf
  （操作電圧 100V は 1-2、200V は 1-3 の端子へ。検索結果の抜粋による）。販売店の仕様表（NV-ZBA 30mA 高速形、100・200・500mA 切換 時延形、接点 1c、LED 表示）
- [E4] 零相変流器の結線の一般的な説明（ZCT の k を継電器の Z1、l を Z2 へ。逆にすると検出できない）
- [E5] 三菱電機 EMU4-BD1-MB / EMU4-HD1-MB 取扱説明書（詳細編）IB63771 https://dl.mitsubishielectric.com/dl/fa/document/manual/ems/ib63771/ib63771l.pdf
  （端子の名称 P1・P2・P3・MA・MB・1k・1L・3k・3L・485+・485−・SLD、相線式、110V・220V は直接つなげる、EMU4-HD1-MB の外形 75×90×75mm・補助電源 10VA）

## 8. 富士電機の開閉器・遮断器

三菱電機の機種と同じファミリー（電磁接触器・サーマルリレー・ノーヒューズブレーカー・漏電ブレーカー）に、富士電機の代表的な機種を加えた。
端子 ID は三菱電機の機種とそろえ（主回路 1/L1・3/L2・5/L3 → 2/T1・4/T2・6/T3、コイル A1・A2、補助接点 13-14・21-22、サーマル 95-96・97-98、遮断器 1・3・5 → 2・4・6）、
機種を変えても電線はつながったまま（テストあり）。共通部品は `src/devices/fuji/`（`parts.ts` 描画部品、`sc.ts` 電磁接触器 SC、`g-twin.ts` G-TWIN の遮断器）。

| type | 型式 | 種類 | 外形（W×H mm） | 端子 | 推定 | 出典 |
|---|---|---|---|---|---|---|
| `fuji.sc-05.ac200v` | SC-05 AC200V 1a1b | 電磁接触器（新SC・NEO SC、AC-3 200〜240V 13A・2.7kW） | 53×81 | 上段 A1・1/L1・3/L2・5/L3・13・21、下段 A2・2/T1・4/T2・6/T3・14・22 | 推定: 端子の並びと補助接点の番号、コイルの保持の消費（7VA） | [F1]・[F2] |
| `fuji.sc-4-0.ac200v` | SC-4-0 AC200V 1a1b | 電磁接触器（AC-3 200〜240V 18A・3.7kW） | 53×81 | SC-05 と同じ | 推定: 外形（同じ質量の SC-4-1 の 53×81mm とした）、コイルの保持の消費（SC-4-1 の 9VA）、端子の並び | [F3]・[F4] |
| `fuji.tk-e2` | TK-E2-600〜TK-E2-5400 | サーマルリレー（調整範囲 4〜54A をパラメータで選ぶ） | 45×66（絵） | 上部ピン 1/L1・3/L2・5/L3、下 2/T1・4/T2・6/T3、95-96(b)・97-98(a) | 推定: 外形と端子の位置（TH-T18 と同じ並び） | [F5] |
| `fuji.bw32aag.3p` | BW32AAG-3P | オートブレーカ（配線用遮断器）G-TWIN 32AF、3〜32A | 75×100 | 1・3・5 / 2・4・6（M5） | 推定: 極間ピッチ 25mm と主端子ネジの位置 | [F6] |
| `fuji.ew32aag.3p` | EW32AAG-3P | 漏電遮断器 G-TWIN 32AF、5〜32A、感度 15・30・100mA | 75×100 | 1・3・5 / 2・4・6 | 推定: 極間ピッチ 25mm と主端子ネジの位置 | [F6]・[F7] |

- **電磁接触器 SC**: 主接点は `switch: 'NO'`（`ratedCurrent` は AC-3 200〜240V の定格使用電流）、補助 13-14 は a 接点、21-22 は b 接点（ミラー接点かは確かめられず、`linked` は付けていない）。
  コイル AC200V 品の定格は 200〜220V（50Hz）/ 200〜240V（60Hz）なので受電の条件は AC200〜240V。`loadCurrent` はコイルの保持の消費 ÷ 200V。
- **サーマルリレー TK-E2**: 保護電流には調整範囲の上限（形式の末尾。TK-E2-1800 なら 18A）を使う。富士電機の資料では SC-E1〜SC-E2S と組み合わせる機種。
  国内の SC-05・SC-4-0 と組み合わせるサーマルリレー TR-0N/3・TR-5-1N/3 は 9 節。
- **G-TWIN の遮断器**: WS-V と同じく各極を `protects` の経路、`protectionCurrent` を定格電流、漏電遮断器は `schematic: { earthLeakage: true }`。型式は定格電流（と感度）を付けて組み立てる（`modelOf`）。

### 出典

- [F1] 販売店の仕様表（SC-05: AC-3 200〜240V 2.7kW・13A、380〜440V 4kW・9A、1a1b、幅 53mm・高さ 81mm）
- [F2] 富士電機 SC-05 新旧製品比較 https://www.fujielectric.co.jp/products/magnetic_contactor/sc/sc05/comparison_table.html （補助接点 1a1b、外形 53×81×80mm）
- [F3] 富士電機 SC-4-0 製品ページ https://www.fujielectric.co.jp/products/magnetic_contactor/sc/sc40/ （定格電流 AC-3 200〜240V 18A、3.7kW、補助接点 1NO/1NC）
- [F4] 販売店の仕様表（SC-4-1: 53×81×81mm、0.36kg、保持 200V 50Hz 9VA。SC-4-0: 0.36kg）
- [F5] AutomationDirect の富士電機 TK-E2 のカタログ https://cdn.automationdirect.com/static/specs/fujimcor.pdf （形式と調整範囲、組み合わせる接触器）
- [F6] 富士電機 BW32AAG-3P 新旧製品比較 https://www.fujielectric.co.jp/products/low_voltage_circuit_breaker/standard_line_protection/bw32aag3p/comparison_table01.html
  （外形 75×100×84mm）、販売店の仕様表（端子ねじ M5×14、定格電流）
- [F7] 富士電機 EW32AAG-3P□4B https://www.fujielectric.co.jp/products/low_voltage_circuit_breaker/standard_line_protection/ew32aag3p_4b/comparison_table01.html
  と販売店の仕様表（定格感度電流 15・30・100mA）

## 9. 富士電機のサーマルリレー・パナソニックの盤用ブレーカ・NF400-SW

収録済みの富士電機 SC-05・SC-4-0 と組み合わせるサーマルリレー、パナソニックの盤用ブレーカ、400A フレームの主幹を追加した（issue #74・#79）。
メーカーのサイトの PDF には届かなかったため、検索結果に引用された製品ページ・品番詳細と販売店の仕様表で値を確かめた。
端子 ID は既存の機種とそろえ（サーマルリレー 1/L1・3/L2・5/L3 → 2/T1・4/T2・6/T3、95-96・97-98、遮断器 1・3・5 → 2・4・6）、
同じファミリーで機種を変えても電線はつながったまま（テストあり。`src/devices/panel3.test.ts`）。

| type | 型式 | 種類 | 外形（W×H mm） | 端子 | 推定 | 出典 |
|---|---|---|---|---|---|---|
| `fuji.tr-0n3` | TR-0N/3 0.1-0.15A 〜 9-13A | 標準形サーマルリレー 3 素子（SC-03・SC-0・SC-05 用。9-13A は SC-0・SC-05 用） | 44×64（絵） | 上部ピン 1/L1・3/L2・5/L3、下 2/T1・4/T2・6/T3、95-96(b)・97-98(a) | 推定: 外形と端子の位置、補助接点の端子番号、整定範囲の一部（0.2-0.3・0.3-0.45・0.36-0.54・2.8-4.2A） | [T1]・[T2] |
| `fuji.tr-5-1n3` | TR-5-1N/3 0.1-0.15A 〜 16-22A | 標準形サーマルリレー 3 素子（SC-4-0・SC-4-1・SC-5-1 用） | 53×60.5 | TR-0N/3 と同じ | 推定: 端子の位置と補助接点の端子番号、整定範囲の一部（TR-0N/3 と同じ） | [T2]・[T3] |
| `panasonic.bbw.3p` | BBW310〜BBW350（BBW 型 3P3E 10〜50A） | サーキットブレーカ（盤用・配線用遮断器）、AC100・200V 2.5kA | 70×96 | 1・3・5 / 2・4・6（M5） | 推定: 極間ピッチ 22mm と端子の位置・記号、10〜40A の品番とフレームの区分、外形（50A の値を全定格に使った） | [P1] |
| `panasonic.bjw.3p` | BJW3103〜BJW3503（BJW 型 3P3E O.C 付 10〜50A 30mA） | 漏電ブレーカ（モータ保護兼用） | 70×96 | 1・3・5 / 2・4・6（M5、2.0〜2.5N・m） | 推定: 極間ピッチ 22mm と端子の位置・記号、10・15・30・40A の品番とフレームの区分 | [P2] |
| `mitsubishi.nf400-sw.3p` | NF400-SW 3P 250〜400A | ノーヒューズ遮断器 WS-V 汎用品 400AF（表面形・バー端子付）。主幹用 | 140×257 | 1/3/5・2/4/6 | 推定: 極間ピッチ 44mm と主端子（バー端子のボルト）の位置 | [B6] |

### 電気的な表現

- **サーマルリレー TR**: TK-E2・TH-T18 と同じく、主回路は `protects` の経路で保護電流は整定範囲の上限（パラメータ「整定電流の範囲」）、95-96 は `switch: 'NC'`、97-98 は `switch: 'NO'`。
  型式は範囲を付けて組み立てる（`TR-0N/3 9-13A`）。共通部品 `buildFujiTr`（`src/devices/fuji/tr.ts`）。整定範囲の表（ヒーター呼び）は 2 機種で共通で、TR-5-1N/3 には 12-18A・16-22A を足した。
  SC-4-0 + TR-5-1N/3（16-22A）で 15.4A のモーターを開閉でき、SC-05 にすると主接点の過負荷（`contact-overload`）になる（テストあり）。
- **パナソニック BBW・BJW**: WS-V・G-TWIN と同じく各極を `protects` の経路、`protectionCurrent` を定格電流。BJW は `schematic: { earthLeakage: true }`（展開図で漏電検出付きの遮断器）。
  定格電流のパラメータで品番（`BBW320`・`BJW3203` など）とフレーム（30A まで 30AF、40・50A は 50AF）を銘板に出す。共通部品 `buildPanaBreaker`（`src/devices/panasonic/bbw.ts`）。
  BJW のモータ保護（O.C）の特性は表していない（過電流の保護は定格電流で扱う）。
- **NF400-SW**: `buildWsvBreaker` の外形の高さ・幅・ピッチを変えて作った（前面は 130mm の配置を上下の中央にずらす）。主幹の電流の余裕に分岐の負荷が入り、5.5sq の電線を 400A の二次につなぐと `wire-too-thin`（テストあり）。

### 出典

- [T1] 富士電機 TR-0N/3 製品ページ https://www.fujielectric.co.jp/products/magnetic_contactor/thermal_relay/tr0n3/ （電磁開閉器構成用 3 素子、単体の定格電流値 0.1〜13A、取付可能な電磁接触器 SC-03・SC-0・SC-05。検索結果の抜粋による）、
  販売店の仕様表（TR-0N/3 の整定範囲 0.1-0.15・0.15-0.24・0.24-0.36 … 4-6・5-8・6-9・7-11A と SC-0/SC-05 用の 9-13A、0.8-1.2A・1.4-2.2A・2.2-3.4A の掲載、補助接点 1NO+1NC・AC600V、TR-0N の 0.48-0.72A・1.7-2.6A・0.95-1.45A）
- [T2] 富士電機 TR シリーズのカタログ（ヒーター呼び A: 0.1-0.15A、B: 0.13-0.2A、C: 0.15-0.24A … J: 0.64-0.96A。TR-0N/3 と TR-5-1N/3 で同じ表。検索結果の抜粋による）
- [T3] 販売店の仕様表（TR-5-1N/3 12-18A・16-22A、適用する接触器 SC-4-0・SC-4-1・SC-5-1、幅 53 × 高さ 60.5 × 奥行 80mm、約 120g）
- [P1] パナソニック 品番詳細 BBW350（BBW-50 型 3P3E 50A、外形 H96 × W70 × D52mm（ハンドルを含む 67.6mm））、販売店の掲載（BBW2201: BBW-50 型 50AF 2P2E 20A、定格遮断容量 AC100・200V 2.5kA）
- [P2] パナソニック 品番詳細 BJW3503（BJW-50 型 3P3E O.C 付 50A 30mA、外形 H96（端子カバーを含む 106）× W70 × D52mm、端子ねじ M5・締付トルク 2.0〜2.5N・m）、BJW3203（BJW-30 型 3P3E 20A 30mA、同じ外形）
- [B6] 三菱電機 FA 低圧遮断器の仕様ページ NF400-SW https://www.mitsubishielectric.co.jp/fa/products/faspec/detail.page?kisyu=%2Flvcb&formNm=NF-S_NF400-SW_5280&popup=1
  （外形寸法 a=140・b=257・c=103・ca=155mm、表面形 バー端子付）、販売店の仕様表（定格電流 250・300・350・400A）

### 確かめられなかったもの・収録しなかったもの

- **パナソニック BBW・BJW の 2P2E**: 外形を確かめられず収録しなかった。
- **NV400-SW**（400A フレームの漏電遮断器）: 定格感度電流・外形を確かめられず収録しなかった。
