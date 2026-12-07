import type { CircuitTemplate } from './types';

/**
 * 正逆転（三相モーター）。電磁接触器 2 台（正転 MC2・逆転 MC3）で電源の 2 相（S と T）を入れ替える。
 * 操作回路（AC200V、R2/S2）: サーマルの b 接点 → 停止（b 接点）→ 正転・逆転ボタン（a 接点）と各 MC の補助 a 接点で自己保持 →
 * 相手の MC の補助 b 接点（電気的インタロック）→ 各 MC のコイル。
 */
export const reversingStarter: CircuitTemplate = {
  id: 'reversing-starter',
  name: '正逆転（三相モーター）',
  description:
    '電磁接触器 2 台で正転・逆転する三相モーターの主回路と、停止・正転・逆転ボタン、自己保持、補助 b 接点の電気的インタロック。リンク R1/S1/T1（主電源）・E（接地）・R2/S2（操作回路 AC200V）につなぐ。',
  keywords: ['正逆転', '正転', '逆転', 'リバース', 'リバーシブル', 'インタロック', 'MC', '電磁接触器', 'モーター', 'サーマル', '自己保持'],
  category: 'motor',
  needs: ['R1', 'S1', 'T1', 'E', 'R2', 'S2'],
  provides: [],
  source: `// 正逆転（電気的インタロック付き）
MC2  = mitsubishi.s-t12.ac200v at 0,0 "正転"
MC3  = mitsubishi.s-t12.ac200v at 130,0 "逆転"
THR2 = mitsubishi.th-t18(heater=3.6) at 85,360
M2   = generic.motor.3p(ratedCurrent=3.6) at 8,560 "駆動モーター"
PB3  = fuji.ar22f0r-11(color=R) at 420,30 "停止"
PB4  = fuji.ar22f0r-11(color=G) at 250,200 "正転"
PB5  = fuji.ar22f0r-11(color=Y) at 470,200 "逆転"

// 主回路: 正転 MC2 は R-S-T のまま、逆転 MC3 は S と T を入れ替えてサーマルリレーへ
wire KIV 3.5sq black {
  T1: <T1> -- [MC2.5/L3, MC3.5/L3]
  S1: <S1> -- [MC2.3/L2, MC3.3/L2]
  R1: <R1> -- [MC2.1/L1, MC3.1/L1]
}
wire KIV 3.5sq black {
  U2: MC2.2/T1 -- THR2.1/L1
  V2: MC2.4/T2 -- THR2.3/L2
  W2: MC2.6/T3 -- THR2.5/L3
  U2: MC3.2/T1 -- THR2.1/L1
  W2: MC3.4/T2 -- THR2.5/L3
  V2: MC3.6/T3 -- THR2.3/L2
}
wire KIV 2sq black {
  U3: THR2.2/T1 -- M2.U
  V3: THR2.4/T2 -- M2.V
  W3: THR2.6/T3 -- M2.W
}
E: <E> -- M2.E  green 2sq

// 操作回路（AC200V）
wire KIV 1.25sq red {
  R2:  <R2> -- THR2.95
  201: THR2.96 -- PB3.1
  202: PB3.2 -- PB4.3 -- PB5.3 -- MC2.13 -- MC3.13
  203: PB4.4 -- MC2.14 -- MC3.21
  204: PB5.4 -- MC3.14 -- MC2.21
  205: MC3.22 -- MC2.A1
  206: MC2.22 -- MC3.A1
  S2:  <S2> -- MC2.A2 -- MC3.A2
}
`,
};
