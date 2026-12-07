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
    expect(noPower.map((i) => i.message)).toContain('PL1 の端子 X2 に電源が来ていません（OUT1 の出力のコモン COM0 に電源がつながっていないため）');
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
    expect(m?.message).toBe('同じ線（共締め・端子台・リンクでつながった範囲）に違う線番 R・R9 が付いています（分岐した電線にも同じ線番を付けます。どれか 1 つにそろえてください）');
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
    expect(thin[0].message).toContain('20A には 3.5sq 以上の電線にするか、保護機器の定格を下げてください');
  });
});
