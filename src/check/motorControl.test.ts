import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { circuitTemplates } from '../templates';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const RULES = ['coil-always-on', 'overload-contact-unused', 'overload-contact-bypass', 'overload-setting', 'nc-contact-bypass', 'estop-bypass', 'estop-restart', 'estop-reset-start'];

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

  it('運転の接点がなく、サーマルリレーの b 接点だけを通る経路は、運転の接点がないことを言う', () => {
    const src = `${main()}wire KIV 1.25sq red {\n  CP1.2 -- THR1.95\n  THR1.96 -- MC1.A1\n  CP1.4 -- MC1.A2\n}\n`;
    const message = issuesOf(src)[0].message;
    expect(message).toContain('コイルの回路に、運転の接点・出力が入っていません（いまの経路: THR1(b)');
    expect(message).not.toContain('停止ボタン');
  });

  it('運転ボタンを b 接点につないだときは、a 接点につなぎ替えることを言う', () => {
    const src = `${main()}${control.replace('PB1.2 -- PB2.3 -- MC1.13', 'PB1.2 -- PB2.1 -- MC1.13').replace('PB2.4 -- MC1.14', 'PB2.2 -- MC1.14')}`;
    const r = readSource(src, options);
    const always = r.issues.find((i) => i.rule === 'coil-always-on')!;
    expect(always.message).toContain('運転ボタンを b 接点につないでいないか');
    const stop = r.issues.find((i) => i.rule === 'stop-bypassed')!;
    expect(stop.message).toContain('PB2 の b 接点を通って、何も操作しなくてもコイルが励磁される経路があります');
    expect(stop.message).toContain('PB2 が運転ボタンなら、a 接点につなぎ替えます');
  });

  it('停止（b 接点）→ 運転（a 接点）と自己保持の回路には出ない', () => {
    expect(rulesOf(`${main()}${control}`)).toEqual([]);
  });

  it('停止の b 接点を運転の a 接点と並列にすると、b 接点だけを通る経路を原因として示す', () => {
    // PB1（b 接点 1-2）を、PB2（a 接点 3-4）・自己保持と並列にした
    const src = `${main()}wire KIV 1.25sq red {
  CP1.2 -- PB1.1 -- PB2.3 -- MC1.13
  PB1.2 -- PB2.4 -- MC1.14 -- THR1.95
  THR1.96 -- MC1.A1
  CP1.4 -- MC1.A2
}
`;
    const issues = issuesOf(src).filter((i) => i.rule === 'coil-always-on');
    expect(issues.length).toBe(1);
    expect(issues[0].message).toContain('b 接点だけを通る経路があり、何も操作しなくても励磁されます');
    expect(issues[0].message).toContain('PB1(b)');
    expect(issues[0].message).toContain('b 接点は、運転の a 接点と自己保持の並列に対して、直列に入れます');
  });
});

describe('停止ボタンの b 接点の迂回', () => {
  it('停止ボタンを通らない電線で、ボタンの先へ電源をつなぐと警告する', () => {
    // 表示灯の電源のつもりで、サーキットプロテクタから自己保持の接点（MC1.13）へ直接つないだ（画面の操作試験で実際に起きた誤り）
    const src = `${main()}${control}CP1.2 -- MC1.13  red 1.25sq\n`;
    const issues = issuesOf(src).filter((i) => i.rule === 'nc-contact-bypass');
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe('warning');
    expect(issues[0].message).toContain('PB1: b 接点 1-2 の両側が、このボタンを通らない電線でつながっています');
    expect(issues[0].message).toContain('押しても回路は切れません');
  });

  it('別のサーキットプロテクタを回り込む経路でも警告する', () => {
    // 操作回路の電源を CP2 から取り、停止ボタンの先へ CP1 の電源をつないだ（同じ相。CP1 と CP2 を通って回り込む）
    const src = `${main()}CP2 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
ELB1.[2, 4] -- CP2.[1, 3]  black 3.5sq
${control.replace('CP1.2 -- PB1.1', 'CP2.2 -- PB1.1').replace('CP1.4 -- MC1.A2', 'CP2.4 -- MC1.A2')}CP1.2 -- MC1.13  red 1.25sq
`;
    expect(issuesOf(src).filter((i) => i.rule === 'nc-contact-bypass')).toHaveLength(1);
  });

  it('電磁接触器の主接点を回り込む経路は、通る機器を挙げる（非常停止の回路の二次側と一次側をつないだ）', () => {
    const base = [template('incoming-3p200v'), template('dc24v-supply'), template('estop-safety-relay'), template('dol-starter')].join('\n');
    // 停止ボタンの先（MC1.13）へ、非常停止で切れない制御電源（CP1 の二次側 R2）をつないだ
    const issues = issuesOf(`${base}\nCP1.2 -- MC1.13  red 1.25sq\n`).filter((i) => i.rule === 'nc-contact-bypass');
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toContain('PB1: b 接点 1-2 を開いても、両側が別の経路（MC5 → MC4 を通る）でつながったままです');
  });

  it('自己保持の a 接点や運転ボタンは、迂回とみなさない（正しい回路には出ない）', () => {
    expect(rulesOf(`${main()}${control}`)).toEqual([]);
    // 2 か所から止める（停止ボタンを直列に 2 個）
    const two = `${main()}PB3 = fuji.ar22f0r-11(color=R)\n${control.replace('CP1.2 -- PB1.1', 'CP1.2 -- PB3.1\n  PB3.2 -- PB1.1')}`;
    expect(rulesOf(two)).toEqual([]);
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

  it('接触器 2 台を直列にした主回路は、片方のコイルに 95-96 を入れてあれば注意しない（その 1 台が切れれば止まる）', () => {
    // 主回路: ELB1 → MC1 → MC2 → THR1 → M1。95-96 は MC1 のコイルにだけ直列。MC2 のコイルは 95-96 を通らない
    const series = main()
      .replace('MC1 = mitsubishi.s-t10.ac200v', 'MC1 = mitsubishi.s-t10.ac200v\nMC2 = mitsubishi.s-t10.ac200v')
      .replace('MC1.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]', 'MC1.[2/T1, 4/T2, 6/T3] -- MC2.[1/L1, 3/L2, 5/L3]\n  MC2.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]');
    const src = `${series}wire KIV 1.25sq red {
  CP1.2 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- THR1.95
  MC1.14 -- MC2.A1
  THR1.96 -- MC1.A1
  CP1.4 -- MC1.A2 -- MC2.A2
}
`;
    expect(rulesOf(src)).toEqual([]);
    // 95-96 をどちらのコイルにも入れなければ、注意する
    const none = src.replace('PB2.4 -- MC1.14 -- THR1.95', 'PB2.4 -- MC1.14 -- MC1.A1').replace('  THR1.96 -- MC1.A1\n', '  PB1.1 -- THR1.95\n  THR1.96 -- PL1.X1\n  MC1.A2 -- PL1.X2\n');
    expect(rulesOf(`PL1 = generic.pilot-lamp.ac(voltage=200)\n${none}`)).toEqual(['overload-contact-bypass']);
  });

  it('95-96 を配線していても、コイルの回路に直列でなければ警告する（PLC の入力へ入れていれば注意）', () => {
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
    expect(issues[0].severity).toBe('warning');
    expect(issues[0].message).toContain('MC1 のコイルの回路に直列に入っていません');
    expect(issues[0].message).not.toContain('PLC');
    // 95-96 を PLC の入力に入れてあれば、プログラムで止める構成かもしれないので注意にとどめる
    const plc = `${main()}PLC1 = keyence.kv-8000.cpu {
  IN1 = keyence.kv-b16xc
}
wire KIV 1.25sq red {
  CP1.2 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- MC1.A1
  CP1.4 -- MC1.A2
}
THR1.95 -- IN1.R000  blue 0.75sq
THR1.96 -- IN1.COM0  blue 0.75sq
`;
    const viaPlc = issuesOf(plc).filter((i) => i.rule === 'overload-contact-bypass');
    expect(viaPlc.map((i) => i.severity)).toEqual(['info']);
    expect(viaPlc[0].message).toContain('PLC の入力に入れてプログラムで止める構成なら');
  });

  it('電磁接触器のない主回路では、サーマルリレーの接点の入れ先がないことを言う', () => {
    const src = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)
THR1 = mitsubishi.th-t18(heater=3.6)
M1 = generic.motor.3p(ratedCurrent=3.6)
wire KIV 3.5sq black {
  PS1.[R, S, T] -- ELB1.[1, 3, 5]
  ELB1.[2, 4, 6] -- THR1.[1/L1, 3/L2, 5/L3]
  THR1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
}
PS1.PE -- M1.E  green 3.5sq
`;
    const issues = issuesOf(src).filter((i) => i.rule === 'overload-contact-unused');
    expect(issues.map((i) => i.severity)).toEqual(['warning']);
    expect(issues[0].message).toContain('この主回路には電磁接触器がないので、サーマルリレーが動作しても電動機は止まりません');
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

    // 同じ母線に、電磁接触器 + サーマルリレーの別の分岐を並べても、隣の分岐の接触器は関係しない
    const neighbour = `${good}MC2 = mitsubishi.s-t12.ac200v
THR2 = mitsubishi.th-t18(heater=3.6)
M2 = generic.motor.3p(ratedCurrent=3.6)
PB3 = fuji.ar22f0r-11(color=R)
PB4 = fuji.ar22f0r-11(color=G)
wire KIV 3.5sq black {
  ELB1.[2, 4, 6] -- MC2.[1/L1, 3/L2, 5/L3]
  MC2.[2/T1, 4/T2, 6/T3] -- THR2.[1/L1, 3/L2, 5/L3]
  THR2.[2/T1, 4/T2, 6/T3] -- M2.[U, V, W]
}
M1.E -- M2.E  green 3.5sq
wire KIV 1.25sq red {
  PB1.1 -- PB3.1
  PB3.2 -- PB4.3 -- MC2.13
  PB4.4 -- MC2.14 -- THR2.95
  THR2.96 -- MC2.A1
  MS1.A2 -- MC2.A2
}
`;
    expect(rulesOf(neighbour)).toEqual([]);
    // 隣の分岐のサーマルリレーの接点を外すと、その分岐だけを言う
    const lost = issuesOf(neighbour.replace('PB4.4 -- MC2.14 -- THR2.95', 'PB4.4 -- MC2.14 -- MC2.A1').replace('  THR2.96 -- MC2.A1\n', ''));
    expect(lost.map((i) => i.rule)).toEqual(['overload-contact-unused']);
    expect(lost[0].devices).toEqual(['THR2']);
  });

  it('正逆転の電磁開閉器 2 台で、自分のサーマルの b 接点を相手のコイルの回路（インタロックのつもり）に入れると警告する', () => {
    // MSF の 95-96 は MSR のコイルに、MSR の 95-96 は MSF のコイルに入っている（自分のコイルは切れない）
    const src = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=10)
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
MSF = mitsubishi.mso-t10.ac200v(heater=3.6)
MSR = mitsubishi.mso-t10.ac200v(heater=3.6)
M1 = generic.motor.3p(ratedCurrent=3.6)
PBS = fuji.ar22f0r-11(color=R)
PBF = fuji.ar22f0r-11(color=G)
PBR = fuji.ar22f0r-11(color=G)
wire KIV 2sq black {
  PS1.[R, S, T] -- ELB1.[1, 3, 5]
  ELB1.[2, 4, 6] -- MSF.[1/L1, 3/L2, 5/L3]
  ELB1.[4, 2, 6] -- MSR.[1/L1, 3/L2, 5/L3]
  MSF.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
  MSR.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
  ELB1.[2, 4] -- CP1.[1, 3]
}
PS1.PE -- M1.E  green 2sq
wire KIV 1.25sq red {
  CP1.2 -- PBS.1
  PBS.2 -- PBF.3 -- MSF.13 -- PBR.3 -- MSR.13
  PBF.4 -- MSF.14 -- MSR.95
  MSR.96 -- MSF.A1
  PBR.4 -- MSR.14 -- MSF.95
  MSF.96 -- MSR.A1
  CP1.4 -- MSF.A2 -- MSR.A2
}
`;
    const issues = issuesOf(src).filter((i) => i.rule === 'overload-contact-bypass');
    expect(issues.map((i) => i.devices)).toEqual([['MSF', 'MSF'], ['MSR', 'MSR']]);
    expect(issues[0].message).toContain('MSF: 過負荷で開く b 接点 95-96 が、MSF のコイルの回路に直列に入っていません');
  });

  it('過負荷で閉じる a 接点（97-98）をコイルの回路に直列に入れると、運転できないことを警告する', () => {
    const src = `${main()}${control.replace('PB2.4 -- MC1.14 -- THR1.95', 'PB2.4 -- MC1.14 -- THR1.97').replace('THR1.96 -- MC1.A1', 'THR1.98 -- MC1.A1')}`;
    const issues = issuesOf(src);
    expect(issues.map((i) => i.rule)).toEqual(['overload-contact-unused']);
    expect(issues[0].severity).toBe('warning');
    expect(issues[0].message).toContain('THR1: 過負荷で閉じる a 接点 97-98 が、MC1 のコイルの回路に直列に入っています');
    expect(issues[0].message).toContain('過負荷で開く b 接点 95-96 を直列に入れます');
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

  it('呼びが定格電流より小さくても、整定の範囲（呼びの 0.8〜1.2 倍）に入っていれば、過負荷の保護の警告（overload）を出さない', () => {
    // 富士 TR-0N/3 には 3.6A の呼びがなく、3.6A の電動機には 3.4A（整定 2.72〜4.08A）を選ぶ
    const src = `${main(3.6).replace('mitsubishi.th-t18(heater=3.6)', 'fuji.tr-0n3(heater=3.4)')}${control}`;
    const r = readSource(src, options);
    expect(r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
    expect(r.issues.filter((i) => i.rule === 'overload' || i.rule === 'overload-setting')).toEqual([]);
    // 範囲から外れる呼び（2.2A: 整定 1.76〜2.64A）は、ヒーター呼びの警告になる
    const small = readSource(src.replace('heater=3.4', 'heater=2.2'), options);
    expect(small.issues.map((i) => i.rule)).toContain('overload-setting');
  });

  it('呼びが小さすぎるときは、ヒーター呼びの警告 1 件にまとめる（同じ原因の overload を重ねない）', () => {
    // 2.1A の電動機に 1.7A（整定 1.36〜2.04A）: わずかに外れる
    const near = readSource(`${main(1.7).replace('ratedCurrent=3.6', 'ratedCurrent=2.1')}${control}`, options);
    expect(near.issues.filter((i) => i.rule === 'overload' || i.rule === 'overload-setting').map((i) => i.rule)).toEqual(['overload-setting']);
    expect(near.issues.find((i) => i.rule === 'overload-setting')!.message).toContain('2.1A が合います');
    // 6.6A の電動機に 5A（整定 4〜6A）
    const far = readSource(`${main(5).replace('ratedCurrent=3.6', 'ratedCurrent=6.6')}${control}`, options);
    expect(far.issues.filter((i) => i.rule === 'overload' || i.rule === 'overload-setting').map((i) => i.rule)).toEqual(['overload-setting']);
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

  it('安全出力で切る接触器の先に電動機を直接つなぐと、リセットしただけで回ることを警告する（運転用の接触器を入れると出ない）', () => {
    // 接触器 2 台（MC4・MC5）の二次側 R3/S3/T3 に、サーマルリレーと電動機を直接つなぐ
    const direct = `THR9 = mitsubishi.th-t18(heater=3.6)
M9 = generic.motor.3p(ratedCurrent=3.6)
wire KIV 2sq black {
  <R3> -- THR9.1/L1
  <S3> -- THR9.3/L2
  <T3> -- THR9.5/L3
  THR9.[2/T1, 4/T2, 6/T3] -- M9.[U, V, W]
}
<E> -- M9.E  green 2sq
`;
    const issues = issuesOf(`${base}\n${direct}`).filter((i) => i.rule === 'estop-reset-start');
    expect(issues.map((i) => i.severity)).toEqual(['warning']);
    expect(issues[0].message).toContain('M9: SR1 の安全出力が入っただけで（リセットしただけで）、電源がつながって回ります');
    expect(issues[0].message).toContain('MC4・MC5 の二次側に運転用の電磁接触器を入れ');
    // 運転ボタンと自己保持で動かす接触器を通した電動機（直入れ始動のテンプレート）には出ない
    expect(rulesOf(`${base}\n${template('dol-starter')}`)).toEqual([]);
  });

  it('主回路は切れても、操作回路を切れない電源（R2/S2）から取ると、解除したときの再始動を警告する（自己保持が残る）', () => {
    const starter = template('dol-starter').replace('<R4>', '<R2>').replace('<S4>', '<S2>');
    const issues = issuesOf(`${base}\n${starter}`);
    expect(issues.map((i) => i.rule)).toEqual(['estop-restart']);
    expect(issues[0].severity).toBe('warning');
    expect(issues[0].message).toContain('MC1: SR1 の安全出力が切れても、コイルは自己保持で入ったままになります');
    expect(issues[0].message).toContain('非常停止を解除・リセットすると、電動機が再び動きます');
  });

  it('自己保持でなく、リレーの接点でコイルを動かす操作回路（切れない電源）は、プログラムしだいなので注意にとどめる', () => {
    // 直入れ始動のテンプレートの運転ボタンと自己保持を、リレー CR9 の a 接点（9-5）に置き換える（電源は切れない側の R2/S2）
    const starter = template('dol-starter')
      .replace('<R4>', '<R2>')
      .replace('<S4>', '<S2>')
      .replace('101: PB1.2 -- PB2.3 -- MC1.13', '101: PB1.2 -- CR9.9')
      .replace('102: PB2.4 -- MC1.14 -- THR1.95', '102: CR9.5 -- THR1.95');
    expect(starter).toContain('CR9.5 -- THR1.95');
    const issues = issuesOf(`${base}\nCR9 = omron.my2n.dc24\n${starter}`).filter((i) => i.rule === 'estop-restart');
    expect(issues.map((i) => i.severity)).toEqual(['info']);
    expect(issues[0].message).toContain('コイルの回路には電圧が残ります');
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
