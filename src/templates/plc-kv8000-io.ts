import type { CircuitTemplate } from './types';

/**
 * PLC の基本構成: KEYENCE KV-8000 + 32 点入力ユニット（KV-C32XC）+ 32 点出力ユニット（KV-C32TC）。
 * 入出力ユニットの MIL コネクタ（34 極）を MIL ケーブルで変換端子台（34P）へつなぐ。
 * 入力はプラスコモン（COM0/COM1 = 端子 33・34 に +24V）、出力は NPN のマイナスコモン（COM0/COM1 に 0V）。
 *
 * 入出力のリンクは、先頭の 8 点だけ置く（端子台の奇数の端子 1・3・…・15）。足りないときは同じ書き方で足す
 * （KV-C32XC の端子 n: 奇数 = R000…R015、偶数 = R100…R115。出力ユニットはこのテンプレートの並びで R200…R215、R300…R315）。
 */
export const plcKv8000Io: CircuitTemplate = {
  id: 'plc-kv8000-io',
  name: 'PLC 基本構成（KV-8000 + 入力 32 点 + 出力 32 点）',
  description:
    'KEYENCE KV-8000 に 32 点入力・32 点出力ユニットを付け、MIL ケーブルで変換端子台 2 台へ接続する。P24/N24 から受電し、入力リンク R000〜R007（センサーなどの信号）と出力リンク R200〜R207（リレー・電磁弁などへ）を出す。',
  keywords: ['PLC', 'KV-8000', 'KV', 'キーエンス', 'KEYENCE', 'シーケンサ', '入出力', 'I/O', 'MIL', '変換端子台', '入力ユニット', '出力ユニット'],
  category: 'plc',
  ioHost: true,
  needs: ['P24', 'N24', 'E', 'R000', 'R001', 'R002', 'R003', 'R004', 'R005', 'R006', 'R007'],
  provides: ['R200', 'R201', 'R202', 'R203', 'R204', 'R205', 'R206', 'R207'],
  source: `// PLC の基本構成（KV-8000 + KV-C32XC + KV-C32TC、MIL ケーブル、変換端子台）
PLC1 = keyence.kv-8000.cpu at 0,0 {
  IN1  = keyence.kv-c32xc.input
  OUT1 = keyence.kv-c32tc.output
}
TB1 = generic.mil-terminal-block.34p at 130,500 "入力用 変換端子台"
TB2 = generic.mil-terminal-block.34p at 430,500 "出力用 変換端子台"

// MIL ケーブル（コネクタどうし）
CBL1: IN1.CN1  -- TB1.CN
CBL2: OUT1.CN1 -- TB2.CN

// 電源（DC24V）と接地
E: PLC1.FG -- <E>  green 2sq
wire KIV 0.75sq blue {
  N24: PLC1.24V- -- <N24>
  P24: PLC1.24V+ -- <P24>
}

// 入力のコモン（プラスコモン: COM0/COM1 に +24V）、出力のコモン（NPN: COM0/COM1 に 0V）
LK3 = generic.link(name=P24, side=top) at 395,630
LK4 = generic.link(name=N24, side=top) at 695,630
wire KIV 0.75sq blue {
  P24: LK3.T -- [TB1.33, TB1.34]
  N24: LK4.T -- [TB2.33, TB2.34]
}

// 入力 R000〜R007（端子台の端子 1・3・…・15）
wire KIV 0.75sq blue {
  R007: TB1.15 -- <R007>
  R006: TB1.13 -- <R006>
  R005: TB1.11 -- <R005>
  R004: TB1.9  -- <R004>
  R003: TB1.7  -- <R003>
  R002: TB1.5  -- <R002>
  R001: TB1.3  -- <R001>
  R000: TB1.1  -- <R000>
}

// 出力 R200〜R207（端子台の端子 1・3・…・15）
wire KIV 0.75sq blue {
  R207: TB2.15 -- <R207>
  R206: TB2.13 -- <R206>
  R205: TB2.11 -- <R205>
  R204: TB2.9  -- <R204>
  R203: TB2.7  -- <R203>
  R202: TB2.5  -- <R202>
  R201: TB2.3  -- <R201>
  R200: TB2.1  -- <R200>
}
`,
};
