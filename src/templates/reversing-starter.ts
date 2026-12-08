import type { CircuitTemplate } from './types';

/**
 * 正逆転（三相モーター）。電磁接触器 2 台（正転 MC2・逆転 MC3）で電源の 2 相（S と T）を入れ替える。
 * 主回路は R3/S3/T3（非常停止で遮断される三相）→ 分岐のブレーカー MCCB2 → MC2・MC3。
 * 操作回路（AC200V、R4/S4。非常停止で切れる）: サーマルの b 接点 → 停止（b 接点）→ 正転・逆転ボタン（a 接点）と各 MC の補助 a 接点で自己保持 →
 * 相手のボタンの b 接点（ボタンのインタロック）→ 相手の MC の補助 b 接点（電気的インタロック）→ 各 MC のコイル。
 * 実機では、機械的インタロック付きの可逆形の電磁接触器（S-2×T12 など）を選ぶ。
 */
export const reversingStarter: CircuitTemplate = {
  id: 'reversing-starter',
  name: '正逆転（三相モーター）',
  description:
    '分岐のブレーカーと電磁接触器 2 台で正転・逆転する三相モーターの主回路と、停止・正転・逆転ボタン、自己保持、ボタンと補助 b 接点のインタロック。受電の回路のリンク R1/S1/T1（主回路）・R2/S2（操作回路 AC200V）と、E（接地）につなぐ。非常停止を使うときは、先に「非常停止」を入れておく（入れてあれば、非常停止で切れる R3/S3/T3・R4/S4 につなぐ）。',
  keywords: ['正逆転', '正転', '逆転', 'リバース', 'リバーシブル', 'インタロック', 'MC', '電磁接触器', 'モーター', 'サーマル', '自己保持'],
  category: 'motor',
  needs: ['R3', 'S3', 'T3', 'E', 'R4', 'S4'],
  provides: [],
  fallback: {
    links: { R3: 'R1', S3: 'S1', T3: 'T1', R4: 'R2', S4: 'S2' },
    note: '非常停止の回路がまだないので、主幹の二次側（R1/S1/T1）と制御電源（R2/S2）から受電するようにつなぎました。非常停止で切る回路にするには、「非常停止（セーフティリレー + 接触器 2 台）」を先に入れてから、この回路を入れます（R3/S3/T3・R4/S4 につながります）。',
  },
  source: `// 正逆転（ボタンと補助接点のインタロック付き）
// 非常停止の回路（R3/S3/T3・R4/S4 を出す）を使わないときは、リンクの R3・S3・T3 を R1・S1・T1 に、R4・S4 を R2・S2 に書き換える
MCCB2 = mitsubishi.nf32-sv.3p(ratedCurrent=10) at 25,0 "モーター分岐"
MC2  = mitsubishi.s-t12.ac200v at 0,330 "正転"
MC3  = mitsubishi.s-t12.ac200v at 130,330 "逆転"
THR2 = mitsubishi.th-t18(heater=3.6) at 85,690
M2   = generic.motor.3p(ratedCurrent=3.6) at 8,890 "駆動モーター"
PB3  = fuji.ar22f0r-11(color=R) at 420,360 "停止"
PB4  = fuji.ar22f0r-11(color=G) at 250,530 "正転"
PB5  = fuji.ar22f0r-11(color=Y) at 470,530 "逆転"

// 主回路: 非常停止で遮断される三相 → 分岐のブレーカー（10A）
wire KIV 3.5sq black {
  T3: <T3> -- MCCB2.5
  S3: <S3> -- MCCB2.3
  R3: <R3> -- MCCB2.1
}
// 正転 MC2 は R-S-T のまま、逆転 MC3 は S と T を入れ替えてサーマルリレーへ
wire KIV 2sq black {
  R6: MCCB2.2 -- MC2.1/L1 -- MC3.1/L1
  S6: MCCB2.4 -- MC2.3/L2 -- MC3.3/L2
  T6: MCCB2.6 -- MC2.5/L3 -- MC3.5/L3
  U2: MC2.2/T1 -- THR2.1/L1
  V2: MC2.4/T2 -- THR2.3/L2
  W2: MC2.6/T3 -- THR2.5/L3
  U2: MC3.2/T1 -- THR2.1/L1
  W2: MC3.4/T2 -- THR2.5/L3
  V2: MC3.6/T3 -- THR2.3/L2
  U3: THR2.2/T1 -- M2.U
  V3: THR2.4/T2 -- M2.V
  W3: THR2.6/T3 -- M2.W
}
E: <E> -- M2.E  green 2sq

// 操作回路（AC200V）: サーマルの b 接点 → 停止 → 正転・逆転（自己保持）→ 相手のボタンの b 接点 → 相手の MC の b 接点 → コイル
wire KIV 1.25sq red {
  R4:  <R4> -- THR2.95
  201: THR2.96 -- PB3.1
  202: PB3.2 -- PB4.3 -- PB5.3 -- MC2.13 -- MC3.13
  203: PB4.4 -- MC2.14 -- PB5.1
  204: PB5.4 -- MC3.14 -- PB4.1
  205: PB5.2 -- MC3.21
  206: PB4.2 -- MC2.21
  207: MC3.22 -- MC2.A1
  208: MC2.22 -- MC3.A1
  S4:  <S4> -- MC2.A2 -- MC3.A2
}
`,
};
