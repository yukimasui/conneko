import type { CircuitTemplate } from './types';

/**
 * 直入れ始動（三相モーター）。examples/motor-starter.cnk がもと。
 * 主回路: R1/S1/T1 → 電磁接触器 MC1 → サーマルリレー THR1 → モーター M1（接地は E）。
 * 操作回路（AC200V、R2/S2）: 停止（b 接点）→ 運転（a 接点）と MC1 の補助 a 接点で自己保持 → サーマルの b 接点 → MC1 のコイル。
 * 運転表示灯（AC200V）は MC1 のコイルと並列。
 */
export const dolStarter: CircuitTemplate = {
  id: 'dol-starter',
  name: '直入れ始動（三相モーター）',
  description:
    '電磁接触器・サーマルリレー・モーターの主回路と、停止・運転ボタンの自己保持回路、運転表示灯。リンク R1/S1/T1（主電源）・E（接地）・R2/S2（操作回路 AC200V）につなぐ。',
  keywords: ['直入れ', 'じか入れ', '直入れ始動', 'DOL', '始動', 'モーター', '電動機', 'MC', '電磁接触器', 'サーマル', '自己保持', '運転', '停止'],
  category: 'motor',
  needs: ['R1', 'S1', 'T1', 'E', 'R2', 'S2'],
  provides: [],
  source: `// 直入れ始動（自己保持回路）
MC1  = mitsubishi.s-t10.ac200v at 0,0
THR1 = mitsubishi.th-t18(heater=3.6) at 0,230
M1   = generic.motor.3p(ratedCurrent=3.6) at -77,430 "駆動モーター"
PB1  = fuji.ar22f0r-11(color=R) at 170,0 "停止"
PB2  = fuji.ar22f0r-11(color=G) at 134,190 "運転"
PL2  = generic.pilot-lamp.ac(voltage=200, lensColor=red) at 330,300 "運転表示"

// 主回路: 電源 → 電磁接触器 → サーマルリレー → モーター
wire KIV 3.5sq black {
  T1: <T1> -- MC1.5/L3
  S1: <S1> -- MC1.3/L2
  R1: <R1> -- MC1.1/L1
  U1: MC1.2/T1 -- THR1.1/L1
  V1: MC1.4/T2 -- THR1.3/L2
  W1: MC1.6/T3 -- THR1.5/L3
}
wire KIV 2sq black {
  U: THR1.2/T1 -- M1.U
  V: THR1.4/T2 -- M1.V
  W: THR1.6/T3 -- M1.W
}
E: <E> -- M1.E  green 2sq

// 操作回路（AC200V）: 停止 → 運転（MC1 の 13-14 で自己保持）→ サーマルの b 接点 → MC1 のコイル
wire KIV 1.25sq red {
  R2:  <R2> -- PB1.1
  101: PB1.2 -- PB2.3 -- MC1.13
  102: PB2.4 -- MC1.14 -- THR1.95
  103: THR1.96 -- MC1.A1 -- PL2.X1
  S2:  <S2> -- MC1.A2 -- PL2.X2
}
`,
};
