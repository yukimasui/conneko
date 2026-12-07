import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { resolveDevice } from '../devices/resolve';
import { coilSurgeSuppressed, hasInductiveCoil } from '../devices/surge';
import { readSource } from '../io/source';
import { circuitTemplates } from '../templates';
import { loadLogic, loadName, logicReport, logicText } from './logic';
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
    expect(issues[0].message).toContain('CR1: DC のコイルを接点・出力で切りますが、コイルと並列のサージキラー（サージ吸収素子）がありません');
    expect(issues[0].message).toContain('generic.surge-killer.diode');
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

/** starter の操作回路を、別の配線に入れ替える */
const control = (lines: string) => starter.replace(/wire KIV 1\.25sq red \{[\s\S]*\}\n$/, `wire KIV 1.25sq red {\n${lines}}\n`);

describe('停止ボタンを通らずに励磁される経路（stop-bypassed）・自分の b 接点（coil-own-nc）', () => {
  it('正しい自己保持回路・直入れ始動のテンプレートには出ない', () => {
    expect(issuesOf(starter, 'stop-bypassed')).toEqual([]);
    expect(issuesOf(starter, 'coil-own-nc')).toEqual([]);
    const base = ['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'dol-starter', 'reversing-starter'].map(template).join('\n');
    expect(read(base).issues.filter((i) => i.rule === 'stop-bypassed' || i.rule === 'coil-own-nc')).toEqual([]);
  });

  it('自己保持の a 接点を停止ボタンの手前（電源側）から取ると、自己保持したあと止められないので警告する', () => {
    // 停止 PB1 は運転 PB2 にだけ直列。自己保持 MC1 13-14 は、PB1 を通らずに電源から取っている
    const wrong = control(`  CP1.2 -- PB1.1
  PB1.2 -- PB2.3
  CP1.2 -- MC1.13
  PB2.4 -- MC1.14 -- THR1.95
  THR1.96 -- MC1.A1
  CP1.4 -- MC1.A2
`);
    const issues = issuesOf(wrong, 'stop-bypassed');
    expect(issues.map((i) => i.severity)).toEqual(['warning']);
    expect(issues[0].message).toContain('MC1: 自己保持の経路（');
    expect(issues[0].message).toContain('が、PB1 の b 接点を通っていません。自己保持したあとは、PB1 を押しても切れません');
    expect(issues[0].devices).toEqual(['MC1', 'PB1']);
  });

  it('止める接点のない自己保持（電磁接触器）を警告する', () => {
    const noStop = control(`  CP1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- THR1.95
  THR1.96 -- MC1.A1
  CP1.4 -- MC1.A2
`).replace('PB1 = fuji.ar22f0r-11(color=R)\n', '');
    const issues = issuesOf(noStop, 'stop-bypassed');
    expect(issues.map((i) => i.severity)).toEqual(['warning']);
    expect(issues[0].message).toContain('に、止める接点がありません。いったん入ると、電源を切るまで止まりません');
  });

  it('サーマルリレーの a 接点（警報用）からコイルへ回り込む経路を警告する', () => {
    // 故障表示灯（97-98）とコイルの A1 を、同じ線につないでしまった
    const sneak = `${control(`  CP1.2 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- THR1.95
  THR1.96 -- MC1.A1
  CP1.4 -- MC1.A2
  CP1.2 -- THR1.97
  THR1.98 -- MC1.A1
`)}`;
    const issues = issuesOf(sneak, 'stop-bypassed');
    expect(issues.map((i) => i.severity)).toEqual(['warning']);
    expect(issues[0].message).toContain('サーマルリレー THR1 の a 接点（過負荷で閉じる警報用の接点）が閉じると、コイルが励磁される経路があります');
  });

  it('押しボタンの a 接点だけで、停止ボタンを通らずに励磁される経路（寸動かもしれない）は注意にとどめる', () => {
    const jog = `${control(`  CP1.2 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- THR1.95
  THR1.96 -- MC1.A1
  CP1.4 -- MC1.A2
  CP1.2 -- PB3.3
  PB3.4 -- MC1.A1
`)}`.replace('PL1 = ', 'PB3 = fuji.ar22f0r-11(color=W)\nPL1 = ');
    const issues = issuesOf(jog, 'stop-bypassed');
    expect(issues.map((i) => i.severity)).toEqual(['info']);
    expect(issues[0].message).toContain('MC1: PB3(a) で、PB1 の b 接点を通らずにコイルが励磁されます（寸動（インチング）などで意図したものなら、このままでかまいません');
  });

  it('サーマルリレーの b 接点を通る経路でも、停止ボタンを通らない運転ボタンは注意する', () => {
    // 2 つ目の運転ボタン PB3 を、停止ボタンの手前から、サーマルリレーの b 接点の手前へつないだ
    const second = `${control(`  CP1.2 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- THR1.95
  THR1.96 -- MC1.A1
  CP1.4 -- MC1.A2
  CP1.2 -- PB3.3
  PB3.4 -- THR1.95
`)}`.replace('PL1 = ', 'PB3 = fuji.ar22f0r-11(color=W)\nPL1 = ');
    const issues = issuesOf(second, 'stop-bypassed');
    expect(issues.map((i) => i.severity)).toEqual(['info']);
    expect(issues[0].message).toContain('で、PB1 の b 接点を通らずにコイルが励磁されます');
    expect(issues[0].message).toContain('PB3(a)');
    expect(issues[0].message).toContain('THR1(b)');
  });

  it('自分の b 接点を自分のコイルの回路に入れると、ばたつくので警告する', () => {
    // インタロックのつもりで、相手でなく自分の b 接点（21-22）を入れた
    const own = control(`  CP1.2 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- THR1.95
  THR1.96 -- MC1.21
  MC1.22 -- MC1.A1
  CP1.4 -- MC1.A2
`).replace('mitsubishi.s-t10.ac200v', 'mitsubishi.s-t12.ac200v');
    const issues = issuesOf(own, 'coil-own-nc');
    expect(issues.map((i) => i.severity)).toEqual(['warning']);
    expect(issues[0].message).toContain('MC1: 自分の b 接点が、自分のコイルの回路に直列に入っています');
    expect(issuesOf(own, 'stop-bypassed')).toEqual([]);
  });
});

describe('動きの読み返しの細部', () => {
  it('共通の条件がないときは、外側の括弧を付けない', () => {
    const lit = (text: string) => ({ id: text, text, device: text });
    expect(logicText([[lit('MC2(a)')], [lit('MC3(a)')]])).toBe('MC2(a) または MC3(a)');
    expect(logicText([[lit('A(a)'), lit('B(b)')], [lit('C(a)')]])).toBe('（A(a) かつ B(b)）または C(a)');
    expect(logicText([[lit('S(b)'), lit('A(a)'), lit('B(b)')], [lit('S(b)'), lit('C(a)')]])).toBe('S(b) かつ（（A(a) かつ B(b)）または C(a)）');
  });

  it('電磁開閉器（サーマルリレー付き）はコイルの条件を出し、サーマルの接点は「[サーマルリレー]」と書く', () => {
    const mso = starter
      .replace('MC1 = mitsubishi.s-t10.ac200v\nTHR1 = mitsubishi.th-t18(heater=3.6)\n', 'MC1 = mitsubishi.mso-t10.ac200v(heater=3.6)\n')
      .replace('  MC1.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]\n  THR1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]\n', '  MC1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]\n')
      .replaceAll('THR1.', 'MC1.');
    const logic = logicOf(mso);
    expect(logic.MC1).toBe('PB1(b) かつ MC1[サーマルリレー](b) かつ（MC1(a) または PB2(a)）');
    expect(Object.keys(logic).filter((k) => k.includes('サーマル'))).toEqual([]);
    expect(read(mso).issues.filter((i) => i.rule === 'stop-bypassed' || i.rule === 'coil-own-nc')).toEqual([]);
    // 過負荷の表示灯（サーマルの a 接点 97-98）には、コイルの条件を添えない（サーマルの接点は、コイルで動くものではない）
    const lamp = mso.replace('PL1 = ', 'PL9 = generic.pilot-lamp.ac(voltage=200)\nPL1 = ') + 'wire KIV 1.25sq red {\n  CP1.2 -- MC1.97\n  MC1.98 -- PL9.X1\n  CP1.4 -- PL9.X2\n}\n';
    const row = logicReport(buildModel(read(lamp).diagram, getDeviceDefinition, () => {})).loads.find((l) => l.device === 'PL9')!;
    expect(row.text).toBe('MC1[サーマルリレー](a)');
    expect(row.via).toEqual([]);
  });

  it('動かす・表示する負荷でない受電端子（PLC の出力ユニットのコモンなど）の「電圧がかからない」は出さない', () => {
    const base = ['incoming-3p200v', 'dc24v-supply', 'plc-kv8000-io'].map(template).join('\n');
    const rows = loadLogic(buildModel(read(base).diagram, getDeviceDefinition, () => {}));
    expect(rows.filter((l) => l.kind === 'never' && !l.actuator)).toEqual([]);
  });

  it('リレーを通して動かす負荷には、そのリレーが動く条件を 1 段だけ添える', () => {
    const base = ['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'dol-starter'].map(template).join('\n');
    const report = logicReport(buildModel(read(base).diagram, getDeviceDefinition, () => {}));
    const m1 = report.loads.find((l) => l.device === 'M1')!;
    expect(m1.via.map((v) => v.device).sort()).toEqual(['MC1', 'MC4', 'MC5']);
    expect(m1.via.find((v) => v.device === 'MC4')!.text).toBe('SR1(a)');
    // 自分の a 接点（自己保持）は、添えない。コイルと並列の表示灯（コイルと同じ条件）にも、同じ式は添えない
    expect(report.loads.find((l) => l.device === 'MC1')!.via.map((v) => v.device)).not.toContain('MC1');
    expect(report.loads.find((l) => l.device === 'PL2')!.via.map((v) => v.device)).not.toContain('MC1');
    // b 接点で出てくる相手（正逆転のインタロック）は、添えない
    const rev = logicReport(buildModel(read(`${base}\n${template('reversing-starter')}`).diagram, getDeviceDefinition, () => {}));
    const fwd = rev.loads.find((l) => l.device === 'MC2')!;
    expect(fwd.text).toContain('MC3(b)');
    expect(fwd.via.map((v) => v.device)).not.toContain('MC3');
  });

  it('セーフティリレーの安全入力・フィードバックのループを、通る接点で読み返す', () => {
    const base = ['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay'].map(template).join('\n');
    const report = logicReport(buildModel(read(base).diagram, getDeviceDefinition, () => {}));
    const sr = report.inputs.filter((x) => x.device === 'SR1');
    const safety = sr.filter((x) => x.label.startsWith('安全入力'));
    expect(safety.length).toBe(2);
    // 2 チャンネルとも、非常停止の b 接点を通る
    for (const x of safety) expect(x.text).toBe('EMG1(b)');
    // フィードバックのループは、安全用の接触器 2 台の b 接点を通る
    const loop = sr.find((x) => x.label.includes('フィードバック'))!;
    expect(loop.text).toContain('MC4(b)');
    expect(loop.text).toContain('MC5(b)');
  });
});
