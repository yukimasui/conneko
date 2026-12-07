import type { CircuitTemplate } from './types';

/**
 * 非常停止とセーフティリレーユニットで主回路を遮断する（安全カテゴリ 4 / PLe 相当の 2 チャンネル構成）。
 * - 非常停止スイッチ EMG1（IDEC XW1E-BV402MR、b 接点 2 回路・直接開路）を、セーフティリレー SR1（オムロン G9SA-301）の
 *   2 つの入力（T11→T12、T21→T22）へ別々の接点でつなぐ。
 * - 安全出力 13-14・23-24 が、直列にした電磁接触器 MC4・MC5（ミラー接点付き SD-T12 DC24V）のコイルを別々に駆動する。
 * - 手動リセット: T31 → リセットボタン PB6 → MC4・MC5 のミラー接点（b 接点）の直列（EDM。接触器の溶着を監視）→ T32。A-B は開放のまま。
 * 主回路は R1/S1/T1 → MC4 → MC5 → R3/S3/T3（非常停止で遮断される三相）。
 * 操作回路の電源も、遮断した後の R3/S3 からサーキットプロテクタ CP2 を通して R4/S4（AC200V）として出す。
 * 電動機の回路（直入れ始動・正逆転）は主回路を R3/S3/T3、操作回路を R4/S4 から受電するので、非常停止で主回路も自己保持も切れ、
 * リセットしただけでは再び動かない。セーフティリレーと DC24V 電源は、遮断されない側（R2/S2・P24/N24）から受電する。
 */
export const estopSafetyRelay: CircuitTemplate = {
  id: 'estop-safety-relay',
  name: '非常停止（セーフティリレー + 接触器 2 台）',
  description:
    '非常停止スイッチ・セーフティリレーユニット・リセットボタンと、主回路に直列に入れた電磁接触器 2 台（EDM 付き）。主電源 R1/S1/T1 を遮断して、電動機の回路へ R3/S3/T3（主回路）と R4/S4（操作回路 AC200V）を出す。制御電源は P24/N24。PLC の出力で機器を動かすときは、SR1 の補助出力 41-42 を PLC の入力につなぎ、非常停止の間は出力を切る。',
  keywords: ['非常停止', 'エマージェンシー', '非常停止スイッチ', 'セーフティ', 'セーフティリレー', '安全リレー', '安全回路', 'G9SA', 'EDM', 'リセット', '遮断', 'EMG'],
  category: 'safety',
  needs: ['R1', 'S1', 'T1', 'E', 'P24', 'N24'],
  provides: ['R3', 'S3', 'T3', 'R4', 'S4'],
  source: `// 非常停止 → セーフティリレー → 接触器 2 台（主回路の遮断）
EMG1 = idec.xw1e-bv402mr at 0,230 "非常停止"
SR1  = omron.g9sa-301 at 330,200 "セーフティリレー"
PB6  = fuji.ar22f0r-11(color=B) at 0,470 "リセット"
MC4  = mitsubishi.sd-t12.dc24v at 560,0 "遮断 1"
MC5  = mitsubishi.sd-t12.dc24v at 560,250 "遮断 2"
CP2  = mitsubishi.cp30-ba.2p(ratedCurrent=3) at 760,470 "操作回路用"

// セーフティリレーの電源（DC24V）
wire KIV 0.75sq blue {
  P24: <P24> -- SR1.A1
  N24: <N24> -- SR1.A2
}

// 非常停止の 2 回路（CH1: T11→T12、CH2: T21→T22）
wire KIV 0.75sq blue {
  801: SR1.T11 -- EMG1.21
  802: EMG1.22 -- SR1.T12
  803: SR1.T21 -- EMG1.41
  804: EMG1.42 -- SR1.T22
}

// 手動リセットと EDM: T31 → リセットボタン → MC4・MC5 のミラー接点 → T32
wire KIV 0.75sq blue {
  805: SR1.T31 -- PB6.3
  806: PB6.4 -- MC4.21
  807: MC4.22 -- MC5.21
  808: MC5.22 -- SR1.T32
}

// 安全出力 → 接触器のコイル
wire KIV 0.75sq blue {
  P24: <P24> -- [SR1.13, SR1.23]
  809: SR1.14 -- MC4.A1
  810: SR1.24 -- MC5.A1
  N24: <N24> -- [MC4.A2, MC5.A2]
}

// 保護接地（セーフティリレーの PE）
E: SR1.PE -- <E>  green 2sq

// 主回路: R1/S1/T1 → MC4 → MC5 → R3/S3/T3
wire KIV 3.5sq black {
  T1: <T1> -- MC4.5/L3
  S1: <S1> -- MC4.3/L2
  R1: <R1> -- MC4.1/L1
  R30: MC4.2/T1 -- MC5.1/L1
  S30: MC4.4/T2 -- MC5.3/L2
  T30: MC4.6/T3 -- MC5.5/L3
  T3: MC5.6/T3 -- <T3>
  S3: MC5.4/T2 -- <S3>
  R3: MC5.2/T1 -- <R3>
  R3: MC5.2/T1 -- CP2.1
  S3: MC5.4/T2 -- CP2.3
}

// 操作回路（AC200V）。遮断した後から取るので、非常停止で自己保持も切れる
wire KIV 1.25sq red {
  S4: CP2.4 -- <S4>
  R4: CP2.2 -- <R4>
}
`,
};
