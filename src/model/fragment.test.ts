import { describe, expect, it } from 'vitest';
import { getDeviceDefinition } from '../devices/registry';
import { checkDiagram } from '../check/checkDiagram';
import { parseDiagram, toDiagramFile, type Diagram, type DiagramWire } from './diagram';
import { extractFragment, insertFragment } from './fragment';
import { sampleDiagram } from './sample';

const lookup = getDeviceDefinition;

const wire = (id: string, from: string, to: string, wireNo?: string): DiagramWire => {
  const [fd, ft] = from.split('.');
  const [td, tt] = to.split('.');
  return { id, from: { device: fd, terminal: ft }, to: { device: td, terminal: tt }, color: 'blue', sizeSq: 0.75, wireType: 'KIV', ...(wireNo ? { wireNo } : {}) };
};

/** 電源 → 表示灯、電源の +V2 はリンク P24 へ */
const base = (): Diagram => ({
  devices: [
    { id: 'PSU1', type: 'generic.psu.dc24v', x: 100, y: 50, params: { outputCurrent: 5 }, note: '電源', comments: { '+V1': 'メモ' } },
    { id: 'PL1', type: 'generic.pilot-lamp.dc24v', x: 160, y: 300 },
    { id: 'LK1', type: 'generic.link', x: 400, y: 50, params: { name: 'P24', side: 'auto' } },
  ],
  wires: [wire('W1', 'PSU1.+V1', 'PL1.X1', 'U1'), wire('W2', 'PSU1.-V1', 'PL1.X2', 'U2'), wire('W3', 'PSU1.+V2', 'LK1.T', 'P24')],
});

describe('図面の断片', () => {
  it('機器と電線を取り出し、つないだリンクも一緒に取り出す。位置は左上が (0,0)、sheet は外す', () => {
    const d = { ...base(), sheets: [{ id: 'S1', name: 'a' }] };
    d.devices[0].sheet = 'S1';
    const before = JSON.stringify(d);
    const f = extractFragment(d, ['PSU1', 'PL1'], lookup);
    expect(f.devices.map((x) => x.id)).toEqual(['PSU1', 'PL1', 'LK1']);
    expect(f.wires.map((w) => w.id)).toEqual(['W1', 'W2', 'W3']);
    expect(f.devices[0]).toMatchObject({ x: 0, y: 0, note: '電源', comments: { '+V1': 'メモ' } });
    expect(f.devices.some((x) => x.sheet)).toBe(false);
    expect(f.devices[1]).toMatchObject({ x: 60, y: 250 });
    expect(JSON.stringify(d)).toBe(before);
  });

  it('同じ図面へ複製すると、機器名・線番がぶつからず、リンクの名前は同じまま', () => {
    const d = base();
    const before = JSON.stringify(d);
    const f = extractFragment(d, ['PSU1', 'PL1'], lookup);
    const r = insertFragment(d, f, { at: { x: 500, y: 0 }, lookup });
    expect(r.added).toEqual(['PSU2', 'PL2', 'LK2']);
    expect(Object.fromEntries(r.renamed)).toEqual({ PSU1: 'PSU2', PL1: 'PL2', LK1: 'LK2' });
    const ids = r.diagram.devices.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(r.diagram.devices.find((x) => x.id === 'LK2')!.params!.name).toBe('P24');
    expect(r.diagram.devices.find((x) => x.id === 'PSU2')).toMatchObject({ x: 500, y: 0, note: '電源' });
    const wires = r.diagram.wires.slice(3);
    expect(wires.map((w) => w.id)).toEqual(['W4', 'W5', 'W6']);
    expect(wires[0].from).toEqual({ device: 'PSU2', terminal: '+V1' });
    // 線番は U1・U2 が断片の中でも使われているので、空いている番号まで増える。リンクの線番は変えない
    expect(wires.map((w) => w.wireNo)).toEqual(['U3', 'U4', 'P24']);
    expect(Object.fromEntries(r.renumbered)).toEqual({ U1: 'U3', U2: 'U4' });
    const nos = r.diagram.wires.map((w) => w.wireNo);
    expect(nos.filter((n) => n === 'U1')).toHaveLength(1);
    // 元は変えない
    expect(JSON.stringify(d)).toBe(before);
    expect(JSON.stringify(f)).toBe(JSON.stringify(extractFragment(d, ['PSU1', 'PL1'], lookup)));
  });

  it('数字で終わらない線番は末尾に 2, 3, … を足す', () => {
    const d: Diagram = { devices: base().devices.slice(0, 2), wires: [wire('W1', 'PSU1.+V1', 'PL1.X1', 'R'), wire('W2', 'PSU1.-V1', 'PL1.X2', 'R2')] };
    const r = insertFragment(d, extractFragment(d, ['PSU1', 'PL1'], lookup), { at: { x: 0, y: 400 }, lookup });
    expect(r.diagram.wires.slice(2).map((w) => w.wireNo)).toEqual(['R3', 'R4']);
  });

  it('2 回続けて入れても壊れず、JSON に往復できる', () => {
    const d = base();
    const f = extractFragment(d, ['PSU1', 'PL1'], lookup);
    const r1 = insertFragment(d, f, { at: { x: 500, y: 0 }, lookup });
    const r2 = insertFragment(r1.diagram, f, { at: { x: 1000, y: 0 }, lookup });
    expect(r2.added).toEqual(['PSU3', 'PL3', 'LK3']);
    const ids = r2.diagram.wires.map((w) => w.id);
    expect(new Set(ids).size).toBe(9);
    const nos = r2.diagram.wires.filter((w) => w.wireNo !== 'P24').map((w) => w.wireNo);
    expect(new Set(nos).size).toBe(nos.length);
    const back = parseDiagram(JSON.stringify(toDiagramFile(r2.diagram)));
    expect(back.devices).toHaveLength(9);
    expect(back.wires).toHaveLength(9);
    expect(back.wires.map((w) => [w.id, w.from, w.to, w.wireNo])).toEqual(r2.diagram.wires.map((w) => [w.id, w.from, w.to, w.wireNo]));
  });

  it('シートを指定して置く。図面にないシートなら最初のシート', () => {
    const d: Diagram = { ...base(), sheets: [{ id: 'S1', name: 'a' }, { id: 'S2', name: 'b' }] };
    const f = extractFragment(d, ['PSU1'], lookup);
    expect(insertFragment(d, f, { at: { x: 0, y: 0 }, sheet: 'S2', lookup }).diagram.devices.at(-1)!.sheet).toBe('S2');
    expect(insertFragment(d, f, { at: { x: 0, y: 0 }, sheet: 'S9', lookup }).diagram.devices.at(-1)!.sheet).toBe('S1');
  });

  describe('装着したユニット', () => {
    const plc = (): Diagram => ({
      devices: [
        { id: 'PLC1', type: 'keyence.kv-8000.cpu', x: 200, y: 100 },
        { id: 'IN1', type: 'keyence.kv-c32xc.input', x: 0, y: 0, mount: { device: 'PLC1', slot: 1 }, comments: { 'CN1#1': 'PH1' } },
        { id: 'OUT1', type: 'keyence.kv-c32tc.output', x: 0, y: 0, mount: { device: 'PLC1', slot: 2 } },
      ],
      wires: [],
    });

    it('親を選ぶと装着したユニットも一緒に取り出し、入れたあとも装着が保たれる', () => {
      const d = plc();
      const f = extractFragment(d, ['PLC1'], lookup);
      expect(f.devices.map((x) => x.id)).toEqual(['PLC1', 'IN1', 'OUT1']);
      expect(f.devices[1].mount).toEqual({ device: 'PLC1', slot: 1 });
      const r = insertFragment(d, f, { at: { x: 0, y: 500 }, lookup });
      const parent = r.renamed.get('PLC1')!;
      expect(parent).not.toBe('PLC1');
      const units = r.diagram.devices.filter((x) => x.mount?.device === parent);
      expect(units.map((x) => x.mount!.slot)).toEqual([1, 2]);
      expect(r.diagram.devices.find((x) => x.mount?.device === 'PLC1')).toBeTruthy();
      expect(units[0].comments).toEqual({ 'CN1#1': 'PH1' });
    });

    it('ユニットだけを選ぶと、mount を外して単独の機器にする', () => {
      const f = extractFragment(plc(), ['IN1'], lookup);
      expect(f.devices).toHaveLength(1);
      expect(f.devices[0].mount).toBeUndefined();
      expect(f.devices[0]).toMatchObject({ x: 0, y: 0 });
    });
  });

  it('サンプル図面の主回路を取り出して入れ直しても、配線チェックのエラーが増えない', () => {
    const errors = (d: Diagram) => checkDiagram(d, lookup).filter((i) => i.severity === 'error').length;
    const before = errors(sampleDiagram);
    const f = extractFragment(sampleDiagram, ['PS1', 'ELB1', 'MC1', 'THR1', 'M1'], lookup);
    const r = insertFragment(sampleDiagram, f, { at: { x: 1500, y: 0 }, sheet: 'S1', lookup });
    expect(r.diagram.devices.length).toBeGreaterThan(sampleDiagram.devices.length);
    expect(errors(r.diagram)).toBeLessThanOrEqual(before);
    expect(checkDiagram(r.diagram, lookup).filter((i) => i.rule === 'wire-no-duplicate')).toEqual(checkDiagram(sampleDiagram, lookup).filter((i) => i.rule === 'wire-no-duplicate'));
    const back = parseDiagram(JSON.stringify(toDiagramFile(r.diagram)));
    expect(back.devices).toHaveLength(r.diagram.devices.length);
  });
});
