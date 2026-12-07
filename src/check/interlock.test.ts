import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { sampleDiagram } from '../model/sample';
import { circuitTemplates } from '../templates';
import { checkDiagram } from './checkDiagram';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const interlock = (source: string) => {
  const r = readSource(source, options);
  expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  return r.issues.filter((i) => i.rule === 'interlock-missing');
};

/** 正逆転の主回路と操作回路。control に、コイルまでの配線を書く */
const reversing = (control: string) => `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=10)
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
MCF = mitsubishi.s-t21.ac200v
MCR = mitsubishi.s-t21.ac200v
THR1 = mitsubishi.th-t18(heater=3.6)
M1 = generic.motor.3p(ratedCurrent=3.6)
PB0 = fuji.ar22f0r-11(color=R)
PBF = fuji.ar22f0r-11(color=G)
PBR = fuji.ar22f0r-11(color=G)
wire KIV 2sq black {
  [R, S, T]: PS1.[R, S, T] -- ELB1.[1, 3, 5]
  [R1, S1, T1]: ELB1.[2, 4, 6] -- MCF.[1/L1, 3/L2, 5/L3]
  [R1, S1, T1]: ELB1.[2, 4, 6] -- MCR.[5/L3, 3/L2, 1/L1]
  [U1, V1, W1]: MCF.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]
  [U1, V1, W1]: MCR.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]
  [U, V, W]: THR1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
  [R1, S1]: ELB1.[2, 4] -- CP1.[1, 3]
}
E: PS1.PE -- M1.E  green 2sq
wire KIV 1.25sq red {
  R2: CP1.2 -- PB0.1
  1: PB0.2 -- THR1.95
  2: THR1.96 -- PBF.3 -- MCF.13 -- PBR.3 -- MCR.13
${control}
  S2: CP1.4 -- MCF.A2 -- MCR.A2
}
`;

describe('インタロックの検査（interlock-missing）', () => {
  it('相手の補助 b 接点をコイルの回路に直列に入れていれば、指摘しない', () => {
    const ok = reversing(`  3: PBF.4 -- MCF.14 -- MCR.21
  4: MCR.22 -- MCF.A1
  5: PBR.4 -- MCR.14 -- MCF.21
  6: MCF.22 -- MCR.A1`);
    expect(interlock(ok)).toEqual([]);
  });

  it('インタロックがなければ、2 台の名前と、同時に動作したときに起きることを知らせる', () => {
    const none = reversing(`  3: PBF.4 -- MCF.14 -- MCF.A1
  5: PBR.4 -- MCR.14 -- MCR.A1`);
    const found = interlock(none);
    expect(found).toHaveLength(1);
    expect(found[0].severity).toBe('warning');
    expect(found[0].devices).toEqual(['MCF', 'MCR']);
    expect(found[0].message).toContain('MCF と MCR が同時に動作すると短絡します');
    expect(found[0].message).toContain('MCF・MCR のどちらのコイルの回路にも、相手の b 接点が入っていません');
  });

  it('片方だけに入れているときは、入っていない側を言う', () => {
    const half = reversing(`  3: PBF.4 -- MCF.14 -- MCR.21
  4: MCR.22 -- MCF.A1
  5: PBR.4 -- MCR.14 -- MCR.A1`);
    const found = interlock(half);
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain('MCR のコイルの回路に、MCF の b 接点が入っていません');
  });

  it('サーマルリレーの接点（コイルで動かない接点）は、インタロックとみなさない', () => {
    // 電磁開閉器（接触器＋サーマル）の 95-96 を、相手のコイルの回路に入れただけ
    const src = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=10)
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
MSF = mitsubishi.mso-t10.ac200v(heater=3.6)
MSR = mitsubishi.mso-t10.ac200v(heater=3.6)
M1 = generic.motor.3p(ratedCurrent=3.6)
PBF = fuji.ar22f0r-11(color=G)
PBR = fuji.ar22f0r-11(color=G)
wire KIV 2sq black {
  [R, S, T]: PS1.[R, S, T] -- ELB1.[1, 3, 5]
  [R1, S1, T1]: ELB1.[2, 4, 6] -- MSF.[1/L1, 3/L2, 5/L3]
  [R1, S1, T1]: ELB1.[2, 4, 6] -- MSR.[5/L3, 3/L2, 1/L1]
  [U, V, W]: MSF.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
  [U, V, W]: MSR.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
  [R1, S1]: ELB1.[2, 4] -- CP1.[1, 3]
}
E: PS1.PE -- M1.E  green 2sq
wire KIV 1.25sq red {
  R2: CP1.2 -- PBF.3 -- PBR.3
  3: PBF.4 -- MSR.95
  4: MSR.96 -- MSF.A1
  5: PBR.4 -- MSF.95
  6: MSF.96 -- MSR.A1
  S2: CP1.4 -- MSF.A2 -- MSR.A2
}
`;
    expect(interlock(src)).toHaveLength(1);
  });

  it('同時に動作しても短絡しない 2 台（別々のモーター）には、指摘しない', () => {
    const src = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=15)
MC1 = mitsubishi.s-t10.ac200v
MC2 = mitsubishi.s-t10.ac200v
M1 = generic.motor.3p(ratedCurrent=3.6)
M2 = generic.motor.3p(ratedCurrent=3.6)
wire KIV 2sq black {
  [R, S, T]: PS1.[R, S, T] -- ELB1.[1, 3, 5]
  [R1, S1, T1]: ELB1.[2, 4, 6] -- MC1.[1/L1, 3/L2, 5/L3]
  [R1, S1, T1]: ELB1.[2, 4, 6] -- MC2.[1/L1, 3/L2, 5/L3]
  [U1, V1, W1]: MC1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
  [U2, V2, W2]: MC2.[2/T1, 4/T2, 6/T3] -- M2.[U, V, W]
  R1: ELB1.2 -- MC1.A1 -- MC2.A1
  S1: ELB1.4 -- MC1.A2 -- MC2.A2
}
`;
    expect(interlock(src)).toEqual([]);
  });

  it('見本の図面と、回路テンプレートには指摘が出ない', () => {
    expect(checkDiagram(sampleDiagram, getDeviceDefinition).filter((i) => i.rule === 'interlock-missing')).toEqual([]);
    for (const t of circuitTemplates) expect(interlock(t.source), t.id).toEqual([]);
  });
});
