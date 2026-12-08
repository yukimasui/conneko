import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { sampleDiagram } from '../model/sample';
import type { Diagram } from '../model/diagram';
import { circuitTemplates } from '../templates';
import { checkDiagram } from './checkDiagram';
import { applyWirePatches, wirePatches } from './fixes';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const read = (source: string) => {
  const r = readSource(source, options);
  expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  return r;
};

/** 直し方の付いた指摘がなくなるまで直す（3 回まで）。残った「直せる指摘」を返す */
function fixAll(d: Diagram): { diagram: Diagram; left: string[]; rounds: number } {
  let diagram = d;
  for (let rounds = 0; rounds < 3; rounds++) {
    const patches = wirePatches(checkDiagram(diagram, getDeviceDefinition));
    if (!patches.size) return { diagram, left: [], rounds };
    diagram = applyWirePatches(diagram, patches);
  }
  return { diagram, left: checkDiagram(diagram, getDeviceDefinition).filter((i) => i.fix).map((i) => i.message), rounds: 3 };
}

describe('指摘に付いた直し方（電線の色・太さ）', () => {
  // 何も考えずに引いた電線（すべて黒の 1.25sq）
  const plain = `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=5)
PSU1 = generic.psu.dc24v
PL1 = generic.pilot-lamp.dc24v
wire KIV 1.25sq black {
  PS1.[R, S, T] -- ELB1.[1, 3, 5]
  ELB1.2 -- CP1.1
  ELB1.4 -- CP1.3
  CP1.2 -- PSU1.L
  CP1.4 -- PSU1.N
  PS1.PE -- PSU1.PE
  PSU1.+V1 -- PL1.X1
  PSU1.-V1 -- PL1.X2
}
`;

  it('色の指摘には直す色、太さの指摘には必要な太さが付く', () => {
    const { issues } = read(plain);
    const color = issues.filter((i) => i.rule === 'wire-color');
    expect(color.length).toBeGreaterThan(0);
    for (const i of color) expect(i.fix?.color).toBeTruthy();
    expect(color.map((i) => i.fix?.label)).toContain('緑/黄にする');
    const thin = issues.filter((i) => i.rule === 'wire-too-thin');
    expect(thin.length).toBeGreaterThan(0);
    for (const i of thin) expect(i.fix).toEqual({ label: '3.5sq にする', sizeSq: 3.5 });
  });

  it('直し方を当てると、接地は緑/黄、直流は青、主幹の二次側は太くなり、色と太さの指摘が消える', () => {
    const r = read(plain);
    const { diagram, left, rounds } = fixAll(r.diagram);
    expect(left).toEqual([]);
    expect(rounds).toBeLessThanOrEqual(2);
    const wire = (from: string, to: string) => diagram.wires.find((w) => `${w.from.device}.${w.from.terminal}` === from && `${w.to.device}.${w.to.terminal}` === to);
    expect(wire('PS1.PE', 'PSU1.PE')?.color).toBe('green-yellow');
    expect(wire('PSU1.+V1', 'PL1.X1')?.color).toBe('blue');
    expect(wire('ELB1.2', 'CP1.1')).toMatchObject({ color: 'black', sizeSq: 3.5 });
    // 主幹より上（電源側）は保護機器が分からないので、太さは変えない
    expect(wire('PS1.R', 'ELB1.1')).toMatchObject({ color: 'black', sizeSq: 1.25 });
    const rules = checkDiagram(diagram, getDeviceDefinition).map((i) => i.rule);
    expect(rules).not.toContain('wire-color');
    expect(rules).not.toContain('wire-too-thin');
  });

  it('電線を絞ると、その電線だけ直す', () => {
    const r = read(plain);
    const pe = r.diagram.wires.find((w) => w.from.terminal === 'PE')!;
    const patches = wirePatches(r.issues, new Set([pe.id]));
    expect([...patches.keys()]).toEqual([pe.id]);
    const d = applyWirePatches(r.diagram, patches);
    expect(d.wires.find((w) => w.id === pe.id)?.color).toBe('green-yellow');
    expect(d.wires.filter((w) => w.id !== pe.id)).toEqual(r.diagram.wires.filter((w) => w.id !== pe.id));
  });

  it('直し方のない指摘だけなら、図面はそのまま', () => {
    const r = read('PSU1 = generic.psu.dc24v\n');
    expect(applyWirePatches(r.diagram, wirePatches(r.issues))).toBe(r.diagram);
  });
});

describe('見本・回路テンプレートに直し方を当てても、直せる指摘が残らない', () => {
  it('見本の図面', () => {
    expect(fixAll(sampleDiagram).left).toEqual([]);
  });

  it('examples の見本', () => {
    const dir = resolve(import.meta.dirname, '../../examples');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.cnk') && x !== 'errors.cnk')) {
      const r = readSource(readFileSync(resolve(dir, f), 'utf8'), options);
      expect(fixAll(r.diagram).left, f).toEqual([]);
    }
  });

  it('回路テンプレート（そのままで、色・太さの直し方が出ない）', () => {
    for (const t of circuitTemplates) {
      const r = readSource(t.source, options);
      expect(r.issues.filter((i) => i.fix).map((i) => i.message), t.id).toEqual([]);
    }
  });
});
