import type { CircuitTemplate } from './types';

/**
 * 直入れ始動（三相モーター）。examples/motor-starter.cnk がもと。
 * 主回路: R3/S3/T3（非常停止で遮断される三相）→ 分岐のブレーカー MCCB1 → 電磁接触器 MC1 → サーマルリレー THR1 → モーター M1（接地は E）。
 * 操作回路（AC200V、R4/S4。非常停止で切れる）: 停止（b 接点）→ 運転（a 接点）と MC1 の補助 a 接点で自己保持 → サーマルの b 接点 → MC1 のコイル。
 * 運転表示灯（AC200V）は MC1 のコイルと並列。
 */
export const dolStarter: CircuitTemplate = {
  id: 'dol-starter',
  name: '直入れ始動（三相モーター）',
  description:
    '分岐のブレーカー・電磁接触器・サーマルリレー・モーターの主回路と、停止・運転ボタンの自己保持回路、運転表示灯。受電の回路のリンク R1/S1/T1（主回路）・R2/S2（操作回路 AC200V）と、E（接地）につなぐ。非常停止を使うときは、先に「非常停止」を入れておく（入れてあれば、非常停止で切れる R3/S3/T3・R4/S4 につなぐ）。',
  keywords: ['直入れ', 'じか入れ', '直入れ始動', 'DOL', '始動', 'モーター', '電動機', 'MC', '電磁接触器', 'サーマル', '自己保持', '運転', '停止'],
  category: 'motor',
  needs: ['R3', 'S3', 'T3', 'E', 'R4', 'S4'],
  provides: [],
  fallback: {
    links: { R3: 'R1', S3: 'S1', T3: 'T1', R4: 'R2', S4: 'S2' },
    note: '非常停止の回路がまだないので、主幹の二次側（R1/S1/T1）と制御電源（R2/S2）から受電するようにつなぎました。非常停止で切る回路にするには、「非常停止（セーフティリレー + 接触器 2 台）」を先に入れてから、この回路を入れます（R3/S3/T3・R4/S4 につながります）。',
  },
  source: `// 直入れ始動（自己保持回路）
// 非常停止の回路（R3/S3/T3・R4/S4 を出す）を使わないときは、リンクの R3・S3・T3 を R1・S1・T1 に、R4・S4 を R2・S2 に書き換える
MCCB1 = mitsubishi.nf32-sv.3p(ratedCurrent=10) at -40,0 "モーター分岐"
MC1  = mitsubishi.s-t10.ac200v at 0,330
THR1 = mitsubishi.th-t18(heater=3.6) at 0,560
M1   = generic.motor.3p(ratedCurrent=3.6) at -77,760 "駆動モーター"
PB1  = fuji.ar22f0r-11(color=R) at 170,330 "停止"
PB2  = fuji.ar22f0r-11(color=G) at 134,520 "運転"
PL2  = generic.pilot-lamp.ac(voltage=200, lensColor=red) at 330,630 "運転表示"

// 主回路: 非常停止で遮断される三相 → 分岐のブレーカー（10A）→ 電磁接触器 → サーマルリレー → モーター
wire KIV 3.5sq black {
  T3: <T3> -- MCCB1.5
  S3: <S3> -- MCCB1.3
  R3: <R3> -- MCCB1.1
}
wire KIV 2sq black {
  R5: MCCB1.2 -- MC1.1/L1
  S5: MCCB1.4 -- MC1.3/L2
  T5: MCCB1.6 -- MC1.5/L3
  U1: MC1.2/T1 -- THR1.1/L1
  V1: MC1.4/T2 -- THR1.3/L2
  W1: MC1.6/T3 -- THR1.5/L3
  U: THR1.2/T1 -- M1.U
  V: THR1.4/T2 -- M1.V
  W: THR1.6/T3 -- M1.W
}
E: <E> -- M1.E  green 2sq

// 操作回路（AC200V）: 停止 → 運転（MC1 の 13-14 で自己保持）→ サーマルの b 接点 → MC1 のコイル
wire KIV 1.25sq red {
  R4:  <R4> -- PB1.1
  101: PB1.2 -- PB2.3 -- MC1.13
  102: PB2.4 -- MC1.14 -- THR1.95
  103: THR1.96 -- MC1.A1 -- PL2.X1
  S4:  <S4> -- MC1.A2 -- PL2.X2
}
`,
};
