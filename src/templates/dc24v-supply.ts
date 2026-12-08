import type { CircuitTemplate } from './types';

/**
 * DC24V 電源: 制御電源 R2/S2（AC200V）→ スイッチング電源（5A）→ P24（+24V）/ N24（0V）。
 * 出力側に電源表示灯（緑）を付け、電源の金属ケースは E（接地）へ。
 */
export const dc24vSupply: CircuitTemplate = {
  id: 'dc24v-supply',
  name: 'DC24V 電源',
  description:
    'スイッチング電源（DC24V 5A）と電源表示灯。リンク R2/S2（制御電源 AC200V）から受電し、P24（+24V）・N24（0V）を出す。接地は E。',
  keywords: ['DC24V', '24V', '直流電源', 'スイッチング電源', 'PSU', '電源', 'P24', 'N24'],
  category: 'power',
  needs: ['R2', 'S2', 'E'],
  provides: ['P24', 'N24'],
  source: `// DC24V 電源（R2/S2 → スイッチング電源 → P24/N24）
PSU1 = generic.psu.dc24v(outputCurrent=5) at 120,0 "DC24V 電源"
PL1  = generic.pilot-lamp.dc24v(lensColor=green) at -60,300 "DC24V 電源表示"
// 出力のリンク（縦。出力端子の下に置く）
LK1  = generic.link(name=P24, side=top) at 124,215
LK2  = generic.link(name=N24, side=top) at 161,215

// 接地
wire KIV 2sq green {
  E: PSU1.PE -- <E>
}

// 受電（AC200V。サーキットプロテクタの二次側なので制御回路の色）
wire KIV 1.25sq red {
  S2: <S2> -- PSU1.N
  R2: <R2> -- PSU1.L
}

// 出力（DC24V）
wire KIV 1.25sq blue {
  N24: PSU1.-V1 -- LK2.T
  P24: PSU1.+V1 -- LK1.T
}

// 電源表示灯
wire KIV 0.75sq blue {
  P24: PSU1.+V2 -- PL1.X1
  N24: PSU1.-V2 -- PL1.X2
}
`,
};
