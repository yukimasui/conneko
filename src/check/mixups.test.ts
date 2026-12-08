import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { circuitTemplates } from '../templates';
import { buildModel } from './model';
import { createSimulator, operate, startSession } from './simulate';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const read = (source: string) => {
  const r = readSource(source, options);
  expect(r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
  return r;
};
const issuesOf = (source: string, rule: string) => read(source).issues.filter((i) => i.rule === rule);
const template = (id: string) => circuitTemplates.find((t) => t.id === id)!.source;
const MIXUPS = ['hold-other-device', 'one-sided-nc', 'sequence-hold-bypass', 'lamp-contact-mismatch', 'estop-not-to-plc'];
const mixups = (source: string) => read(source).issues.filter((i) => MIXUPS.includes(i.rule)).map((i) => `${i.severity} ${i.rule} ${i.devices[0]}`);

/** モーター 2 台の主回路（MC1・MC2 は補助 2a2b）。操作回路は control に書く */
const twoMotors = (control: string, extra = '') => `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
MC1 = mitsubishi.s-t21.ac200v
MC2 = mitsubishi.s-t21.ac200v
THR1 = mitsubishi.th-t18(heater=3.6)
THR2 = mitsubishi.th-t18(heater=3.6)
M1 = generic.motor.3p(ratedCurrent=3.6)
M2 = generic.motor.3p(ratedCurrent=3.6)
PB1 = fuji.ar22f0r-11(color=R) "M1 停止"
PB2 = fuji.ar22f0r-11(color=G) "M1 運転"
PB3 = fuji.ar22f0r-11(color=R) "M2 停止"
PB4 = fuji.ar22f0r-11(color=G) "M2 運転"
${extra}
wire KIV 3.5sq black {
  PS1.[R, S, T] -- ELB1.[1, 3, 5]
  ELB1.[2, 4, 6] -- MC1.[1/L1, 3/L2, 5/L3]
  MC1.[1/L1, 3/L2, 5/L3] -- MC2.[1/L1, 3/L2, 5/L3]
  MC1.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]
  THR1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
  MC2.[2/T1, 4/T2, 6/T3] -- THR2.[1/L1, 3/L2, 5/L3]
  THR2.[2/T1, 4/T2, 6/T3] -- M2.[U, V, W]
  ELB1.[2, 4] -- CP1.[1, 3]
}
PS1.PE -- M1.E -- M2.E  green 3.5sq
wire KIV 1.25sq red {
  CP1.2 -- PB1.1 -- PB3.1
  CP1.4 -- MC1.A2 -- MC2.A2
${control}
}
`;
/** M1 の回路（停止 → 運転と自己保持 → サーマル → コイル）。hold は、自己保持に使う接点 */
const circuit1 = (hold = 'MC1.13 MC1.14') => {
  const [a, b] = hold.split(' ');
  return `  PB1.2 -- PB2.3 -- ${a}
  PB2.4 -- ${b} -- THR1.95
  THR1.96 -- MC1.A1`;
};
/** M2 の回路。between は、自己保持の並列とサーマルの間に直列に入れる接点（順序・インタロック） */
const circuit2 = (between?: string) => {
  const [a, b] = (between ?? '').split(' ');
  return `  PB3.2 -- PB4.3 -- MC2.43
  PB4.4 -- MC2.44 -- ${between ? `${a}\n  ${b} -- THR2.95` : 'THR2.95'}
  THR2.96 -- MC2.A1`;
};

describe('自己保持に、別の電磁接触器の a 接点を使った（hold-other-device）', () => {
  it('それぞれ自分の a 接点で自己保持する 2 台には出ない', () => {
    expect(mixups(twoMotors(`${circuit1()}\n${circuit2()}`))).toEqual([]);
  });

  it('M1 の運転ボタンと並列に MC2 の a 接点を入れると警告する（MC1 は自己保持せず、MC2 が入ると一緒に入る）', () => {
    const issues = issuesOf(twoMotors(`${circuit1('MC2.13 MC2.14')}\n${circuit2()}`), 'hold-other-device');
    expect(issues.map((i) => i.severity)).toEqual(['warning']);
    expect(issues[0].message).toContain('MC1: 押しボタン PB2 と並列に入っているのは MC2 の a 接点');
    expect(issues[0].message).toContain('MC1 の補助 a 接点を PB2 と並列につなぎます');
  });

  it('同じ運転ボタンと自己保持の並列から、ほかのコイルへ分ける回路（スターデルタの主・スターなど）には出ない', () => {
    // MC1 の自己保持の先（PB2.4 の線）から、MC2 のコイルも取る
    const shared = `${circuit1()}
  PB2.4 -- THR2.95
  THR2.96 -- MC2.A1`;
    expect(mixups(twoMotors(shared))).toEqual([]);
  });
});

describe('電磁接触器の b 接点が片側だけ（one-sided-nc）', () => {
  it('順序起動（M1 が入ってから M2）を a 接点で書いた回路には出ない', () => {
    expect(mixups(twoMotors(`${circuit1()}\n${circuit2('MC1.43 MC1.44')}`))).toEqual([]);
  });

  it('b 接点にすると、a 接点との取り違え・片側だけのインタロックかもしれないので注意する', () => {
    const issues = issuesOf(twoMotors(`${circuit1()}\n${circuit2('MC1.21 MC1.22')}`), 'one-sided-nc');
    expect(issues.map((i) => i.severity)).toEqual(['info']);
    expect(issues[0].message).toContain('MC2: MC1 の b 接点が直列に入っているので、MC1 が入っている間は MC2 が入りません');
    expect(issues[0].message).toContain('順序起動なら、b 接点でなく a 接点を使います');
  });

  it('互いに b 接点を入れたインタロックには出ない', () => {
    const both = `  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- MC2.21
  MC2.22 -- THR1.95
  THR1.96 -- MC1.A1
${circuit2('MC1.21 MC1.22')}`;
    expect(mixups(twoMotors(both))).toEqual([]);
  });

  it('正逆転のテンプレート（互いの b 接点とボタンのインタロック）には出ない', () => {
    const source = ['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'reversing-starter'].map(template).join('\n');
    expect(mixups(source)).toEqual([]);
    expect(issuesOf(source, 'interlock-missing')).toEqual([]);
  });
});

describe('順序起動の条件が、自己保持の経路に入っていない（sequence-hold-bypass）', () => {
  /** M2 の回路で、MC1 の a 接点を運転ボタン PB4 の側にだけ入れる（自己保持 MC2 43-44 は、MC1 の a 接点を通らない） */
  const bypassed = `  PB3.2 -- PB4.3 -- MC2.43
  PB4.4 -- MC1.43
  MC1.44 -- MC2.44 -- THR2.95
  THR2.96 -- MC2.A1`;

  it('MC1 の a 接点を、運転ボタンと自己保持の並列の外に直列に入れた順序起動には出ない', () => {
    expect(issuesOf(twoMotors(`${circuit1()}\n${circuit2('MC1.43 MC1.44')}`), 'sequence-hold-bypass')).toEqual([]);
  });

  it('運転ボタンの側にだけ入れると、MC1 が切れても MC2 が入ったままになることを注意する', () => {
    const issues = issuesOf(twoMotors(`${circuit1()}\n${bypassed}`), 'sequence-hold-bypass');
    expect(issues.map((i) => `${i.severity} ${i.devices.join(' ')}`)).toEqual(['info MC2 MC1 PB4']);
    expect(issues[0].message).toContain('MC2: MC1 の a 接点が、運転ボタン PB4 の側にだけ入っていて、自己保持の経路（');
    expect(issues[0].message).toContain('MC1 が切れても（停止・過負荷）入ったままです');
    expect(issues[0].message).toContain('運転ボタンと自己保持の並列の外に、直列に入れます');
  });

  it('動かして確かめると、指摘のとおり MC1 を止めても MC2 が入ったままになる（直列に入れた回路では一緒に止まる）', () => {
    const after = (control: string) => {
      const sim = createSimulator(buildModel(read(twoMotors(control)).diagram, getDeviceDefinition, () => {}));
      let session = startSession(sim);
      for (const name of ['PB2', 'PB4', 'PB1']) session = operate(sim, session, sim.controls.find((c) => c.device === name)!, 'tap').session;
      return session.snap.loads.filter((l) => l.on && /^M\d/.test(l.name)).map((l) => l.name);
    };
    expect(after(`${circuit1()}\n${bypassed}`)).toEqual(['M2']);
    expect(after(`${circuit1()}\n${circuit2('MC1.43 MC1.44')}`)).toEqual([]);
  });

  it('それぞれ単独で動く 2 台・正逆転のテンプレートには出ない', () => {
    expect(issuesOf(twoMotors(`${circuit1()}\n${circuit2()}`), 'sequence-hold-bypass')).toEqual([]);
    const source = ['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'reversing-starter'].map(template).join('\n');
    expect(issuesOf(source, 'sequence-hold-bypass')).toEqual([]);
  });
});

describe('表示灯の名前と接点が合っていない（lamp-contact-mismatch）', () => {
  const lamps = (run: string, stop: string) =>
    twoMotors(
      `${circuit1()}\n${circuit2()}
  CP1.2 -- MC1.43 -- MC1.21
  ${run} -- PL1.X1
  ${stop} -- PL2.X1
  CP1.4 -- PL1.X2 -- PL2.X2`,
      'PL1 = generic.pilot-lamp.ac(voltage=200) "M1 運転中"\nPL2 = generic.pilot-lamp.ac(voltage=200) "M1 停止中"',
    );

  it('運転灯を a 接点、停止灯を b 接点につないだ回路には出ない', () => {
    expect(mixups(lamps('MC1.44', 'MC1.22'))).toEqual([]);
  });

  it('運転灯を b 接点、停止灯を a 接点につなぐと、どちらも警告する', () => {
    const issues = issuesOf(lamps('MC1.22', 'MC1.44'), 'lamp-contact-mismatch');
    expect(issues.map((i) => `${i.severity} ${i.devices[0]}`).sort()).toEqual(['warning PL1', 'warning PL2']);
    expect(issues.find((i) => i.devices[0] === 'PL1')!.message).toContain('名前は「M1 運転中」ですが、MC1 の b 接点を通っている');
    expect(issues.find((i) => i.devices[0] === 'PL2')!.message).toContain('名前は「M1 停止中」ですが、MC1 の a 接点を通っている');
  });

  it('名前のない表示灯・運転や停止でない名前（運転準備・異常など）の表示灯は見ない', () => {
    const source = lamps('MC1.22', 'MC1.44').replace('"M1 運転中"', '"運転準備"').replace(' "M1 停止中"', '');
    expect(mixups(source)).toEqual([]);
  });
});

describe('非常停止の状態が PLC の入力に入っていない（estop-not-to-plc）', () => {
  const base = ['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'plc-kv8000-io', 'relay-output'].map(template).join('\n');

  it('PLC の出力でリレーを動かし、非常停止があるのに、PLC の入力へつないでいないと注意する', () => {
    const issues = issuesOf(base, 'estop-not-to-plc');
    expect(issues.map((i) => i.severity)).toEqual(['info']);
    expect(issues[0].message).toContain('非常停止 EMG1 の状態が、PLC の入力に入っていません');
    expect(issues[0].message).toContain('SR1 の補助接点');
  });

  it('セーフティリレーの補助出力 41-42 を PLC の入力につなぐと出ない', () => {
    const fed = `${base}
wire KIV 0.5sq blue {
  <P24> -- SR1.41
  SR1.42 -- <R007>
}`;
    expect(issuesOf(fed, 'estop-not-to-plc')).toEqual([]);
  });

  it('PLC で動かす負荷がない・非常停止がない図面には出ない', () => {
    expect(issuesOf(['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'dol-starter'].map(template).join('\n'), 'estop-not-to-plc')).toEqual([]);
    expect(issuesOf(['incoming-3p200v', 'dc24v-supply', 'plc-kv8000-io', 'relay-output'].map(template).join('\n'), 'estop-not-to-plc')).toEqual([]);
  });
});
