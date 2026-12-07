import type { CircuitTemplate } from './types';

/**
 * 電磁弁とシリンダ。エア源から来るエアのリンク SUP → シングルソレノイドの 5 ポート電磁弁 SOL1（SMC SY3120）→ エアシリンダ CY1（SMC CM2、
 * ポートにスピードコントローラ（メータアウト）を直付け）。シリンダのヘッド側・ロッド側にオートスイッチ（M9N、NPN）を付ける。
 * ソレノイドの − は PLC の NPN 出力（リンク R201）へ、+ は P24 へ。オートスイッチの信号は PLC の入力（R001・R002）へ。
 * 電磁弁の排気ポートにはサイレンサを付ける。
 */
export const solenoidCylinder: CircuitTemplate = {
  id: 'solenoid-cylinder',
  name: '電磁弁とシリンダ（オートスイッチ 2 個）',
  description:
    'シングルソレノイドの 5 ポート電磁弁と複動のエアシリンダ、前進端・後退端のオートスイッチ。エアのリンク SUP から給気し、ソレノイドは PLC 出力 R201、オートスイッチは PLC 入力 R001・R002 へつなぐ。電源は P24/N24。',
  keywords: ['電磁弁', 'シリンダ', 'エアシリンダ', 'エア', '空圧', 'ソレノイド', 'オートスイッチ', 'マグネットスイッチ', 'SOL', 'CY', 'スピコン'],
  category: 'air',
  needs: ['SUP', 'P24', 'N24', 'R201'],
  provides: ['R001', 'R002'],
  source: `// 電磁弁 → シリンダ（オートスイッチ 2 個）
SOL1 = smc.sy3120-5lz at 0,0 "前進 / 後退"
CY1  = smc.cm2(bore=25, stroke=100, switch=M9N, speedController=meter-out) at 190,60 "ワーク押出し"
SL1  = smc.an(thread=M5) at 6,130
SL2  = smc.an(thread=M5) at 48,130

// エア配管: 供給 → 電磁弁 → シリンダ、排気はサイレンサ
wire TU 6mm blue {
  <SUP> -- SOL1.P
  SOL1.A -- CY1.HEAD
  SOL1.B -- CY1.ROD
}
wire TU 4mm blue {
  SOL1.EA -- SL1.IN
  SOL1.EB -- SL2.IN
}

// ソレノイド（+ は P24、− は PLC の NPN 出力）
wire KIV 0.75sq blue {
  R201: SOL1.- -- <R201>
  P24:  <P24> -- SOL1.+
}

// オートスイッチ（BN 茶 +24V、BU 青 0V、BK 黒 信号）。SW1 = ヘッド側（後退端）、SW2 = ロッド側（前進端）
wire KIV 0.75sq blue {
  R001: CY1.SW1.BK -- <R001>
  N24:  <N24> -- CY1.SW1.BU
  P24:  <P24> -- CY1.SW1.BN
  R002: CY1.SW2.BK -- <R002>
  N24:  <N24> -- CY1.SW2.BU
  P24:  <P24> -- CY1.SW2.BN
}
`,
};
