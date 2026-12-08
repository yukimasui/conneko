import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';

/** 配線言語で書いた図面の、配線チェックの指摘（rule と文） */
const issuesOf = (source: string) => {
  const r = readSource(source, { lookup: getDeviceDefinition, defs: deviceDefinitions });
  expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  return r.issues.map((i) => ({ rule: i.rule, message: i.message }));
};

describe('指摘の文に、原因と直し方の手がかりを添える', () => {
  const plc = `PSU1 = generic.psu.dc24v
PLC1 = keyence.kv-8000.cpu {
  OUT1 = keyence.kv-c32tc.output
}
TB2 = generic.mil-terminal-block.34p
PL1 = generic.pilot-lamp.dc24v
OUT1.CN1 -- TB2.CN
wire KIV 0.75sq blue {
  P24: PSU1.+V1 -- PLC1.24V+ -- PL1.X1
  N24: PSU1.-V1 -- PLC1.24V-
  R000: OUT1.R000 -- PL1.X2
}
`;

  it('出力のコモンに電源をつないでいないとき、負荷の「電源が来ていません」に原因を書く', () => {
    const noPower = issuesOf(plc).filter((i) => i.rule === 'no-power');
    expect(noPower.map((i) => i.message)).toContain('PL1 の端子 X2 に電源が来ていません（OUT1 の出力のコモン COM0 に電源がつながっていないため。このコモンは 0V（−）へつなぎ、負荷の反対側を +24V へつなぎます）');
    // コモンそのものの指摘にも、つなぐ極を書く
    expect(noPower.find((i) => i.message.startsWith('OUT1 の端子 COM0'))?.message).toContain('（このコモンは 0V（−）へつなぎます。出力のコモンなら、負荷の反対側は +24V へつなぎます）');
  });

  it('同じ線番を電位の異なる電線に使ったときは、線番の付け方を添える', () => {
    const src = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p
M0: PS1.R -- ELB1.1
M0: PS1.S -- ELB1.3
`;
    const m = issuesOf(src).find((i) => i.rule === 'wire-no-duplicate');
    expect(m?.message).toBe('線番 M0 が電位の異なる電線に使われています（線番は、導通している範囲で 1 つです。保護機器・接点・コイルを通った先は別の線番にし、分岐した電線は同じ線番のままにします。三相は R1・S1・T1 のように、相ごとに別の線番です）');
  });

  it('コモンをつなげば、電源の指摘は消える', () => {
    const wired = plc.replace('  N24: PSU1.-V1 -- PLC1.24V-\n', '  N24: PSU1.-V1 -- PLC1.24V- -- OUT1.COM0\n');
    expect(issuesOf(wired).filter((i) => i.rule === 'no-power')).toEqual([]);
  });

  it('出力を通らない端子の「電源が来ていません」には原因を書かない', () => {
    const src = 'PL1 = generic.pilot-lamp.dc24v\nPL2 = generic.pilot-lamp.dc24v\nPL1.X1 -- PL2.X1  blue 0.75sq\n';
    const noPower = issuesOf(src).filter((i) => i.rule === 'no-power');
    expect(noPower.length).toBeGreaterThan(0);
    for (const i of noPower) expect(i.message).not.toContain('コモン');
  });

  it('図面に電源がないときは、最初の「電源が来ていません」に、電源の機器を置くよう添える（1 件だけ）', () => {
    const src = 'PL1 = generic.pilot-lamp.dc24v\nPL2 = generic.pilot-lamp.dc24v\nPL1.X1 -- PL2.X1  blue 0.75sq\n';
    const noPower = issuesOf(src).filter((i) => i.rule === 'no-power');
    expect(noPower.filter((i) => i.message.includes('generic.power-source.3p200v'))).toHaveLength(1);
    expect(noPower[0].message).toContain('図面に電源がありません');
    // 電源のある図面では添えない
    const withSource = `PSU1 = generic.psu.dc24v\n${src}`;
    for (const i of issuesOf(withSource).filter((x) => x.rule === 'no-power')) expect(i.message).not.toContain('図面に電源がありません');
  });

  it('負荷どうしを直列につないだときは、「電源が来ていません」に、直列にはつなげないことを添える', () => {
    const src = `PSU1 = generic.psu.dc24v
PL1 = generic.pilot-lamp.dc24v
PL2 = generic.pilot-lamp.dc24v
PSU1.+V1 -- PL1.X1  blue 0.75sq
PL1.X2 -- PL2.X1  blue 0.75sq
PL2.X2 -- PSU1.-V1  blue 0.75sq
`;
    const noPower = issuesOf(src).filter((i) => i.rule === 'no-power');
    expect(noPower.map((i) => i.message.slice(0, 3)).sort()).toEqual(['PL1', 'PL2']);
    expect(noPower.find((i) => i.message.startsWith('PL1'))?.message).toContain('つないだ先は PL2 の端子 X1');
    expect(noPower[0].message).toContain('負荷は直列にはつなげません');
  });

  it('PLC の入力のコモンに電源が来ていないときは、プラスコモン・マイナスコモンの選び方を添える', () => {
    const src = `PSU1 = generic.psu.dc24v
PLC1 = keyence.kv-8000.cpu {
  IN1 = keyence.kv-c32xc.input
}
TB1 = generic.mil-terminal-block.34p
CBL1: IN1.CN1 -- TB1.CN
PH1 = keyence.pz-g41(output=N)
PSU1.+V1 -- PLC1.24V+  blue 0.75sq
PSU1.-V1 -- PLC1.24V-  blue 0.75sq
PSU1.+V1 -- PH1.BN  blue 0.75sq
PSU1.-V1 -- PH1.BU  blue 0.75sq
R000: PH1.BK -- IN1.R000  blue 0.75sq
`;
    const com = issuesOf(src).filter((i) => i.rule === 'no-power' && i.message.includes('COM0'));
    expect(com).toHaveLength(1);
    expect(com[0].message).toContain('NPN 出力のセンサー・0V 側へ落とす接点をつなぐなら +24V へ（プラスコモン）、PNP 出力のセンサーなら 0V へ（マイナスコモン）');
  });

  it('単相の N（接地側電線）は、白・水色・灰でも色の注意を出さない。L を白にすれば出す', () => {
    const src = (n: string, l = 'black') => `PS1 = generic.power-source.1p100v
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
PSU1 = generic.psu.dc24v
L: PS1.L -- CP1.1  ${l} 1.25sq
N: PS1.N -- CP1.3  ${n} 1.25sq
L1: CP1.2 -- PSU1.L  ${l} 1.25sq
N1: CP1.4 -- PSU1.N  ${n} 1.25sq
E: PS1.PE -- PSU1.PE  green 2sq
`;
    const colors = (s: string) => issuesOf(s).filter((i) => i.rule === 'wire-color');
    for (const n of ['white', 'light-blue', 'gray', 'black']) expect(colors(src(n))).toEqual([]);
    expect(colors(src('white', 'white')).length).toBeGreaterThan(0);
  });

  it('線番の食い違いには、そろえ方を書く', () => {
    const src = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p
CP1 = mitsubishi.cp30-ba.2p
R: PS1.R -- ELB1.1
R9: PS1.R -- CP1.1
`;
    const m = issuesOf(src).find((i) => i.rule === 'wire-no-mismatch');
    expect(m?.message).toBe('同じ線（共締め・端子台・リンクでつながった範囲）に違う線番 R・R9 が付いています（分岐した電線にも同じ線番を付けます。どれか 1 つにそろえてください。例: R に）');
  });
});

describe('指摘から、次に書くことが分かる', () => {
  const read = (source: string) => readSource(source, { lookup: getDeviceDefinition, defs: deviceDefinitions });

  it('未接続の端子は、印字と端子 ID が違うとき ID を添える（PLC の電源は + ではなく 24V+ と書く）', () => {
    const r = read('PLC1 = keyence.kv-8000.cpu\n');
    const texts = r.issues.filter((i) => i.rule === 'unconnected').map((i) => i.message);
    expect(texts.some((t) => t.includes('端子 +（24V+） が未接続です'))).toBe(true);
  });

  it('印字の −・+ は、半角の - + で書ける', () => {
    const r = read('PSU1 = generic.psu.dc24v\nPLC1 = keyence.kv-8000.cpu\nPSU1.+V1 -- PLC1.+\nPSU1.-V1 -- PLC1.-\n');
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(r.diagram.wires.map((w) => w.to.terminal)).toEqual(['24V+', '24V-']);
  });

  it('電線が細いときは、必要な太さを言う', () => {
    const r = read(`PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=5)
[R, S, T]: PS1.[R, S, T] -- ELB1.[1, 3, 5]  3.5sq
ELB1.2 -- CP1.1  1.25sq
ELB1.4 -- CP1.3  1.25sq
`);
    const thin = r.issues.filter((i) => i.rule === 'wire-too-thin');
    expect(thin).toHaveLength(2);
    // どの保護機器の下流か（定格を下げる相手）も言う
    expect(thin[0].message).toContain('20A には 3.5sq 以上の電線にするか、保護機器 ELB1 の定格を下げてください');
  });
});

describe('制御電源の一次側の色', () => {
  const colors = (color: string) =>
    readSource(
      `PS1 = generic.power-source.1p100v
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
PSU1 = generic.psu.dc24v
PL1 = generic.pilot-lamp.dc24v
L1: PS1.L -- CP1.1 black 2sq
N1: PS1.N -- CP1.3 white 2sq
L2: CP1.2 -- PSU1.L ${color} 0.75sq
N2: CP1.4 -- PSU1.N white 0.75sq
PS1.PE -- PSU1.PE green-yellow 2sq
PSU1.+V1 -- PL1.X1 blue 0.75sq
PSU1.-V1 -- PL1.X2 blue 0.75sq
`,
      { lookup: getDeviceDefinition, defs: deviceDefinitions },
    ).issues.filter((i) => i.rule === 'wire-color');

  it('サーキットプロテクタから DC 電源へ行く電線は、主回路の黒でも制御回路の赤・黄でも指摘しない', () => {
    expect(colors('black')).toEqual([]);
    expect(colors('red')).toEqual([]);
    expect(colors('yellow')).toEqual([]);
  });

  it('それ以外の色（青）は指摘する', () => {
    expect(colors('blue')).toHaveLength(1);
  });
});

describe('保護機器の指摘', () => {
  const read = (source: string) => readSource(source, { lookup: getDeviceDefinition, defs: deviceDefinitions }).issues.filter((i) => i.rule === 'no-protection');
  const single = (wires: string) => `PS1 = generic.power-source.1p100v
CP1 = mitsubishi.cp30-ba.1p(ratedCurrent=3)
PSU1 = generic.psu.dc24v
${wires}
PS1.PE -- PSU1.PE green-yellow 2sq
`;

  it('単相の L 側だけを 1 極の保護機器で切る回路は、指摘しない（N は接地側電線）', () => {
    expect(read(single('PS1.L -- CP1.1 black 2sq\nCP1.2 -- PSU1.L black 1.25sq\nPS1.N -- PSU1.N white 1.25sq'))).toEqual([]);
  });

  it('N 側にだけ保護機器を入れた回路は、指摘する', () => {
    expect(read(single('PS1.L -- PSU1.L black 1.25sq\nPS1.N -- CP1.1 white 1.25sq\nCP1.2 -- PSU1.N white 1.25sq'))).toHaveLength(1);
  });

  it('一部の相だけ保護を通っていないときは、その端子を言う', () => {
    const issues = read(`PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=15)
M1 = generic.motor.3p(ratedCurrent=3.6)
[R, S, T]: PS1.[R, S, T] -- ELB1.[1, 3, 5]
ELB1.2 -- M1.U
ELB1.4 -- M1.V
PS1.T -- M1.W
PS1.PE -- M1.E green-yellow
`);
    expect(issues.map((i) => i.message)).toEqual(['M1: 端子 W の上流に保護機器（ブレーカー・サーキットプロテクタなど）がありません']);
  });
});

describe('使っていない極', () => {
  // 3 極の漏電遮断器から、2 極のサーキットプロテクタで単相を取る（T 相は使わない）
  const base = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
PSU1 = generic.psu.dc24v
PL1 = generic.pilot-lamp.dc24v
wire KIV 3.5sq black {
  PS1.[R, S, T] -- ELB1.[1, 3, 5]
  ELB1.[2, 4] -- CP1.[1, 3]
}
CP1.[2, 4] -- PSU1.[L, N] black 1.25sq
PS1.PE -- PSU1.PE green-yellow 2sq
wire KIV 0.75sq blue {
  PSU1.+V1 -- PL1.X1
  PSU1.-V1 -- PL1.X2
}
`;

  it('二次側の空いた極は、未接続の警告ではなく注意にする', () => {
    const issues = issuesOf(base);
    expect(issues.filter((i) => i.rule === 'unconnected')).toEqual([]);
    expect(issues.filter((i) => i.rule === 'unused-pole')).toEqual([{ rule: 'unused-pole', message: 'ELB1: 端子 6 は使っていません（使わない極なら、このままでかまいません）' }]);
  });

  it('一次側・二次側とも空いた極は、まとめて 1 件の注意にする', () => {
    const issues = issuesOf(base.replace('PS1.[R, S, T] -- ELB1.[1, 3, 5]', 'PS1.[R, S] -- ELB1.[1, 3]'));
    expect(issues.filter((i) => i.rule === 'unconnected').map((i) => i.message)).toEqual([]);
    expect(issues.filter((i) => i.rule === 'unused-pole').map((i) => i.message)).toEqual(['ELB1: 端子 5・6 は使っていません（使わない極なら、このままでかまいません）']);
  });

  it('二次側をつないだ極の一次側が空いていれば、未接続の警告のまま', () => {
    const issues = issuesOf(base.replace('PS1.[R, S, T] -- ELB1.[1, 3, 5]', 'PS1.[R, T] -- ELB1.[1, 5]'));
    expect(issues.filter((i) => i.rule === 'unconnected').map((i) => i.message)).toContain('ELB1: 端子 3 が未接続です');
  });

  it('二次側をどこにもつないでいない機器は、未接続の警告のまま', () => {
    const issues = issuesOf('PS1 = generic.power-source.3p200v\nELB1 = mitsubishi.nv32-sv.3p\nPS1.[R, S, T] -- ELB1.[1, 3, 5] black 3.5sq\n');
    expect(issues.filter((i) => i.rule === 'unconnected')).toHaveLength(3);
    expect(issues.filter((i) => i.rule === 'unused-pole')).toEqual([]);
  });
});

describe('1 つの端子に集まる電線の本数', () => {
  const crowded = (source: string) =>
    readSource(source, { lookup: getDeviceDefinition, defs: deviceDefinitions }).issues.filter((i) => i.rule === 'crowded-terminal');
  const head = `PSU1 = generic.psu.dc24v
PL1 = generic.pilot-lamp.dc24v
PL2 = generic.pilot-lamp.dc24v
PL3 = generic.pilot-lamp.dc24v
`;

  it('2 本までは指摘しない。3 本目から注意（info）を出し、端子台・渡りで分けることを伝える', () => {
    expect(crowded(`${head}PSU1.+V1 -- PL1.X1\nPSU1.+V1 -- PL2.X1\n`)).toEqual([]);
    const issues = crowded(`${head}PSU1.+V1 -- PL1.X1\nPSU1.+V1 -- PL2.X1\nPSU1.+V1 -- PL3.X1\n`);
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe('info');
    expect(issues[0].devices).toEqual(['PSU1']);
    expect(issues[0].wires).toHaveLength(3);
    expect(issues[0].message).toContain('PSU1: 端子 +V（+V1） に電線が 3 本つながっています');
    // 電源の出力端子は、リンクにして配る書き方と、コモン端子台を示す
    expect(issues[0].message).toContain('電源の線は、リンクにすると分けて書けます（配線言語では PSU1.+V1 -- <P24> と書き、各機器は <P24> -- 機器.端子');
    expect(issues[0].message).toContain('コモン端子台（toyogiken.pcx-com22 など）や渡り配線で分けます');
    // リンクにして配れば、指摘は出ない
    expect(crowded(`${head}PSU1.+V1 -- <P24>\n<P24> -- PL1.X1\n<P24> -- PL2.X1\n<P24> -- PL3.X1\n`)).toEqual([]);
  });

  it('電源でない端子（表示灯の端子など）は、渡り配線・端子台で分けることを伝える', () => {
    const issues = crowded(`${head}PL4 = generic.pilot-lamp.dc24v\nPSU1.+V1 -- PL1.X1\nPL1.X1 -- PL2.X1\nPL1.X1 -- PL3.X1\nPL1.X1 -- PL4.X1\n`);
    expect(issues.map((i) => i.devices)).toEqual([['PL1']]);
    expect(issues[0].message).toContain('渡り配線（次の機器の端子から次へつなぐ。配線言語では A.1 -- B.1 -- C.1）か、端子台・コモン端子台で分けます');
  });

  it('渡り配線（表示灯の端子から次の表示灯へ）にすれば出ない', () => {
    expect(crowded(`${head}PSU1.+V1 -- PL1.X1 -- PL2.X1 -- PL3.X1\n`)).toEqual([]);
  });

  it('リンク（同じ名前どうしをつなぐ印）と、図面の外から来る電源の端子は数えない', () => {
    expect(crowded(`${head}PSU1.+V1 -- <P24>\nPL1.X1 -- <P24>\nPL2.X1 -- <P24>\nPL3.X1 -- <P24>\n`)).toEqual([]);
    const source = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p
ELB2 = mitsubishi.nv32-sv.3p
ELB3 = mitsubishi.nv32-sv.3p
PS1.R -- ELB1.1
PS1.R -- ELB2.1
PS1.R -- ELB3.1
`;
    expect(crowded(source)).toEqual([]);
  });
  it('電源が来ていない端子には、たどった先のどこで途切れているか（片側だけ配線した接点）を添える', () => {
    // リレー MY2N の接点は 9-5（a）・9-1（b）・12-8（a）・12-4（b）。別々の接点の端子 1 と 4 につないでしまった
    const src = `PS1 = generic.power-source.1p100v
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
PSU1 = generic.psu.dc24v
CR1 = omron.my2n.dc24
PB1 = fuji.ar22f0r-11(color=G)
PL1 = generic.pilot-lamp.dc24v
wire KIV 2sq black {
  PS1.[L, N] -- CP1.[1, 3]
  CP1.[2, 4] -- PSU1.[L, N]
}
PS1.PE -- PSU1.PE green 2sq
wire KIV 0.75sq blue {
  PSU1.+V1 -- PB1.3
  PB1.4 -- CR1.14
  CR1.13 -- PSU1.-V1
  PSU1.+V1 -- CR1.1
  CR1.4 -- PL1.X1
  PL1.X2 -- PSU1.-V1
}
`;
    const noPower = issuesOf(src).filter((i) => i.rule === 'no-power');
    expect(noPower.map((i) => i.message)).toEqual(['PL1 の端子 X1 に電源が来ていません（CR1 の端子 4 まではつながっていますが、その先の端子 12（4 との間が b 接点）に電線がありません。接点・中継の端子は、両側の端子に配線して、電源までつなぎます）']);
    // 接点の組（9-5）に直すと出ない
    const fixed = src.replace('PSU1.+V1 -- CR1.1', 'PSU1.+V1 -- CR1.9').replace('CR1.4 -- PL1.X1', 'CR1.5 -- PL1.X1');
    expect(issuesOf(fixed).filter((i) => i.rule === 'no-power')).toEqual([]);
  });
});
