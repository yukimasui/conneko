import type { CircuitTemplate } from './types';

/**
 * 3 線式 NPN センサー 1 個（拡散反射型の光電センサ KEYENCE PZ-G41N）の入力 1 点。
 * センサーの芯線は 茶 = +24V（P24）、青 = 0V（N24）、黒 = 信号（リンク R000 で PLC の入力へ）。
 * 図面の電線の色は、配線チェックの標準（直流制御回路は青）に合わせて青にした。
 * NPN 出力はプラスコモンの入力につなぐ（plc-kv8000-io の入力ユニットはこの組み合わせ）。
 * 2 個目以降を置くときは、信号のリンク名を入力番号（R001 など）に変える。
 */
export const sensorNpnInput: CircuitTemplate = {
  id: 'sensor-npn-input',
  name: 'センサー入力 1 点（3 線式 NPN）',
  description:
    '3 線式 NPN 出力の光電センサー 1 個。P24/N24 から電源をもらい、信号線をリンク R000（PLC の入力番号）で PLC へ渡す。',
  keywords: ['センサー', 'センサ', '光電', '光電センサ', 'NPN', '3線式', '入力', 'PLC入力', 'ワーク検出', 'PH'],
  category: 'plc',
  needs: ['P24', 'N24'],
  provides: ['R000'],
  source: `// センサー入力 1 点（3 線式 NPN: BN 茶 +24V、BU 青 0V、BK 黒 信号）
PH1 = keyence.pz-g41(output=N) at 0,0 "センサー"

wire KIV 0.75sq blue {
  R000: PH1.BK -- <R000>
  N24:  <N24> -- PH1.BU
  P24:  <P24> -- PH1.BN
}
`,
};
