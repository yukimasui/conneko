import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { circuitTemplates } from '../templates';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const RULES = ['coil-always-on', 'overload-contact-unused', 'overload-contact-bypass', 'overload-setting', 'estop-bypass', 'estop-restart'];

/** 配線言語で書いた図面の、操作回路の指摘 */
const issuesOf = (source: string) => {
  const r = readSource(source, options);
  expect(r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
  return r.issues.filter((i) => RULES.includes(i.rule));
};
const rulesOf = (source: string) => issuesOf(source).map((i) => i.rule);
const template = (id: string) => circuitTemplates.find((t) => t.id === id)!.source;

/** 主回路（電源 → 遮断器 → 電磁接触器 → サーマルリレー → モーター）と、操作回路用のサーキットプロテクタ */
const main = (heater = 3.6) => `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
MC1 = mitsubishi.s-t10.ac200v
THR1 = mitsubishi.th-t18(heater=${heater})
M1 = generic.motor.3p(ratedCurrent=3.6)
PB1 = fuji.ar22f0r-11(color=R)
PB2 = fuji.ar22f0r-11(color=G)
wire KIV 3.5sq black {
  PS1.[R, S, T] -- ELB1.[1, 3, 5]
  ELB1.[2, 4, 6] -- MC1.[1/L1, 3/L2, 5/L3]
  MC1.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]
  THR1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
  ELB1.[2, 4] -- CP1.[1, 3]
}
PS1.PE -- M1.E  green 3.5sq
`;
/** 停止 → 運転（自己保持）→ サーマルの b 接点 → コイル */
const control = `wire KIV 1.25sq red {
  CP1.2 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- THR1.95
  THR1.96 -- MC1.A1
  CP1.4 -- MC1.A2
}
`;

describe('電磁接触器のコイルが、電源を入れると同時に励磁される', () => {
  it('コイルをサーキットプロテクタに直結すると警告する', () => {
    const src = `${main()}wire KIV 1.25sq red {\n  CP1.2 -- THR1.95\n  THR1.96 -- MC1.A1\n  CP1.4 -- MC1.A2\n}\n`;
    const issues = issuesOf(src);
    expect(issues.map((i) => i.rule)).toEqual(['coil-always-on']);
    expect(issues[0].severity).toBe('warning');
    expect(issues[0].message).toContain('MC1: コイルに、電源を入れると同時に電圧がかかります');
  });

  it('運転ボタンに b 接点を使っても警告する（押さなくても回る）', () => {
    const src = `${main()}${control.replace('PB1.2 -- PB2.3 -- MC1.13', 'PB1.2 -- PB2.1 -- MC1.13').replace('PB2.4 -- MC1.14', 'PB2.2 -- MC1.14')}`;
    expect(rulesOf(src)).toContain('coil-always-on');
  });

  it('停止（b 接点）→ 運転（a 接点）と自己保持の回路には出ない', () => {
    expect(rulesOf(`${main()}${control}`)).toEqual([]);
  });
});

describe('サーマルリレーの接点', () => {
  it('95-96 をどこにもつないでいないと警告する', () => {
    const src = `${main()}${control.replace('PB2.4 -- MC1.14 -- THR1.95', 'PB2.4 -- MC1.14 -- MC1.A1').replace('  THR1.96 -- MC1.A1\n', '')}`;
    const issues = issuesOf(src);
    expect(issues.map((i) => i.rule)).toEqual(['overload-contact-unused']);
    expect(issues[0].severity).toBe('warning');
    expect(issues[0].message).toContain('THR1: 過負荷で開く b 接点 95-96 が、どの回路にも入っていません');
  });

  it('95-96 を配線していても、コイルの回路に直列でなければ注意する', () => {
    // 95-96 を表示灯の回路に使い、コイルは 95-96 を通らない
    const src = `${main()}PL1 = generic.pilot-lamp.ac(voltage=200)
wire KIV 1.25sq red {
  CP1.2 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- MC1.A1
  CP1.4 -- MC1.A2
  PB1.1 -- THR1.95
  THR1.96 -- PL1.X1
  MC1.A2 -- PL1.X2
}
`;
    const issues = issuesOf(src);
    expect(issues.map((i) => i.rule)).toEqual(['overload-contact-bypass']);
    expect(issues[0].severity).toBe('info');
    expect(issues[0].message).toContain('MC1 のコイルの回路に直列に入っていません');
  });

  it('電磁開閉器（接触器とサーマルリレーの一体形）でも同じに見る', () => {
    const head = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
MS1 = mitsubishi.mso-t10.ac200v(heater=3.6)
M1 = generic.motor.3p(ratedCurrent=3.6)
PB1 = fuji.ar22f0r-11(color=R)
PB2 = fuji.ar22f0r-11(color=G)
wire KIV 3.5sq black {
  PS1.[R, S, T] -- ELB1.[1, 3, 5]
  ELB1.[2, 4, 6] -- MS1.[1/L1, 3/L2, 5/L3]
  MS1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
  ELB1.[2, 4] -- CP1.[1, 3]
}
PS1.PE -- M1.E  green 3.5sq
`;
    const good = `${head}wire KIV 1.25sq red {
  CP1.2 -- PB1.1
  PB1.2 -- PB2.3 -- MS1.13
  PB2.4 -- MS1.14 -- MS1.95
  MS1.96 -- MS1.A1
  CP1.4 -- MS1.A2
}
`;
    expect(rulesOf(good)).toEqual([]);
    const bad = good.replace('PB2.4 -- MS1.14 -- MS1.95', 'PB2.4 -- MS1.14 -- MS1.A1').replace('  MS1.96 -- MS1.A1\n', '');
    expect(rulesOf(bad)).toEqual(['overload-contact-unused']);
  });
});

describe('サーマルリレーのヒーター呼びと、電動機の定格電流', () => {
  it('定格電流 3.6A の電動機にヒーター呼び 9A は警告し、合う呼びを示す', () => {
    const issues = issuesOf(`${main(9)}${control}`);
    expect(issues.map((i) => i.rule)).toEqual(['overload-setting']);
    expect(issues[0].message).toContain('THR1: ヒーター呼び 9A は、M1 の定格電流 3.6A に合っていません');
    expect(issues[0].message).toContain('3.6A が合います');
  });

  it('整定の範囲に入る呼びには出ない', () => {
    expect(rulesOf(`${main(3.6)}${control}`)).toEqual([]);
  });
});

describe('安全出力（非常停止）で電動機が切れるか', () => {
  const base = ['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay'].map(template).join('\n');

  it('受電 + DC24V 電源 + 非常停止 + 始動のテンプレートは、そのまま組み合わせて指摘なし（主回路も操作回路も切れる）', () => {
    expect(rulesOf(`${base}\n${template('dol-starter')}\n${template('reversing-starter')}`)).toEqual([]);
  });

  it('電動機の主回路を、安全出力で切る接触器の手前（R1/S1/T1）から取ると警告する', () => {
    const starter = template('dol-starter').replace('<R3>', '<R1>').replace('<S3>', '<S1>').replace('<T3>', '<T1>');
    const issues = issuesOf(`${base}\n${starter}`);
    expect(issues.map((i) => i.rule)).toEqual(['estop-bypass']);
    expect(issues[0].severity).toBe('warning');
    expect(issues[0].message).toContain('M1: SR1 の安全出力が切れても、電源につながったままです');
    expect(issues[0].message).toContain('MC4・MC5');
  });

  it('主回路は切れても、操作回路を切れない電源（R2/S2）から取ると、解除したときの再始動を注意する', () => {
    const starter = template('dol-starter').replace('<R4>', '<R2>').replace('<S4>', '<S2>');
    const issues = issuesOf(`${base}\n${starter}`);
    expect(issues.map((i) => i.rule)).toEqual(['estop-restart']);
    expect(issues[0].severity).toBe('info');
    expect(issues[0].message).toContain('MC1: SR1 の安全出力が切れても、コイルの回路には電圧が残ります');
  });

  it('安全出力で切る接触器の下流から受電する DC 電源でコイルを動かす回路は、切れるものとして扱う', () => {
    // 操作回路を DC24V にし、その DC 電源を R4/S4（遮断後）から受電する
    const src = `${base}
PSU2 = generic.psu.dc24v(outputCurrent=5)
MCCB1 = mitsubishi.nf32-sv.3p(ratedCurrent=10)
MC1 = mitsubishi.sd-t12.dc24v
THR1 = mitsubishi.th-t18(heater=3.6)
M1 = generic.motor.3p(ratedCurrent=3.6)
PB1 = fuji.ar22f0r-11(color=R)
PB2 = fuji.ar22f0r-11(color=G)
wire KIV 1.25sq red {
  <R4> -- PSU2.L
  <S4> -- PSU2.N
}
PSU2.PE -- <E>  green 2sq
wire KIV 3.5sq black {
  <R3> -- MCCB1.1
  <S3> -- MCCB1.3
  <T3> -- MCCB1.5
}
wire KIV 2sq black {
  MCCB1.[2, 4, 6] -- MC1.[1/L1, 3/L2, 5/L3]
  MC1.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]
  THR1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
}
<E> -- M1.E  green 2sq
wire KIV 0.75sq blue {
  PSU2.+V1 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- THR1.95
  THR1.96 -- MC1.A1
  PSU2.-V1 -- MC1.A2
}
`;
    expect(rulesOf(src)).toEqual([]);
  });

  it('安全機器のない図面には出ない', () => {
    expect(rulesOf(`${main()}${control}`)).toEqual([]);
  });
});
