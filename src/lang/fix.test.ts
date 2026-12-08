import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { checkSource } from './check';
import { fixSource } from './fix';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const HEAD = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=5)
PSU1 = generic.psu.dc24v
PL1 = generic.pilot-lamp.dc24v
PL2 = generic.pilot-lamp.dc24v
PS1.[R, S, T] -- ELB1.[1, 3, 5]  black 3.5sq
`;
/** 直せる指摘（色・太さ）の残り */
const fixable = (source: string) => checkSource(source, options).issues.filter((i) => i.fix).length;
const body = (source: string) => source.slice(HEAD.length);

describe('色・太さの指摘を、配線言語のソースに書き込んで直す', () => {
  it('色・太さの語があれば置き換え、なければ文の終わりに足す（ほかの文字はそのまま）', () => {
    const src = `${HEAD}R1: ELB1.2 -- CP1.1  red 1.25sq   // 操作回路へ
S1: ELB1.4 -- CP1.3
CP1.[2, 4] -- PSU1.[L, N]  black 1.25sq
PS1.PE -- PSU1.PE
PSU1.+V1 -- PL1.X1
PSU1.-V1 -- PL1.X2  0.75sq
`;
    expect(fixable(src)).toBeGreaterThan(0);
    const r = fixSource(src, options);
    expect(body(r.source)).toBe(`R1: ELB1.2 -- CP1.1  black 3.5sq   // 操作回路へ
S1: ELB1.4 -- CP1.3 3.5sq
CP1.[2, 4] -- PSU1.[L, N]  black 1.25sq
PS1.PE -- PSU1.PE green-yellow
PSU1.+V1 -- PL1.X1 blue
PSU1.-V1 -- PL1.X2  blue 0.75sq
`.replace('PL1.X2  blue 0.75sq', 'PL1.X2  0.75sq blue'));
    expect(fixable(r.source)).toBe(0);
    expect(r.skipped).toBe(0);
    expect(r.changes.map((c) => [c.line - 7, c.what.join('、')])).toEqual([
      [1, '色を black に、太さを 3.5sq に'],
      [2, '太さを 3.5sq に'],
      [4, '色を green-yellow に'],
      [5, '色を blue に'],
      [6, '色を blue に'],
    ]);
    // 直した行の文字を返す
    expect(r.changes[0].text).toBe('R1: ELB1.2 -- CP1.1  black 3.5sq   // 操作回路へ');
  });

  it('wire { } の中の文は、文の属性として足す（ブロックの既定より優先される）。同じブロックのほかの文は変えない', () => {
    const src = `${HEAD}wire KIV 1.25sq black {
  ELB1.[2, 4] -- CP1.[1, 3]
  CP1.[2, 4] -- PSU1.[L, N]
  PSU1.[+V1, -V1] -- PL1.[X1, X2]
}
PS1.PE -- PSU1.PE  green-yellow
`;
    const r = fixSource(src, options);
    expect(body(r.source)).toBe(`wire KIV 1.25sq black {
  ELB1.[2, 4] -- CP1.[1, 3] 3.5sq
  CP1.[2, 4] -- PSU1.[L, N]
  PSU1.[+V1, -V1] -- PL1.[X1, X2] blue
}
PS1.PE -- PSU1.PE  green-yellow
`);
    expect(fixable(r.source)).toBe(0);
  });

  it('color= size= の書き方は、値だけを置き換える。日本語の色名も置き換える', () => {
    const src = `${HEAD}ELB1.2 -- CP1.1  color=red size=1.25
ELB1.4 -- CP1.3  赤 3.5sq
PS1.PE -- PSU1.PE  黒
`;
    const r = fixSource(src, options);
    expect(body(r.source)).toBe(`ELB1.2 -- CP1.1  color=black size=3.5
ELB1.4 -- CP1.3  black 3.5sq
PS1.PE -- PSU1.PE  green-yellow
`);
  });

  it('1 つの文で引いた電線の一部だけ色が違うときは、色は直さずに数える（太さは太いほうに合わせる）', () => {
    // 渡り配線の 1 本目は主回路（黒）、2 本目は…という文は作りにくいので、並びで接地と直流を 1 文に書いた例
    const src = `${HEAD}ELB1.[2, 4] -- CP1.[1, 3]  black 3.5sq
CP1.[2, 4] -- PSU1.[L, N]  black 1.25sq
[PS1.PE, PSU1.+V1] -- [PSU1.PE, PL1.X1]  blue 0.75sq
PSU1.-V1 -- PL1.X2  blue 0.75sq
`;
    const before = fixable(src);
    expect(before).toBeGreaterThan(0);
    const r = fixSource(src, options);
    expect(r.skipped).toBeGreaterThan(0);
    // 色は変えない
    expect(r.source).toContain('[PS1.PE, PSU1.+V1] -- [PSU1.PE, PL1.X1]  blue');
  });

  it('直したソースをもう一度直しても変わらない。直すところのないソース・誤りのあるソースはそのまま', () => {
    const src = `${HEAD}ELB1.2 -- CP1.1\nELB1.4 -- CP1.3\nPSU1.+V1 -- PL1.X1 -- PL2.X1\n`;
    const once = fixSource(src, options);
    expect(once.changes.length).toBeGreaterThan(0);
    const twice = fixSource(once.source, options);
    expect(twice.source).toBe(once.source);
    expect(twice.changes).toEqual([]);
    const broken = `${HEAD}ELB1.2 -- CP9.1\n`;
    expect(fixSource(broken, options)).toEqual({ source: broken, changes: [], skipped: 0 });
  });

  it('examples の見本（わざと誤りを入れたものを除く）は、直すところがない', () => {
    const dir = resolve(import.meta.dirname, '../../examples');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.cnk') && !['errors.cnk', 'short-circuit.cnk'].includes(x))) {
      const src = readFileSync(resolve(dir, f), 'utf8');
      expect(fixSource(src, options).changes, f).toEqual([]);
    }
  });
});
