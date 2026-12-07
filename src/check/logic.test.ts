import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { resolveDevice } from '../devices/resolve';
import { coilSurgeSuppressed, hasInductiveCoil } from '../devices/surge';
import { readSource } from '../io/source';
import { circuitTemplates } from '../templates';
import { loadLogic, loadName } from './logic';
import { buildModel } from './model';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const read = (source: string) => {
  const r = readSource(source, options);
  expect(r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
  return r;
};
/** 負荷の名前 → 読み返しの文 */
const logicOf = (source: string) => Object.fromEntries(loadLogic(buildModel(read(source).diagram, getDeviceDefinition, () => {})).map((l) => [loadName(l), l.text]));
const issuesOf = (source: string, rule: string) => read(source).issues.filter((i) => i.rule === rule);
const template = (id: string) => circuitTemplates.find((t) => t.id === id)!.source;

/** 主回路と、停止 → 運転（自己保持）→ サーマルの b 接点 → コイル */
const starter = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
MC1 = mitsubishi.s-t10.ac200v
THR1 = mitsubishi.th-t18(heater=3.6)
M1 = generic.motor.3p(ratedCurrent=3.6)
PB1 = fuji.ar22f0r-11(color=R)
PB2 = fuji.ar22f0r-11(color=G)
PL1 = generic.pilot-lamp.ac(voltage=200)
wire KIV 3.5sq black {
  PS1.[R, S, T] -- ELB1.[1, 3, 5]
  ELB1.[2, 4, 6] -- MC1.[1/L1, 3/L2, 5/L3]
  MC1.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]
  THR1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
  ELB1.[2, 4] -- CP1.[1, 3]
}
PS1.PE -- M1.E  green 3.5sq
wire KIV 1.25sq red {
  CP1.2 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- THR1.95
  THR1.96 -- MC1.A1
  CP1.4 -- MC1.A2
}
`;
/** 表示灯を、コイルと並列につなぐ */
const lampOnCoil = `wire KIV 1.25sq red {
  MC1.A1 -- PL1.X1
  MC1.A2 -- PL1.X2
}
`;

describe('動きの読み返し（負荷ごとの、電圧のかかる条件）', () => {
  it('自己保持回路: 停止の b 接点 かつ サーマルの b 接点 かつ（接触器の a 接点 または 運転の a 接点）', () => {
    const logic = logicOf(`${starter}${lampOnCoil}`);
    expect(logic.MC1).toBe('PB1(b) かつ THR1(b) かつ（MC1(a) または PB2(a)）');
    // コイルと並列の表示灯は、コイルと同じ条件。電動機は、接触器の主接点
    expect(logic.PL1).toBe(logic.MC1);
    expect(logic.M1).toBe('MC1(a)');
  });

  it('PLC の出力で動かす負荷は「(出力)」、接点を通らない負荷は「常時」と書く。サージキラーは負荷として出さない', () => {
    const logic = logicOf(`PS1 = generic.power-source.1p100v
PSU1 = generic.psu.dc24v
PLC1 = keyence.kv-8000.cpu {
  OUT1 = keyence.kv-c32tc.output
}
TB2 = generic.mil-terminal-block.34p
OUT1.CN1 -- TB2.CN
CR1 = omron.my2n.dc24
SK1 = generic.surge-killer.diode
PL1 = generic.pilot-lamp.dc24v
PL2 = generic.pilot-lamp.dc24v
PS1.[L, N] -- PSU1.[L, N]
wire KIV 0.75sq blue {
  PSU1.+V1 -- <P24>
  PSU1.-V1 -- <N24>
  <P24> -- PLC1.24V+
  <N24> -- PLC1.24V-
  <N24> -- OUT1.COM0
  <P24> -- CR1.14
  OUT1.R000 -- CR1.13
  <P24> -- SK1.+
  CR1.13 -- SK1.-
  <P24> -- CR1.9
  CR1.5 -- PL1.X1
  <N24> -- PL1.X2
  <P24> -- PL2.X1
  <N24> -- PL2.X2
}
`);
    expect(logic.CR1).toBe('OUT1.R000(出力)');
    expect(logic.PL1).toBe('CR1(a)');
    expect(logic.PL2).toBe('常時（接点を通らずに、電源につながっています）');
    expect(logic.SK1).toBeUndefined();
  });

  it('非常停止の回路から受電する始動回路は、安全用の接触器の a 接点が条件に入る', () => {
    const base = ['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'dol-starter'].map(template).join('\n');
    const logic = logicOf(base);
    expect(logic.MC4).toBe('SR1(a)');
    expect(logic.M1).toBe('MC4(a) かつ MC5(a) かつ MC1(a)');
    expect(logic.MC1).toContain('MC4(a) かつ MC5(a)');
    expect(logic.MC1).toContain('（MC1(a) または PB2(a)）');
  });
});

describe('接点の端子につないだのに、接点で入り切りされない負荷（contact-not-switching）', () => {
  it('表示灯を補助 a 接点の電源側（13）につなぐと注意し、反対側の端子（14）を示す', () => {
    const wrong = `wire KIV 1.25sq red {
  MC1.13 -- PL1.X1
  CP1.4 -- PL1.X2
}
`;
    const issues = issuesOf(`${starter}${wrong}`, 'contact-not-switching');
    expect(issues.map((i) => i.severity)).toEqual(['info']);
    expect(issues[0].message).toContain('PL1: MC1 の接点 13-14 の端子 13 につないでありますが');
    expect(issues[0].message).toContain('いまの条件は「PB1(b)」です');
    expect(issues[0].message).toContain('接点の反対側の端子 14 につなぎます');
  });

  it('接点の負荷側（14）や、コイルの端子につないだ表示灯には出ない', () => {
    const right = `wire KIV 1.25sq red {
  MC1.14 -- PL1.X1
  CP1.4 -- PL1.X2
}
`;
    expect(issuesOf(`${starter}${right}`, 'contact-not-switching')).toEqual([]);
    expect(issuesOf(`${starter}${lampOnCoil}`, 'contact-not-switching')).toEqual([]);
  });
});

describe('接点・出力で切る DC のコイルのサージキラー（surge-missing）', () => {
  const plc = (relay: string, extra = '') => `PS1 = generic.power-source.1p100v
PSU1 = generic.psu.dc24v
PLC1 = keyence.kv-8000.cpu {
  OUT1 = keyence.kv-c32tc.output
}
TB2 = generic.mil-terminal-block.34p
OUT1.CN1 -- TB2.CN
CR1 = ${relay}
PS1.[L, N] -- PSU1.[L, N]
wire KIV 0.75sq blue {
  PSU1.+V1 -- <P24>
  PSU1.-V1 -- <N24>
  <P24> -- PLC1.24V+
  <N24> -- PLC1.24V-
  <N24> -- OUT1.COM0
  <P24> -- CR1.14
  OUT1.R000 -- CR1.13
${extra}}
`;

  it('サージキラーのない DC リレーのコイルを PLC の出力で切ると注意する。並列に付けると出ない', () => {
    const issues = issuesOf(plc('omron.my2n.dc24'), 'surge-missing');
    expect(issues.map((i) => i.severity)).toEqual(['info']);
    expect(issues[0].message).toContain('CR1: DC のコイルを接点・出力で切りますが、コイルと並列のサージキラーがありません');
    const withKiller = plc('omron.my2n.dc24', '  <P24> -- SK1.+\n  CR1.13 -- SK1.-\n').replace('CR1 = ', 'SK1 = generic.surge-killer.diode\nCR1 = ');
    expect(issuesOf(withKiller, 'surge-missing')).toEqual([]);
  });

  it('サージ吸収素子を内蔵した機器（説明に書いてある電磁弁・ソケット付きのリレー、直流操作の接触器）は内蔵とみなす', () => {
    const suppressed = (type: string) => coilSurgeSuppressed(getDeviceDefinition(type)!);
    expect(suppressed('smc.sy3120-5lz')).toBe(true);
    expect(suppressed('omron.g7sa-3a1b')).toBe(true);
    expect(suppressed('mitsubishi.sd-t12.dc24v')).toBe(true);
    expect(suppressed('omron.my2n.dc24')).toBe(false);
    // ソリッドステート・リレーと電子式のタイマーは、電磁石のコイルではないので対象外
    const inductive = (type: string) => {
      const def = getDeviceDefinition(type)!;
      return hasInductiveCoil(def, resolveDevice(def, {}).links);
    };
    expect(inductive('omron.my2n.dc24')).toBe(true);
    expect(inductive('omron.g3na-210b')).toBe(false);
    expect(inductive('omron.h3y-2.dc24')).toBe(false);
  });
});
