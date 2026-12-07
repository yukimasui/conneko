# 進捗

最終更新: 2026-12-07（v0.7.0 使い勝手の作り直し。配線言語と図面 JSON を 1 つの検査経路に）

## 現在地

- v0.7.0: 使い勝手の作り直し（ADR-007・008）。
  - 読み込みを 1 本に: `readSource`（src/io/source.ts。JSON の位置は src/io/jsonSpans.ts）→ `normalizeDiagram`（src/model/normalize.ts）→ 配線チェック。JSON でも配線言語でも同じ `code`・同じ文
  - 配線言語を共通の書き方に: 短いガイド `LANGUAGE_GUIDE`（src/lang/guide.ts）、配線の決まり `WIRING_RULES`（src/io/prompt.ts）、AI に渡す文面は配線言語が既定（src/io/aiPrompt.ts）、
    コピー・貼り付けは断片（src/model/fragment.ts、src/editor/clipboard.ts）、回路テンプレート 9 種（src/templates/）
  - 画面: クイック追加（src/editor/QuickAddPopup.tsx・paletteSearch.ts、既定の機種は src/devices/familyRules.ts の `default`）、読み込みの窓（ImportDialog.tsx・importText.ts）、
    「AI に頼む」（AiDialog.tsx）、回路テンプレート（TemplateDialog.tsx）、図面の中を探す（FindPopup.tsx）、線番の自動付け、電線のまとめて編集、上のバーを 1 段に
  - チェック: `interlock-missing`（src/check/states.ts の `checkInterlocks`）、`device-unwired`・`wire-no-mismatch`・`io-wire-no`、電線の呼び名（src/check/wireName.ts）、原因・直し方を添えた文
  - コマンド（scripts/cnk.ts）: `guide`・`rules`・`values`・`devices`・`terminals`（接点の組・ピンとネジ端子の対応）・`io`・`nets`・`templates`・`template`・`prompt`、`check -`（標準入力）
- v0.6.49: 配線言語のエディタで、候補が出ているときの Tab を候補の確定にした（`acceptCompletion` を `indentWithTab` より前に）
- v0.6.48: 配線言語のエディタを CodeMirror 6 に（src/editor/cnkEditor.ts）。入力候補（src/lang/complete.ts の `complete`）、色分け、誤りの波線と行の印（ADR-006）
- v0.6.47: 配線言語（試験的。src/lang/ の `compile`・`checkSource`・`printDiagram`・`inheritFromBase`、src/editor/LangDialog.tsx、scripts/cnk.ts、examples/*.cnk、docs/wiring-language.md・wiring-language-survey.md、ADR-005）
- v0.6.46: 空圧（parts/air3）。プラグイン形マニホールドの割付け（`bus.host.plugIn`・`PlugInWiringSpec`、src/devices/plugin-map.ts、`manifold-pins-over`）、ISE30A・AV2000、M3 のスピコン、KQ2R の異径の記号
- v0.6.45: 機器を 49 機種追加（parts/robot3・panel3・plc3・misc3。ロボットの描画部品 src/devices/generic/robot-*.ts、GOT の共通部品 got2000.ts）
- v0.6.44: README を作り直し（ロゴ・画面の画像は docs/images/、詳しい説明は docs/features.md）。まとめてつなぐの主接点への電線を主回路の色に（`circuitOf` が受ける端子の role を見る）
- v0.6.43: 展開図の「まとめて追加」（src/editor/BulkAddDialog.tsx、`autoLayout` の `groups` と `only`）。上のバーは展開図のとき「まとめて追加」、概念図のとき「まとめてつなぐ」
- v0.6.42: 上のバーに「まとめてつなぐ」（bulkFrom が '' なら 1 台目のクリックを待つ）。クリックを待つ案内をキャンバスの下へ、「やめる」ボタンの色を修正
- v0.6.41: 機器を 81 機種追加（parts/mains3・plc2・sensor2・drive2・air2）。docs/air-catalog.md・docs/network-catalog.md を新設。IoFormat 'omron'、bus.io の reserve、アナログ出力の I/O 表、空圧回路図の 2 ポート弁
- v0.6.40: まとめてつなぐで電源の種類・電圧から推定（`fits`、名前で極の分からない受電端子・distinctGroups、単相 2 線 → 電磁接触器はコイルへ）
- v0.6.39: まとめてつなぐ（src/model/bulkConnect.ts の `proposeConnections`・`applyProposals`・`proposalWire`、src/editor/BulkConnectDialog.tsx、右クリックと相手のクリック）
- v0.6.38（#74 の一部・#73 の一部）: `SupplySpec.isolated` と片側接地（`one-side-ground`、`classifyGrounded`）、三菱 NV125/NF250/NV250-SV・S-T35〜T100・MSO-T・UT-AX、ヒューズの記号（`fuse-Np`）。MSO-T のサーマルの接点は `actor: 'thermal'`
- v0.6.37: ファナック LR Mate 200iD の絵を描き直し（関節の印をやめ、ボルト付きのカバー・円筒の陰影・付け根の陰・フランジ下向き）
- v0.6.36: 電流の余裕（`settings.operation` の工程、src/check/protection.ts の `protectors`・`currentProfile`・`breaker-capacity`、`DeviceDefinition.inrush`、src/editor/CurrentDialog.tsx のグラフ）。`computeProtection` を protection.ts へ移した
- v0.6.35（#73 の一部）: 盤の電源・保護（docs/power-catalog.md）、表示・操作・制御補助（control-catalog.md）、センサー（sensor-catalog.md）、モーター・駆動（drive-catalog.md）、オムロン PLC・端子台（omron-plc-catalog.md）、ファナック LR Mate 200iD（robot-catalog.md）。端子ごとの消費電流 `TerminalDef.loadCurrent`（`inputLoads`）
- v0.6.34: ライセンスを Conneko License 1.1 に（企業での利用は試用・評価を含め事前に許諾、許諾を得た企業も第三者への提供は同意が必要、許諾はサポート・責任の引き受けを意味しない）。README・「Conneko について」・HTML のコメントも合わせた
- v0.6.33: 向かい合う組のない網の幹線（`openTrunk`）と入れ子の L 字（網の順を `nestKey` などで試して交差の少ないもの）、縦向きの端子の分岐（`TAP_STUBS`）、線番を文字・別の網の横の線に重ねない（`wireNoAt` の `avoid`）
- v0.6.32: 主回路の幹線（`trunks`）を先に引き、分岐は幹線へ T 字に着ける（`tapRoute`）。`spanningTree` に結び済みの組（`linked`）
- v0.6.31: 制御回路の母線の上端を 1 段目の上に固定、母線のあるシートの記号の上下を段に吸着（`snapToRow` / `snapItem`、矢印キーは 1 段ずつ）
- v0.6.30（#21 完了）: 主回路の分岐の先の自動配置（`follow`）、`railRoute` の記号の縁の候補、I/O 図のまとまりのページ詰め、リミットスイッチのローラー。
  docs/schematic-dxf.md に「決めたこと」
- v0.6.29（#21 の一部）: シートの `bends`（線の真ん中の区間の位置。`bentRoute` / `bentRailRoute`、エディタで区間をドラッグ）、記号 `plc-out-src` と自動配置のソース出力の段
- v0.6.28（#21 の一部）: 線番を分かれ目で区切った空きの中央に（`wireNoAt`）
- v0.6.27（#21 の一部）: 展開図の直接開路動作の印（記号 ID の末尾 `-do`）
- v0.6.26（#33 の一部）: `air-exhaust-open`（info）、`smc.an-c`（ワンタッチ管継手形サイレンサ、推定）、FRL の圧力計「なし」、`settings.tubeRoll`（20 / 100m 巻）
- v0.6.25（#1 完了）: A22N・M22N の LED の電流を色の関数に（`a22nLedCurrent`）。SCON-CB の幅・XSEL の 5〜8 軸は資料待ち
- v0.6.24（#34 完了）: 機器名のラベルの位置を、線・機器と重ならない候補から選ぶ（`src/editor/labelPlace.ts`、画面とシートの画像で共通）
- v0.6.23（#22）: `InternalLink` の `timed`・`positions`・`system`、`switch-system`、状態検査のセレクタの位置ごとの単位。記号 `contact-*-selector`・`-on-delay`・`-off-delay`・`buzzer`。
  G3NA の `loadRating` パラメーター
- v0.6.22（#21 の一部）: 180°/270° の記号の属性の文字を読める向きに（`upsideDown` / `upside_down`）。I/O 図の 2 つ目からの相手を「ほかに …」で添える
- v0.6.21（#11 の一部）: `idec.ru4s-d24`（SY4S-05 の端子の位置は推定）
- v0.6.20（#10 の一部）: `SignalSpec.ref`（アナログの基準端子）と `analog-return`。KV-AM40V・KV-TP40・IL-1000・FR-E820 に設定
- v0.6.19（#10 の一部）: 接点の `ratedCurrent` と `contact-overload`、`cContact` の定格。`SignalSpec` の `leakCurrent`・`residualVoltage`・`onVoltage`・`offCurrent`・`twoWire` と
  `two-wire-input`。残り: アナログの電流ループの帰り道、同時動作の短絡（方針として見ない）、PL の計算
- v0.6.18（#9）: 推定の付け漏れ（KV-8000/KV-X の自動割付け、XC-T34B1/T40B1、PSEL/ASEL、RCON-NP、WS0-XTIO）に `estimated`。
  docs の「推定」の行と機器定義の突き合わせテスト（`src/devices/estimates.test.ts`）。KV の自動割付けの実機確認は未実施
- v0.6.17（#8 完了）: 端子の `busNet`（親と装着ユニットの同名の端子を常時導通）。R-unit の MP+ → MPO（`role: 'load'`）
- v0.6.16（#8 の一部）: `bus.feeds`（親の消費に装着ユニットを加える）、電源の容量チェック `supply-overload`、`SupplySpec.busRail`（FX5U のサービス電源と共用）、
  `io.reserve`（KV-XH04ML）、`numbering.relative`（KV-EC01 の先頭番号の手入力）。レールの電位（IAI RCON の MPO）は残り
- v0.6.15（#7）: `InternalLink.safetyContact`（機器の外のもので開く b 接点。安全入力のループで機器自身の経路でも数え、短絡の状態検査では閉じたまま）。
  IAI のティーチングボックスの非常停止・イネーブル接点に適用。安全出力の接点（`function: 'safety-contact'`）は `estop-not-nc` の対象外
- v0.6.14（#6）: `internalLoads` と `InternalLink.actor`、短絡の状態検査を負荷ごとに。汎用のリレーターミナル 8 点。
  東洋技研のリレー付き端子台（PCRY など）は #11 の機器の候補に残す
- v0.6.13（#5）: 電線の端末処理（`fromTermination` / `toTermination`、`src/data/terminations.ts`）、端子の `wire`・`ratedCurrent`、
  チェック（`termination-mismatch`・`wire-size-terminal`・`terminal-overcurrent`）、部品表のフェルール・圧着端子、線番表の端末処理。東洋技研の端子台にデータ。
  v0.6.12 の `cable` が保存で落ちていたのを修正
- v0.6.12（#4）: 変換ケーブルの種類（`src/data/cables.ts`、`DiagramWire.cable`、`ConnectorSpec.defaultCable`）。チェックの `cablePairs`・部品表・電線のプロパティ。
  東洋技研の三菱用 MIL 40 極端子台のピンを物理番号に（`pinMap`）
- v0.6.11（#35 の残り）: コネクタの候補で装着が必要なユニットを選ぶと、親（ゲートウェイ）も置いて装着（`mountTargetFor`・`applyMateCandidate`）。
  サンプルに通信マニホールド MF2・スイッチングハブ SW1
- v0.6.10（#3）: `TerminalDef.port` / `protocols`（ネジ端子の通信線）、チェック `checkPortProtocols`。IAI の DV・CC、KV-DN20 に反映
- v0.6.9（#2）: `CommonLimit.outputs`（出力点のグループの上限）。MSEL の 8 点ごと 400mA、KEYENCE のアンプの出力の合計（`outputTotal`）
- v0.6.8（#1）: `NumOrParam` にパラメータから求める関数を追加、装着したユニットの並べ方に `deviceSize` を使う、MCON の電流を軸数から
  - #1 の残り（機器データ）: SCON-CB の 400〜750W 用の幅、XSEL の 5〜8 軸、ファイルを分けている機器の統合
- v0.6.7（#24）: `ParamDef.optionsFor`（ほかのパラメータで変わる選択肢）、`fixUnavailableParams`（プロパティで変えたとき選べる値に直す）、
  チェック `param-unavailable`。RCP6 の適応コントローラーの表示をタイプに合わせる（`rcp6CtrlParam`）
- v0.6.6（#33 の一部）: 排気ポートへの給気の指摘に下流の「届かない」をまとめる、メータインの注意（`air-meter-in`）、
  部品表の継手の名前（`ParamDef.specLabel`）
  - #33 の残り: M3 ポートのスピコン、チューブの巻の長さ・圧力計なし・KQ2R の記号、SS5Y3-41 のカタログ照合、プラグイン形マニホールド・ISE30A・AV
- v0.6.5（#32 のチェック・配線）: コネクタのピンの未接続はコネクタ 1 つで指摘、SI ユニットの BUS IN の `required`、
  マニホールドの消費電流（`serialManifoldParams` の `loadCurrent`）、M12D ⇔ RJ-45 のケーブルも `isLanCable`
  - #32 の残り: CC-Link（VA/VB）・EX600 の SI ユニット
- v0.6.4（#34 の大部分）: 空圧回路図のソレノイドの名前・マニホールドの枠・「未接続」・圧力の文字、大きい用紙で中央に寄せる、図面枠の区分け（`drawZones`）、
  展開図の要素にエアのピンを出さない、端子が上だけの機器は名前を下に（`labelBelow`）、サンプルのエア回路のリンクを縦に
  - #34 の残り: 概念図でマニホールド・シリンダの名前に上から来るチューブ・電線がかかる
- v0.6.3（#35 の一部）: パレットの検索の同義語・略号（`src/editor/paletteSearch.ts`）、装着用のユニットの案内（`hiddenGuide`）、機種カードの見出しを型式に、
  印刷ダイアログの既定をどの画面でも同じに、パラメータの `relevant`（意味を持たないパラメータをプロパティ・部品表に出さない）、サンプルにスピコン直付け
  - #35 の残り: サンプルに通信マニホールドの例、コネクタの候補で装着が必要なユニットの扱い（ユーザーの判断待ち）
- v0.6.2: コネクタのつなぎ忘れの警告（#23、`ConnectorSpec.required`）、S-T12 / SD-T12 の端子の上下位置（#25）
- v0.6.1（issue #36）
  - リンク（電線・ネットワーク・エア）に縦向きを追加（`params.orientation`、`side` の `top` / `bottom`。`src/devices/link.ts`）。
    縦のリンクは幅 18px・長さ 90px で、横の絵を左へ 90° 回して描く（文字は下から上へ読む）。「自動」の向きは相手の端子のある上下に向く
  - 切り替え: 概念図で V キー（選んだリンクをまとめて）、リンクの右クリック、プロパティの「向き」。中心の位置は変えない（`setLinkOrientation`）
  - 機器の右クリック「上下の端子のリンクを縦にしてそろえる / 横にしてそろえる」（`alignLinksAs`）。縦のリンクは端子の並び順のまま
    機器の下（上）に一列に詰め、端子の真下に置けないぶんは電線を横に振る（交差しないことをテストで確認）。
    左右の端子の縦のリンクは、並べ直すと横にする
  - 相手のシートの一覧は、縦のリンクでは矢印の先に縦書きで出す（画面・印刷とも）
- リリースの自動化: main にマージすると、GitHub Actions（`.github/workflows/release.yml`）が package.json のバージョンのリリースを作る
  （タグがまだなければ、テスト・ビルドをして単一 HTML を添付する）。本文は `docs/releases/v<バージョン>.md`。手順は [releases/README.md](releases/README.md)
- v0.6.0（ブランチ `feature/device-families`）
  - パレットを大くくりの機器ファミリー（約 75）にし、機種は「機種を選ぶ」ダイアログ・プロパティの「機種を変える…」で選ぶ（`src/devices/families.ts`、`src/editor/DevicePicker.tsx`、`replaceDeviceType`）
  - PLC はパレットに CPU（三菱電機・KEYENCE）とリモート I/O だけを出す。iQ-R の CPU は PLC エディタを開くとベースユニット・電源ユニットを自動で付け、ベースの大きさも自動で替える（`src/model/plc.ts` の `attachBase`・`fitBase`）
  - アクチュエータにエルボ形スピコンを直付け（パラメータ `speedController`、付属品 `accessories`、型式は末尾 A のプッシュロック式）
  - 通信タイプのマニホールド SS5Y□-10S（SI ユニット EX260、EtherCAT / EtherNet/IP / PROFINET）とプラグイン形の弁。ソレノイドは SI ユニットの出力番号（`src/devices/smc/sy-serial.ts`、`computeBus` の割付け）
  - 用紙 A2・A1・A0、展開図・空圧回路図のシートの印刷と SVG 書き出し、空圧回路図の記号のドラッグ配置
  - ロゴの差し替え（ヘッダー・「Conneko について」）、ファビコンを丸形圧着端子に
- エア回路（v0.5.0）
  - 土台: エアのポート（端子の役割 `air`）、チューブ（wires の `wireType` TU/T・`tubeOD`）、機器の中の通り道 `airLinks`、型式の組み立て `modelOf`、空圧回路図の記号の情報 `pneumatic`
  - チェック（`src/check/pneumatic.ts`）: 圧力の伝わり方、未接続、外径・ねじ・継手、使用圧力範囲、逆接続、排気への給気、シリンダと電磁弁の A・B
  - 空圧回路図のシート（`src/schematic/sheets/pneumatic.ts`）、エアのリンク、エアのポートから引いたときの候補、部品表のチューブ（20m 巻）と継手（KQ2H）
  - SMC の機器（担当 3 人が作成）: 電磁弁 SY・マニホールド SS5Y + バルブエディタ、3 点セット AC/AW/AF/AR/AL/AFM・VHS・スピコン・サイレンサ・継手・圧力スイッチ・真空、シリンダ CJ2/CM2/MB/CQ2/MGP・エアチャック MHZ2・ロータリ MSQ とオートスイッチ
  - 設計者役のレビュー: 1 回目 6 点（NG）→ 指摘を直して 2 回目 8 点（OK）
- それより前に入れたもの
  - PR #26 端子の案内: 選択中の機器の端子に呼び名の吹き出し、ホバーで即ポップアップ、インスペクタの端子表（ADR-001・002）
  - PR #27 コネクタの「つなげる機器」の候補: コネクタから引いて離す／インスペクタの「つなぐ機器を選ぶ…」で、合う機器を置いてケーブルでつなぐ（ADR-003・004）
  - PR #28 配線の見やすさ
    - 密集した端子の吹き出しを一列に並べ直して引出線でつなぐ（`src/editor/calloutLayout.ts`。多数並ぶ端子は段に分け、印字だけにする）
    - 機器の右クリックメニュー「リンクを端子の横にそろえる」（`src/model/alignLinks.ts`）
    - 一方が上下・もう一方が左右に出る電線は L 字にする（`lCorner`）。シートをまたぐ電線のリンクは交差しない順に置く
- 設計判断は [DECISIONS.md](DECISIONS.md) の ADR-001〜004

## 軽いモデルでの試験（v0.7.0）

「説明書を読まなくても使えるか」を、Claude Haiku に実際に書かせて確かめた。ここに書くのは、返ってきたファイルを `npm run -s cnk -- check` に通して自分で確かめた結果。

| 試験 | 渡したもの | 課題 | 結果 |
| --- | --- | --- | --- |
| 貼り付け 1 | アプリが出す文面だけ | 自己保持回路（直入れ始動） | 1 回目でエラー 0・警告 0（注意 2） |
| 貼り付け 2 | 同上 | PLC の入出力（センサー・リレー出力） | 1 回目でエラー 0・警告 0（注意 4。信号線の色を書いていない） |
| 貼り付け 3 | 同上（機器カタログつき） | 既存の図面に表示灯を足す | 1 回目で指摘なし |
| コマンド 1 | `cnk --help` から始めるコマンドだけ | 正逆転（インタロックつき） | check 1 回で指摘なし。約 16 コマンド。インタロックは電気的に正しい |
| コマンド 2 | 同上 | PLC でコンベヤ（入出力ユニット・変換端子台・リレー・電磁接触器） | check 2 回で指摘なし。約 26 コマンド。1 回目は警告 5（PLC の電源・FG の未接続、細い電線） |
| コマンド 3 | 同上 | 非常停止（セーフティリレーユニット 2 チャンネル・接触器 2 台直列・EDM・リセット） | check 3 回でエラー 0・警告 0（注意 2。主幹からサーキットプロテクタまでを赤で引いた）。約 36 コマンド。安全回路は電気的に正しい |
| コマンド 4 | 同上 | PLC でエアシリンダ（電磁弁・オートスイッチ 2 個・チューブ・サイレンサ） | check 5 回で指摘なし。約 40 コマンド。1 回目は構文エラー 4（パラメータを括弧なしで書いた） |
| 貼り付け 2（最終の文面） | アプリが出す文面だけ | PLC の入出力（貼り付け 2 と同じ課題） | 1 回目でエラー 0・警告 0（注意 4。信号線を白で引いた） |

- 直す前の同じ試験: 貼り付け 2 は 1 回目に警告 4 件。コマンド 1 は「指摘なし」になったが、インタロックが効いていなかった（サーマルリレーの接点をインタロックのつもりで入れていた）。
  これを受けて `interlock-missing` と、`terminals` の接点の一覧（何で動く接点か）を足した
- 試験で直したもの: 出力のコモンの書き方、分岐と線番の決まり、色・太さを書くこと、入出力番号の範囲の案内、未接続の端子の ID、細い電線に必要な太さ、`devices` の 0 件のときの案内、`PLC1.-` が書けない誤り、
  L 側だけを 1 極で切る回路への `no-protection` の誤警告、制御電源の一次側の色、`nets` が入出力番号を受けないこと、括弧のないパラメータの案内、
  配線言語のファイルを開くと開いていた図面の配置を引き継いで機器が重なる誤り
- 見ていないもの: 軽いモデルが画面（マウス操作）を使う試験はしていない。画面は Playwright の通し操作で確かめた。機器の多い図面（50 台以上）を書かせる試験もしていない
- 残っている気付き: 1 つの端子に電線が 3 本以上集まる書き方（電源の +V に 6 本など）をしても指摘しない。概念図としては通すが、実際の盤では端子台で分ける

## 次にやること（ユーザーの判断待ち）

1. **装着が必要なユニットの扱い**（v0.6.11 で「ゲートウェイも一緒に置いて装着する」に決めて実装）: コネクタの候補で RCON-PC などゲートウェイへの装着が必要なユニットを選ぶと、単独で置いて「装着が必要」のタグを出すだけ。
   選択肢: (a) ゲートウェイ（RCON-GW など）も一緒に置いて装着する、(b) いまのまま
2. **次の作業の候補**（ユーザーに選んでもらう）
   - `hint` がまだない機器への追加（`omron.g7sa-3a1b` など）
   - インスペクタの端子表の行にマウスを乗せたら、キャンバスの端子を強調する
   - `vite.config.ts` の Vite 8 の警告 2 件の修正（下の「既知の落とし穴」）
   - v0.7.0 の残り: クイック追加で機器と回路テンプレートの並び（いまは機器が先。「PLC」で Enter を押すと CPU が置かれる）、
     1 つの端子に集まる電線の本数の注意（info）を足すか、図面 JSON の最上位の構造の誤りに場所（パス）を付ける

## 作業リスト

- [x] 端子の短い呼び名 `hint` と、吹き出しの文字の決め方（`src/devices/hint.ts`）
- [x] 主要な機器への `hint` の書き足し（リレー・ブレーカー・電磁接触器・サーマル・電源・負荷）
- [x] 選択中の機器の吹き出し、ホバーのポップアップ（`src/editor/TerminalHints.tsx`）、インスペクタの端子表
- [x] 端子の案内のユーザー確認（縦書きの吹き出しも OK）
- [x] コネクタの「つなげる機器」の候補（`src/model/mates.ts`、`ConnectPicker`・インスペクタの入口）
- [ ] コネクタの候補のユーザー目視確認（下記。PR #27 はユーザーの判断でマージ済み）
- [ ] 装着が必要なユニットの扱いを決めて実装（上記）
- [x] 密集した端子の吹き出しの並べ直し・リンクの整列・L 字の配線（PR #28、ユーザー確認済み）

## ユーザーの目視確認が必要な項目

- v0.7.0 の画面: クイック追加（ダブルクリック／打ち始め）で最初に出る機種が「いちばんよく使う機種」になっているか、回路テンプレート 9 種の中身と置かれる位置、
  読み込みの窓（誤りの出方・「指摘をコピー」の文）、「AI に頼む」の手順が分かりやすいか
- ファイルを開いたとき、配線チェックの指摘があっても窓を出さずに読み込み、件数だけ知らせる動き（構文・名前の誤りがあるときだけ窓を出す）でよいか
- コネクタの候補: ロボシリンダー（RCP6・RCS4）のモーターコネクタから線を引いて離したときの候補の並び・説明・タグ
  （「ケーブル 2 本」「〜を変更」「装着が必要」）が分かりやすいか
- インスペクタの「つなぐ機器を選ぶ…」から置いたときの位置（コネクタの外側 160px）
- 端子の吹き出し: 機器の上側の吹き出しが機器名のラベル（PSU1 など）に重なる（選択中だけなので許容とした）。拡大率が低いと文字が小さくて読めない

（確認済み: 電線をドラッグ中につなぎ先の端子へ乗せてもポップアップが出る。コネクタの候補をドラッグ・インスペクタの両方から選んで置ける。いずれも Playwright で確認）

## 積み残し

### v0.6.1（縦のリンク）で残ったもの

- 新しく置くリンク（シートをまたぐ電線の置き換え・I/O の割付・候補から置く）は横のまま。上下の端子なら縦で置く設定があるとよい
- MIL 変換端子台のように端子の間隔がリンクの幅より狭いと、リンクの列が端子台より横に広がる（2 段の千鳥に並べると半分の幅になる）

### v0.6.0 で残ったもの

- 通信マニホールド: CC-Link（VA/VB）・EX600 は未対応（M12D ⇔ RJ-45 のケーブル・弁の消費電流は v0.6.5 で対応）
- スピコン直付け: M3 ポート（MHZ2 のサイズ 6・10、MSQ のサイズ 1〜3）は、いまのカタログに合うエルボ形がないので付かない
- 空圧回路図: 大きい用紙でも自動の並びは左上に寄る（列の幅の上限 80mm）。図面枠の区分け（列番号・行記号）はない
- パレットの一覧に出さない PLC の増設ユニット・ベース・電源などは、検索では出る（単独で置ける。CPU のエディタへの案内が欲しい）
- 設計者レビュー（7.5 点）の中・低の指摘
  - 空圧回路図: マニホールドの弁の札がポート番号・配管に重なる、未使用の弁で「未接続未接続」とくっつく
  - 展開図の左パネルの要素一覧に、エアのポート（プラグイン弁の E など）が電気の要素として出る
  - 機種カードの見出しを型式中心にする、「電磁開閉器」などの同義語、「MC」検索の並び順
  - 印刷ダイアログの既定のチェックが開いた画面で変わる、サンプルにも通信マニホールド・スピコン直付けの例を入れる
  - 部品表でオートスイッチ「なし」でも仕様欄にスイッチの個数・リード線が出る

### エア回路（2 回目のレビューで残った「次のパッチで」の項目）
- 空圧回路図の文字の重なり（隣の弁の札、マニホールドの破線とソレノイドの札、AC20B の圧力の文字と FRL の破線）
- 概念図（サンプル）の札が隠れる: MF1 の札がリンクの下、直結の継ぎ目がサイレンサの札を横切る、SC1 → CY1 のチューブが CY1 の札を貫く
- 排気ポートへの給気のとき、下流の「エアが届いていません」をまとめる（逆接続はまとめ済み）
- エルボ形スピコンを直結したシリンダでも、部品表の仕様に「ポートの継手 φ6」が出る
- KQ2R（異径継手）の記号（チューブの巻の長さ・圧力計「なし」・開放排気の注意は v0.6.26 で対応）
- SS5Y3-41 のタイプ番号と配管方向の対応のカタログ照合（MHZ2 の型式表記 MHZ2-16D-M9N は SMC の型式検索で確認済み）
- プラグイン形マニホールド（D サブ・フラットケーブル）、ISE30A、ソフトスタート弁 AV

- コネクタの候補で、装着が必要なユニットは単独で置かれる（上記 1）
- コネクタの候補は「引いた側と同じ分類（category）の機器は除く」で絞っている（ADR-004）。同じ分類どうしで本当につなぐ組み合わせが出てきたら、
  `ConnectorSpec` にオス・メスを持たせる案を見直す
- `hint` を書いていない機器: `omron.g7sa-3a1b`（自動の呼び名が長い）。FX5U の入出力・MIL 変換端子台・端子台は意味がつなぐ相手で決まるため対象外
- インスペクタの端子表の行にマウスを乗せたら、キャンバスの端子を強調する（未実装）
- 吹き出しは 14 文字で切るため、並べ直した列でも「EMGin +24V 非常…」のように説明が途中までになる
- XSEL-RA の左の列では、BK PWR の端子台の吹き出しも非常停止の列に混ざって並び、引出線が少し交差する
- 「リンクを端子の横にそろえる」は、並べた先のほかの機器を避けない。ほかの機器ともつないだリンクは動かさない
- 同じ名前のリンクは 450px 以内なら使い回すため、サンプルの「入出力機器」シートでは表示灯 PL2 の P24 線がセンサー PH1 の P24 リンクまで長く走る

## 既知の落とし穴

### 環境
- 元の環境の git には user.name / user.email が未設定だった。コミットは `git -c user.name=yukimasui -c user.email=6rr.2525gnm@gmail.com commit …` で行った（過去のコミットと同じ作成者）。
  新しい環境で設定済みなら不要
- 元の環境ではリモートが https なのに git の credential helper がなく、push に失敗した。`gh` はログイン済みだったので
  `git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push` で push した（設定は変えていない）。`gh auth setup-git` を一度流せば常用できる
- Claude Code の auto mode は `gh pr merge` を「レビューなしのマージ」として止める。PR のマージはユーザーが `! gh pr merge <番号> --merge` で実行するか、`/permissions` で許可してもらう
- 版上げのコミット（`package.json` の version）も main へ直接 push せず、PR のブランチに入れてからマージする
- clone 直後は `node_modules` がないので `npm ci` から（ないと `npm run build` が `tsc: not found` で落ちる）

### 検査・テスト
- コミット前に流すもの: `npm run typecheck` / `npx vitest run` / `npm run build`（リンタ・フォーマッタの設定はリポジトリにない）
- `src/check/rules.test.ts` の iQ-R 装着のテストは、registry の動的 import（全機器の読み込み）がテスト時間に含まれる。既定の 5 秒では不定期に落ちたので 30 秒にした。
  全機器を読み込む新しいテストを書くときは、registry をファイルの先頭で import する（テスト時間に含めない）
- `vite.config.ts` について Vite 8 が警告を出す（`./package.json` の import に `with { type: 'json' }`、`./build/third-party` に拡張子を付けること）。いまは動作に影響しない

### 調べ方
- 配線言語のコマンドライン（`npm run cnk`）は、registry を通さず `src/devices/catalog/` を直接 import して機器カタログを作る（tsx で動く）。
  機器の端子 ID・パラメータを調べるのにも使える（`npm run cnk -- devices 漏電`、`npm run cnk -- terminals mitsubishi.s-t10.ac200v`）
- 吹き出しが出ない・長すぎる端子の一覧は、`deviceDefinitions` を回して `terminalCallout()`（`src/devices/hint.ts`）が undefined のもの・`terminalHint()` が 8 文字を超えるものを書き出す一時テストで出せる（`import.meta.glob` を使う registry は tsx では読めないため、vitest の一時テストにする。終わったら消す）
- 機器定義の変更が意図した項目だけか（`hint` だけ、など）は、全機種・全パラメータ（`paramVariants`）の `resolveDevice` の結果と SVG を JSON に書き出し、
  変更前（`git stash`）と比べると確かめられる
- 画面の確認は、`playwright-core` をリポジトリの外に入れ、システムの Chrome（`executablePath`）で `dist/index.html` を開いて行った。
  `~/.cache/ms-playwright` に chromium-1148 がある環境では、`playwright-core@1.49.1` なら `executablePath` なしで起動できる。
  図面は `input[type=file]` に JSON を `setInputFiles` で読み込ませる。ドラッグは `mouse.down/move/up`（離す位置がキャンバスの外・タブの帯にならないよう注意）。
  端子は `.react-flow__node[data-id="<機器ID>"] .react-flow__handle[data-handleid="<端子ID>"]` で取れる
