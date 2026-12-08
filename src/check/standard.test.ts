import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { buildModel } from './model';
import { createSimulator, operate, startSession } from './simulate';

/**
 * 標準回路（メーカーの標準接続・教科書どおりの形）に、警告を出し過ぎないこと。
 * 4 回目の設計の見直しで、正しい回路に警告が出たものを写した。
 */
const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const read = (source: string) => {
  const r = readSource(source, options);
  expect(r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
  return r;
};
const found = (source: string, rules: string[]) =>
  read(source)
    .issues.filter((i) => rules.includes(i.rule))
    .map((i) => `${i.severity} ${i.rule} ${i.devices[0]}`);
const run = (source: string, ops: string[]) => {
  const r = read(source);
  const sim = createSimulator(buildModel(r.diagram!, getDeviceDefinition, () => {}));
  let session = startSession(sim);
  const texts: string[] = [];
  for (const op of ops) {
    const sign = op[0] === '+' || op[0] === '-' ? op[0] : '';
    const eq = /^([^=]+)=(.+)$/.exec(op);
    const name = eq ? eq[1] : op.slice(sign.length);
    const c = sim.controls.find((x) => x.label === name || x.device === name)!;
    const res = operate(sim, session, c, eq ? { position: eq[2] } : sign === '+' ? 'on' : sign === '-' ? 'off' : 'tap');
    session = res.session;
    texts.push(res.text);
  }
  return { texts, on: session.snap.loads.filter((l) => l.on).map((l) => l.name), sim };
};

/** 受電・主幹・操作回路のサーキットプロテクタと、モーター 1 台の主回路 */
const BASE = `PS1  = generic.power-source.3p200v "受電"
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20) "主幹"
CP1  = mitsubishi.cp30-ba.2p(ratedCurrent=3) "操作回路"
MCCB1 = mitsubishi.nf32-sv.3p(ratedCurrent=10) "M1 分岐"
MC1  = mitsubishi.s-t21.ac200v "M1"
THR1 = mitsubishi.th-t25(heater=3.6)
M1   = generic.motor.3p(ratedCurrent=3.6) "ポンプ"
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
/** 2 台目のモーターの主回路 */
const MOTOR2 = `MCCB2 = mitsubishi.nf32-sv.3p(ratedCurrent=10) "M2 分岐"
MC2  = mitsubishi.s-t21.ac200v "M2"
THR2 = mitsubishi.th-t25(heater=3.6)
M2   = generic.motor.3p(ratedCurrent=3.6) "コンベア 2"
wire KIV 3.5sq black {
  [R1, S1, T1]: MCCB1.[1, 3, 5] -- MCCB2.[1, 3, 5]
}
wire KIV 2sq black {
  [R6, S6, T6]: MCCB2.[2, 4, 6] -- MC2.[1/L1, 3/L2, 5/L3]
  [U3, V3, W3]: MC2.[2/T1, 4/T2, 6/T3] -- THR2.[1/L1, 3/L2, 5/L3]
  [U2, V2, W2]: THR2.[2/T1, 4/T2, 6/T3] -- M2.[U, V, W]
}
E: M1.E -- M2.E green 2sq
`;

describe('標準回路に警告を出し過ぎない', () => {
  it('フロートなしスイッチ 61F-G の自動給水（Tc-Tb → サーマル → コイル）は、常時励磁の警告にしない。動かすと、液面の検出で入り切りする', () => {
    const source = `${BASE}LV1 = omron.61f-g "給水制御"
LE1 = omron.ps-3s "受水槽"
wire KIV 1.25sq red {
  R2: CP1.2 -- LV1.S0
  S2: CP1.4 -- LV1.S2
  R2: LV1.S0 -- LV1.Tc
  20: LV1.Tb -- THR1.95
  21: THR1.96 -- MC1.A1
  S2: LV1.S2 -- MC1.A2
}
wire KIV 1.25sq white {
  E1: LV1.E1 -- LE1.E1
  E2: LV1.E2 -- LE1.E2
}
E: LV1.E3 -- LE1.E3 green 2sq
E: LE1.E3 -- PS1.PE green 2sq
`;
    expect(found(source, ['coil-always-on', 'stop-bypassed'])).toEqual([]);
    const { texts, on, sim } = run(source, ['+LV1', '-LV1']);
    expect(sim.controls.map((c) => `${c.label} ${c.kind}`)).toContain('LV1 toggle');
    expect(texts[0]).toBe('LV1 が検出する（液面が上限（E1）に達する） → 切れる: MC1・M1');
    expect(texts[1]).toContain('入る: MC1・M1');
    expect(on.sort()).toEqual(['M1', 'MC1']);
  });

  it('フロートスイッチの b 接点だけで入り切りするポンプ（自動運転）も、常時励磁の警告にしない', () => {
    const source = `${BASE}LS1 = generic.float-switch(contact=b) "上限（満水）"
wire KIV 1.25sq red {
  R2: CP1.2 -- LS1.BK
  20: LS1.WH -- THR1.95
  21: THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2
}
`;
    expect(found(source, ['coil-always-on'])).toEqual([]);
  });

  it('運転の接点がない（サーマルリレーの b 接点だけ）コイルは、これまでどおり常時励磁の警告', () => {
    const source = `${BASE}wire KIV 1.25sq red {
  R2: CP1.2 -- THR1.95
  21: THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2
}
`;
    expect(found(source, ['coil-always-on'])).toEqual(['warning coil-always-on MC1']);
  });

  it('手動／自動の切り換え（自動はフロートスイッチで自己保持）: 自動の経路が停止ボタンを通らなくても、警告にしない', () => {
    const source = `${BASE}PB1 = fuji.ar22f0r-11(color=R) "停止"
PB2 = fuji.ar22f0r-11(color=G) "運転"
COS1 = omron.a22ns-3bm-g101 "手動／切／自動"
LSH = generic.float-switch(contact=b) "上限（満水）"
LSL = generic.float-switch(contact=b) "下限"
wire KIV 1.25sq red {
  R2: CP1.2 -- THR1.95
  1:  THR1.96 -- COS1.P1-3
  1:  COS1.P1-3 -- COS1.P3-3
  2:  COS1.P1-4 -- PB1.1
  3:  PB1.2 -- PB2.3 -- MC1.13
  4:  PB2.4 -- MC1.14 -- MC1.A1
  5:  COS1.P3-4 -- LSH.BK
  6:  LSH.WH -- LSL.BK -- MC1.43
  4:  LSL.WH -- MC1.44 -- MC1.14
  S2: CP1.4 -- MC1.A2
}
`;
    expect(found(source, ['stop-bypassed', 'coil-always-on'])).toEqual([]);
  });

  it('逆順停止（M2 が入っている間は M1 を止めさせない。停止ボタンと並列に MC2 の a 接点）は、警告でなく注意', () => {
    const source = `${BASE}${MOTOR2}PB1 = fuji.ar22f0r-11(color=R) "M1 停止"
PB2 = fuji.ar22f0r-11(color=G) "M1 運転"
PB3 = fuji.ar22f0r-11(color=R) "M2 停止"
PB4 = fuji.ar22f0r-11(color=G) "M2 運転"
wire KIV 1.25sq red {
  R2: CP1.2 -- THR1.95
  1:  THR1.96 -- PB1.1
  1:  PB1.1 -- MC2.43
  2:  PB1.2 -- MC2.44
  2:  PB1.2 -- PB2.3
  2:  PB2.3 -- MC1.13
  3:  PB2.4 -- MC1.14
  3:  MC1.14 -- MC1.A1
  R2: THR1.95 -- THR2.95
  11: THR2.96 -- MC1.43
  12: MC1.44 -- PB3.1
  13: PB3.2 -- PB4.3 -- MC2.13
  14: PB4.4 -- MC2.14 -- MC2.A1
  S2: CP1.4 -- MC1.A2 -- MC2.A2
}
`;
    const issues = read(source).issues.filter((i) => i.rule === 'stop-bypassed');
    expect(issues.map((i) => `${i.severity} ${i.devices.join(',')}`)).toEqual(['info MC1,PB1,MC2']);
    expect(issues[0].message).toContain('MC2 が入っている間は、PB1 を押しても切れません');
    expect(issues[0].message).toContain('逆順停止');
    // 動かすと、そのとおりになる
    const { texts } = run(source, ['PB2', 'PB4', 'PB1', 'PB3', 'PB1']);
    expect(texts[2]).toBe('PB1 を押して離す → 押している間 変わらない、離したあと そのまま');
    expect(texts[4]).toContain('切れる: MC1・M1');
  });

  it('3 台の逆順停止: 先に動かす機器の停止ボタンを、あとの機器の自己保持が通らなくても警告しない（あとの機器は自分の停止ボタンで止まる）', () => {
    // 5 回目の設計の見直しで、正しい回路に「PB3 を押しても切れません」の警告が出たもの。
    // M3 の回路は MC2 のコイルの手前から取る。PB3（M2 の停止）と並列に MC3 の a 接点（M3 が入っている間は M2 を止めさせない）
    const main = (n: number) => `MCCB${n} = mitsubishi.nf32-sv.3p(ratedCurrent=10)
MC${n}  = mitsubishi.s-t21.ac200v
THR${n} = mitsubishi.th-t25(heater=3.6)
M${n}   = generic.motor.3p(ratedCurrent=3.6)
wire KIV 2sq black {
  ELB1.[2, 4, 6] -- MCCB${n}.[1, 3, 5]
  MCCB${n}.[2, 4, 6] -- MC${n}.[1/L1, 3/L2, 5/L3]
  MC${n}.[2/T1, 4/T2, 6/T3] -- THR${n}.[1/L1, 3/L2, 5/L3]
  THR${n}.[2/T1, 4/T2, 6/T3] -- M${n}.[U, V, W]
}
PS1.PE -- M${n}.E green 2sq
`;
    const source = `PS1  = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)
CP1  = mitsubishi.cp30-ba.2p(ratedCurrent=3)
wire KIV 3.5sq black {
  PS1.[R, S, T] -- ELB1.[1, 3, 5]
  ELB1.[2, 4] -- CP1.[1, 3]
}
${main(1)}${main(2)}${main(3)}PB1 = fuji.ar22f0r-11(color=R) "M1 停止"
PB2 = fuji.ar22f0r-11(color=G) "M1 運転"
PB3 = fuji.ar22f0r-11(color=R) "M2 停止"
PB4 = fuji.ar22f0r-11(color=G) "M2 運転"
PB5 = fuji.ar22f0r-11(color=R) "M3 停止"
PB6 = fuji.ar22f0r-11(color=G) "M3 運転"
wire KIV 1.25sq red {
  CP1.2 -- THR1.95
  THR1.96 -- PB1.1 -- MC2.43
  PB1.2 -- MC2.44
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- MC1.A1
  CP1.2 -- THR2.95
  THR2.96 -- MC1.43
  MC1.44 -- PB3.1 -- MC3.43
  PB3.2 -- MC3.44
  PB3.2 -- PB4.3 -- MC2.13
  PB4.4 -- MC2.14 -- MC2.A1
  MC2.A1 -- THR3.95
  THR3.96 -- PB5.1
  PB5.2 -- PB6.3 -- MC3.13
  PB6.4 -- MC3.14 -- MC3.A1
  CP1.4 -- MC1.A2 -- MC2.A2 -- MC3.A2
}
`;
    const issues = read(source).issues.filter((i) => i.rule === 'stop-bypassed');
    // 先に動かす機器（MC1・MC2）の側の注意だけ。MC3 には出さない
    expect(issues.map((i) => `${i.severity} ${i.devices[0]}`)).toEqual(['info MC1', 'info MC2']);
    // 動かすと: 3 台とも入ったあと、PB3（M2 の停止）では何も切れない。PB5（M3 の停止）で M3 が止まり、そのあと PB3 で M2 が止まる
    const { texts } = run(source, ['PB2', 'PB4', 'PB6', 'PB3', 'PB5', 'PB3']);
    expect(texts[3]).toBe('PB3 を押して離す → 押している間 変わらない、離したあと そのまま');
    expect(texts[4]).toContain('切れる: MC3・M3');
    expect(texts[5]).toContain('切れる: MC2・M2');
  });

  it('自己保持の経路が停止ボタンを通らない誤り（a 接点を停止ボタンの手前から取った）は、これまでどおり警告', () => {
    const source = `${BASE}PB1 = fuji.ar22f0r-11(color=R) "停止"
PB2 = fuji.ar22f0r-11(color=G) "運転"
wire KIV 1.25sq red {
  R2: CP1.2 -- PB1.1
  R2: PB1.1 -- MC1.13
  1:  PB1.2 -- PB2.3
  2:  PB2.4 -- MC1.14 -- THR1.95
  3:  THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2
}
`;
    expect(found(source, ['stop-bypassed'])).toEqual(['warning stop-bypassed MC1']);
  });

  it('運転指令のリレーの a 接点と寸動ボタンの並列で電磁接触器を動かす回路に、自己保持の取り違えを言わない', () => {
    const control = (relay: string) => `${BASE}PB1 = fuji.ar22f0r-11(color=R) "停止"
PB2 = fuji.ar22f0r-11(color=G) "運転"
PB3 = fuji.ar22f0r-11(color=W) "寸動"
CR1 = ${relay} "運転指令"
wire KIV 1.25sq red {
  R2: CP1.2 -- PB1.1
  1:  PB1.2 -- PB2.3 -- CR1.13
  2:  PB2.4 -- CR1.14 -- CR1.A1
  R2: PB1.1 -- CR1.23
  R2: CR1.23 -- PB3.3
  3:  CR1.24 -- THR1.95
  3:  THR1.95 -- PB3.4
  4:  THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2 -- CR1.A2
}
`;
    expect(found(control('mitsubishi.sr-t5.4a1b.ac200v'), ['hold-other-device'])).toEqual([]);
    const { texts, on } = run(control('mitsubishi.sr-t5.4a1b.ac200v'), ['PB3', 'PB2', 'PB1']);
    expect(texts[0]).toBe('PB3 を押して離す → 押している間 入る: MC1・M1、離したあと 切れる: MC1・M1');
    expect(texts[1]).toBe('PB2 を押して離す → 押している間 入る: MC1・M1・CR1、離したあと そのまま');
    expect(on).toEqual([]);
  });
});

describe('サーマルリレーと電磁接触器の組み合わせ（overload-pairing）', () => {
  const control = `PB1 = fuji.ar22f0r-11(color=R) "停止"
PB2 = fuji.ar22f0r-11(color=G) "運転"
wire KIV 1.25sq red {
  R2: CP1.2 -- PB1.1
  1:  PB1.2 -- PB2.3 -- MC1.13
  2:  PB2.4 -- MC1.14 -- THR1.95
  3:  THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2
}
`;

  it('S-T21 に TH-T25（直結できる組み合わせ）は、何も言わない', () => {
    expect(found(`${BASE}${control}`, ['overload-pairing'])).toEqual([]);
  });

  it('S-T21 に TH-T18 は、直結できないことと、合うサーマルリレーを注意で知らせる', () => {
    const r = read(`${BASE.replace('mitsubishi.th-t25', 'mitsubishi.th-t18')}${control}`);
    const issues = r.issues.filter((i) => i.rule === 'overload-pairing');
    expect(issues.map((i) => `${i.severity} ${i.devices.join(',')}`)).toEqual(['info THR1,MC1']);
    expect(issues[0].message).toContain('THR1（TH-T18）: MC1（S-T21） の二次側に直結できるサーマルリレーではありません');
    expect(issues[0].message).toContain('S-T21 に合うサーマルリレー（TH-T25）');
  });

  it('S-T10 に TH-T18（直結できる組み合わせ）は、何も言わない', () => {
    const source = `${BASE.replace('mitsubishi.th-t25', 'mitsubishi.th-t18').replace('mitsubishi.s-t21.ac200v', 'mitsubishi.s-t10.ac200v')}${control}`;
    expect(found(source, ['overload-pairing'])).toEqual([]);
  });
});

describe('動かして確かめる: 実物との差を小さくする', () => {
  it('3 ノッチの切り換えスイッチは、中央（接点がどれも開く位置）から始まり、間の位置を通って動く', () => {
    // 位置 2 = 連続（自己保持の経路が生きる）、位置 1・中央 = 寸動
    const source = `${BASE}PB1 = fuji.ar22f0r-11(color=R) "停止"
PB2 = fuji.ar22f0r-11(color=G) "運転"
COS1 = omron.a22ns-3bm-g101 "寸動／連続"
wire KIV 1.25sq red {
  R2: CP1.2 -- PB1.1
  1:  PB1.2 -- PB2.3 -- MC1.13
  5:  MC1.14 -- COS1.P3-3
  2:  COS1.P3-4 -- PB2.4
  2:  PB2.4 -- THR1.95
  3:  THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2
}
`;
    const { sim } = run(source, []);
    const cos = sim.controls.find((c) => c.device === 'COS1')!;
    expect(cos.positions).toEqual(['1', '0', '2']);
    expect(cos.home).toBe('0');
    // はじめ（中央）は寸動: 離すと切れる。位置 2 にすると自己保持する。1 へ戻すと、中央を通って自己保持が切れる
    const r = run(source, ['PB2', 'COS1=2', 'PB2', 'COS1=1', 'COS1=1']);
    expect(r.texts[0]).toContain('離したあと 切れる: MC1・M1');
    expect(r.texts[2]).toContain('離したあと そのまま');
    expect(r.texts[3]).toBe('COS1 を 1 にする（0 を通る） → 切れる: MC1・M1');
    expect(r.texts[4]).toBe('COS1 を 1 にする → いまもこの位置です（変わらない）');
  });

  it('2 ノッチ 1a1b の切り換えスイッチ: 位置 1 で 1-2、位置 2 で 3-4 が閉じる（手動／自動）', () => {
    const source = `${BASE}PB2 = fuji.ar22f0r-11(color=G) "手動運転"
COS1 = omron.a22ns-2bm-g102 "手動／自動"
LS1 = generic.float-switch(contact=a) "下限"
wire KIV 1.25sq red {
  R2: CP1.2 -- COS1.1
  R2: COS1.1 -- COS1.3
  10: COS1.2 -- PB2.3
  11: COS1.4 -- LS1.BK
  2:  PB2.4 -- THR1.95
  2:  LS1.WH -- THR1.95
  3:  THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2
}
`;
    expect(found(source, ['short-circuit', 'coil-always-on', 'unconnected'])).toEqual([]);
    // 位置 1（手動）: 押している間だけ動く。位置 2（自動）: 手動のボタンは効かず、フロートスイッチで動く
    const r = run(source, ['+PB2', '-PB2', 'COS1=2', '+PB2', '+LS1']);
    expect(r.texts[0]).toContain('入る: MC1・M1');
    // 位置を選ぶ文に、その位置で閉じる接点（端子）を添える（どの端子がどの位置かを、配線を直すときに読める）
    expect(r.texts[2]).toBe('COS1 を 2 にする（接点 3–4 が閉じる） → 変わらない');
    expect(r.texts[3]).toContain('変わらない');
    expect(r.texts[4]).toContain('入る: MC1・M1');
    expect(run(source, ['COS1=1']).texts[0]).toBe('COS1 を 1 にする（接点 1–2 が閉じる） → いまもこの位置です（変わらない）');
  });

  it('押して離したとき、一部だけが切れるなら、入ったままのものも言う（自己保持がないように読ませない）', () => {
    // 運転指令リレー RY1 は押している間だけ。電磁接触器 MC1 は自分の a 接点で保持する
    const source = `${BASE}PB1 = fuji.ar22f0r-11(color=R) "停止"
PB2 = fuji.ar22f0r-11(color=G) "運転"
RY1 = mitsubishi.sr-t5.5a.ac200v "運転指令"
wire KIV 1.25sq red {
  R2: CP1.2 -- PB1.1
  1:  PB1.2 -- PB2.3 -- RY1.13
  1:  PB1.2 -- MC1.13
  5:  PB2.4 -- RY1.A1
  2:  RY1.14 -- MC1.14
  2:  MC1.14 -- THR1.95
  3:  THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2 -- RY1.A2
}
`;
    const r = run(source, ['PB2', 'PB1']);
    expect(r.texts[0]).toBe('PB2 を押して離す → 押している間 入る: MC1・M1・RY1、離したあと 切れる: RY1（MC1・M1 は入ったまま）');
    // 全部が切れる・全部が残るときは、添えない
    expect(r.texts[1]).toBe('PB1 を押して離す → 押している間 切れる: MC1・M1、離したあと そのまま');
  });

  it('寸動ボタン（1a1b）の b 接点で自己保持を切る回路は、接点の切り換わりの早さで結果が変わることを言う', () => {
    const source = `${BASE}PB1 = fuji.ar22f0r-11(color=R) "停止"
PB2 = fuji.ar22f0r-11(color=G) "運転"
PB3 = fuji.ar22f0r-11(color=W) "寸動"
wire KIV 1.25sq red {
  R2: CP1.2 -- PB1.1
  1:  PB1.2 -- PB2.3 -- MC1.13
  1:  PB2.3 -- PB3.3
  6:  MC1.14 -- PB3.1
  2:  PB3.2 -- PB2.4
  2:  PB2.4 -- PB3.4
  2:  PB3.4 -- THR1.95
  4:  THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2
}
`;
    const r = run(source, ['PB3', 'PB1', 'PB2']);
    expect(r.texts[0]).toContain('離したあと そのまま（※ PB3 の a 接点と b 接点は同時には切り換わりません。切り換わる間にリレー・電磁接触器が落ちると、MC1・M1 が切れます');
    // ふつうの運転ボタン（a 接点だけ）には付かない
    expect(r.texts[2]).not.toContain('※');
    const issues = read(source).issues.filter((i) => i.rule === 'contact-race');
    expect(issues.map((i) => `${i.severity} ${i.devices[0]}`)).toEqual(['info PB3']);
    expect(issues[0].message).toContain('PB3（寸動）を離したときに、M1 が入ったままになることがあります');
  });

  it('自己保持のない運転ボタン（押している間だけ動く）は、注意で知らせる。自己保持があれば出ない', () => {
    const control = (hold: string) => `${BASE}PB1 = fuji.ar22f0r-11(color=R) "停止"
PB2 = fuji.ar22f0r-11(color=G) "運転"
wire KIV 1.25sq red {
  R2: CP1.2 -- PB1.1
  1:  PB1.2 -- PB2.3${hold}
  2:  PB2.4 -- THR1.95
  3:  THR1.96 -- MC1.A1
  S2: CP1.4 -- MC1.A2
}
`;
    const issues = read(control('')).issues.filter((i) => i.rule === 'run-not-held');
    expect(issues.map((i) => `${i.severity} ${i.devices.join(',')}`)).toEqual(['info M1,PB2,MC1']);
    expect(issues[0].message).toContain('PB2（運転）を押している間だけ動き、離すと止まります');
    expect(found(control(' -- MC1.13\n  2:  MC1.14 -- PB2.4'), ['run-not-held'])).toEqual([]);
  });

  it('正転・逆転の電磁接触器が両方入った状態は、短絡することを知らせる', () => {
    const source = `PS1  = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)
CP1  = mitsubishi.cp30-ba.2p(ratedCurrent=3)
MCF  = mitsubishi.s-t10.ac200v "正転"
MCR  = mitsubishi.s-t10.ac200v "逆転"
THR1 = mitsubishi.th-t18(heater=3.6)
M1   = generic.motor.3p(ratedCurrent=3.6)
PB0  = fuji.ar22f0r-11(color=R) "停止"
PBF  = fuji.ar22f0r-11(color=G) "正転"
PBR  = fuji.ar22f0r-11(color=G) "逆転"
wire KIV 2sq black {
  PS1.[R, S, T] -- ELB1.[1, 3, 5]
  ELB1.[2, 4] -- CP1.[1, 3]
  ELB1.[2, 4, 6] -- MCF.[1/L1, 3/L2, 5/L3]
  MCF.[1/L1, 3/L2, 5/L3] -- MCR.[1/L1, 3/L2, 5/L3]
  MCF.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]
  MCR.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 5/L3, 3/L2]
  THR1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
}
E: PS1.PE -- M1.E green 2sq
wire KIV 1.25sq red {
  R2: CP1.2 -- PB0.1
  1:  PB0.2 -- THR1.95
  2:  THR1.96 -- PBF.3 -- PBR.3
  2:  PBF.3 -- MCF.13
  2:  PBR.3 -- MCR.13
  3:  PBF.4 -- MCF.14 -- MCF.A1
  4:  PBR.4 -- MCR.14 -- MCR.A1
  S2: CP1.4 -- MCF.A2 -- MCR.A2
}
`;
    const r = read(source);
    const sim = createSimulator(buildModel(r.diagram!, getDeviceDefinition, () => {}));
    let session = startSession(sim);
    session = operate(sim, session, sim.controls.find((c) => c.device === 'PBF')!, 'tap').session;
    expect(session.snap.shorts).toEqual([]);
    session = operate(sim, session, sim.controls.find((c) => c.device === 'PBR')!, 'tap').session;
    expect(session.snap.shorts).toEqual(['S相 と T相']);
  });
});
