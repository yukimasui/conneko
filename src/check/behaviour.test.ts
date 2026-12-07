import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { circuitTemplates } from '../templates';

/**
 * 動かして確かめるチェック（behaviour.ts）。押しボタン・切り換えスイッチ・タイマーを自動で操作して、危ない動きを見つける。
 * 4 回目の設計の見直しで「配線の形からは分からず、動かせば分かる」とされた誤りを写した。
 */
const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const RULES = ['estop-restart', 'estop-reset-start', 'overload-reset-start', 'coil-flutter', 'estop-not-to-plc'];
const read = (source: string) => {
  const r = readSource(source, options);
  expect(r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
  return r;
};
const issuesOf = (source: string) => read(source).issues.filter((i) => RULES.includes(i.rule));
const found = (source: string) => issuesOf(source).map((i) => `${i.severity} ${i.rule} ${i.devices[0]}`);
const template = (id: string) => circuitTemplates.find((t) => t.id === id)!.source;

/** 受電・主幹・操作回路のサーキットプロテクタと、モーター 1 台の主回路 */
const BASE = `PS1  = generic.power-source.3p200v "受電"
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20) "主幹"
CP1  = mitsubishi.cp30-ba.2p(ratedCurrent=3) "操作回路"
MCCB1 = mitsubishi.nf32-sv.3p(ratedCurrent=10) "M1 分岐"
MC1  = mitsubishi.s-t21.ac200v "M1"
THR1 = mitsubishi.th-t25(heater=3.6)
M1   = generic.motor.3p(ratedCurrent=3.6) "コンベア"
PB1 = fuji.ar22f0r-11(color=R) "停止"
PB2 = fuji.ar22f0r-11(color=G) "運転"
wire KIV 3.5sq black {
  [R, S, T]:    PS1.[R, S, T] -- ELB1.[1, 3, 5]
  [R1, S1]:     ELB1.[2, 4] -- CP1.[1, 3]
  [R1, S1, T1]: ELB1.[2, 4, 6] -- MCCB1.[1, 3, 5]
}
wire KIV 2sq black {
  [R5, S5, T5]: MCCB1.[2, 4, 6] -- MC1.[1/L1, 3/L2, 5/L3]
  [U1, V1, W1]: MC1.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]
  [U, V, W]:    THR1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
}
E: PS1.PE -- M1.E green 2sq
`;

describe('非常停止を戻しただけで再び動く（estop-restart）・サーマルリレーのリセットで再び動く（overload-reset-start）', () => {
  /** 運転指令のリレー CR1 を停止・運転で自己保持し、CR1 の a 接点で MC1 を動かす。head は、CR1 の自己保持より電源側に入れる接点 */
  const relayHold = (head: string, coil: string) => `${BASE}EMG1 = idec.xw1e-bv402mr "非常停止"
CR1 = mitsubishi.sr-t5.4a1b.ac200v "運転指令"
wire KIV 1.25sq red {
${head}
  1:  PB1.2 -- PB2.3 -- CR1.13
  2:  PB2.4 -- CR1.14 -- CR1.A1
  R3: PB1.1 -- CR1.23
${coil}
  S2: CP1.4 -- MC1.A2 -- CR1.A2
}
`;

  it('非常停止の b 接点が MC1 のコイルの回路にだけ入っていて、運転指令の自己保持が残る: 戻しただけで動くので警告', () => {
    const source = relayHold('  R2: CP1.2 -- PB1.1', '  4:  CR1.24 -- EMG1.21\n  5:  EMG1.22 -- THR1.95\n  6:  THR1.96 -- MC1.A1');
    expect(found(source)).toEqual(['warning estop-restart EMG1', 'info overload-reset-start THR1']);
    const [estop, thermal] = issuesOf(source);
    expect(estop.message).toContain('非常停止を戻しただけで、MC1・M1 が再び動きます（「PB2 を押す」のあと、EMG1 を押して戻した場合）');
    expect(estop.message).toContain('止めている間も CR1 が入ったままです');
    expect(thermal.message).toContain('サーマルリレーをリセットしただけで、MC1・M1 が再び動きます');
    expect(thermal.message).toContain('自己保持しているリレー・電磁接触器（CR1）のコイルの回路にも直列に入れます');
  });

  it('非常停止とサーマルリレーの b 接点を、操作回路の電源側に入れる（自己保持ごと切る）と出ない', () => {
    const source = relayHold('  R2: CP1.2 -- EMG1.21\n  7:  EMG1.22 -- THR1.95\n  8:  THR1.96 -- PB1.1', '  4:  CR1.24 -- MC1.A1');
    expect(found(source)).toEqual([]);
  });

  it('ふつうの自己保持（停止 → 運転と MC1 の a 接点の並列 → サーマル → コイル）には出ない', () => {
    const source = `${BASE}wire KIV 1.25sq red {
  R2: CP1.2 -- PB1.1
  1:  PB1.2 -- PB2.3 -- MC1.13
  2:  PB2.4 -- MC1.14 -- THR1.95
  3:  THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2
}
`;
    expect(found(source)).toEqual([]);
  });

  it('何も操作しないのに動いている回路（常時励磁の警告が出る）には、サーマルリレーのリセットの注意を重ねない', () => {
    const source = `${BASE}wire KIV 1.25sq red {
  R2: CP1.2 -- THR1.95
  3:  THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2
}
`;
    expect(read(source).issues.filter((i) => i.rule === 'coil-always-on').length).toBe(1);
    expect(found(source)).toEqual([]);
  });
});

describe('入り切りを繰り返す（coil-flutter）', () => {
  it('CR1 が入ると CR2 が入り、CR2 の b 接点が CR1 を切る回路は、運転ボタンを押すとばたつく', () => {
    const source = `${BASE}CR1 = mitsubishi.sr-t5.4a1b.ac200v "運転"
CR2 = mitsubishi.sr-t5.4a1b.ac200v "確認"
wire KIV 1.25sq red {
  R2: CP1.2 -- PB1.1
  1:  PB1.2 -- PB2.3 -- CR1.13
  2:  PB2.4 -- CR1.14 -- CR2.51
  3:  CR2.52 -- CR1.A1
  R3: PB1.1 -- CR1.23
  4:  CR1.24 -- CR2.A1
  R3: CR1.23 -- CR1.33
  5:  CR1.34 -- THR1.95
  6:  THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2 -- CR1.A2
  S2: CR1.A2 -- CR2.A2
}
`;
    const issues = issuesOf(source).filter((i) => i.rule === 'coil-flutter');
    expect(issues.map((i) => i.severity)).toEqual(['warning']);
    expect(issues[0].message).toContain('「PB2 を押す」と操作すると、入り切りを繰り返します');
    expect(issues[0].devices).toEqual(expect.arrayContaining(['CR1', 'CR2']));
  });
});

describe('回路テンプレートの組み合わせ', () => {
  it('セーフティリレー + 直入れ起動（運転・停止の自己保持が、安全出力で切れる）には出ない', () => {
    expect(found(['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'dol-starter'].map(template).join('\n'))).toEqual([]);
  });

  it('PLC のリレー出力だけ（非常停止がない）には出ない', () => {
    expect(found(['incoming-3p200v', 'dc24v-supply', 'plc-kv8000-io', 'relay-output'].map(template).join('\n'))).toEqual([]);
  });
});
