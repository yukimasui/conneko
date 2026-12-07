import type { CircuitTemplate } from './types';

/**
 * 受電: 三相 AC200V 電源 → 漏電遮断器（主幹）→ 主電源 R1/S1/T1。
 * 漏電遮断器の二次側から、操作回路用のサーキットプロテクタ（2P）→ R2/S2（AC200V）を分ける。
 * 電線の太さは examples/conveyor.cnk と同じ（主幹 20A に 3.5sq、操作回路 3A に 1.25sq）。
 */
export const incoming3p200v: CircuitTemplate = {
  id: 'incoming-3p200v',
  name: '受電（三相 AC200V・漏電遮断器）',
  description:
    '三相 AC200V 電源と漏電遮断器（主幹 20A）、操作回路用のサーキットプロテクタ（3A）。リンク R1/S1/T1（三相の主電源）、E（接地）、R2/S2（操作回路 AC200V）を出す。',
  keywords: ['受電', '電源', '主幹', '漏電遮断器', '漏電ブレーカー', 'ELB', 'ブレーカー', 'サーキットプロテクタ', 'CP', '三相200V', '接地', 'アース'],
  category: 'power',
  needs: [],
  provides: ['R1', 'S1', 'T1', 'E', 'R2', 'S2'],
  source: `// 受電（三相 AC200V → 漏電遮断器 → 主電源 R1/S1/T1、操作回路用 CP → R2/S2）
PS1  = generic.power-source.3p200v at 0,0 "三相 AC200V 受電"
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20) at -10,190 "主幹"
CP1  = mitsubishi.cp30-ba.2p(ratedCurrent=3) at 300,490 "操作回路用"

// 電源 → 漏電遮断器
wire KIV 3.5sq black {
  R: PS1.R -- ELB1.1
  S: PS1.S -- ELB1.3
  T: PS1.T -- ELB1.5
}

// 漏電遮断器の二次側: 三相の主電源と、操作回路用の分岐
wire KIV 3.5sq black {
  T1: ELB1.6 -- <T1>
  S1: ELB1.4 -- <S1>
  R1: ELB1.2 -- <R1>
  R1: ELB1.2 -- CP1.1
  S1: ELB1.4 -- CP1.3
}

// 操作回路（AC200V）。電源から分岐した配線なので黒（制御回路の赤は、接点・コイルへ入ってから）
wire KIV 1.25sq black {
  S2: CP1.4 -- <S2>
  R2: CP1.2 -- <R2>
}

// 接地
wire KIV 3.5sq green {
  E: PS1.PE -- <E>
}
`,
};
