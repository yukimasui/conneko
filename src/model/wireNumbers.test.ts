import { describe, expect, it } from 'vitest';
import { getDeviceDefinition } from '../devices/registry';
import { checkDiagram } from '../check/checkDiagram';
import type { Diagram, DiagramDevice, DiagramWire } from './diagram';
import { sampleDiagram } from './sample';
import { numberWires } from './wireNumbers';

const lookup = getDeviceDefinition;

const wire = (id: string, from: string, to: string, wireNo?: string): DiagramWire => {
  const [fd, ft] = from.split('.');
  const [td, tt] = to.split('.');
  return { id, from: { device: fd, terminal: ft }, to: { device: td, terminal: tt }, color: 'black', sizeSq: 2, wireType: 'KIV', ...(wireNo ? { wireNo } : {}) };
};
const dev = (id: string, type: string, x = 0, y = 0, extra: Partial<DiagramDevice> = {}): DiagramDevice => ({ id, type, x, y, ...extra });
const noOf = (d: Diagram, id: string) => d.wires.find((w) => w.id === id)!.wireNo;

describe('線番の自動付け', () => {
  const psu = () => dev('PSU1', 'generic.psu.dc24v', 0, 0);

  it('同じ端子につないだ電線に、ある線番を写す', () => {
    const d: Diagram = {
      devices: [psu(), dev('PL1', 'generic.pilot-lamp.dc24v', 0, 200), dev('PL2', 'generic.pilot-lamp.dc24v', 200, 200)],
      wires: [wire('W1', 'PSU1.+V1', 'PL1.X1', 'P24'), wire('W2', 'PSU1.+V1', 'PL2.X1'), wire('W3', 'PL1.X1', 'PL2.X2')],
    };
    const r = numberWires(d, lookup);
    expect(noOf(r.diagram, 'W2')).toBe('P24');
    expect(noOf(r.diagram, 'W3')).toBe('P24');
    expect(r.propagated).toBe(2);
    expect(r.assigned).toBe(0);
    expect(d.wires[1].wireNo).toBeUndefined();
  });

  it('線番のない線に、図面で使っていない最小の番号を付ける（prefix つき・位置の順）', () => {
    const d: Diagram = {
      devices: [psu(), dev('PL1', 'generic.pilot-lamp.dc24v', 0, 400), dev('PL2', 'generic.pilot-lamp.dc24v', 300, 200)],
      wires: [wire('W1', 'PSU1.+V1', 'PL1.X1'), wire('W2', 'PSU1.-V1', 'PL2.X2', '1'), wire('W3', 'PSU1.+V2', 'PL2.X1')],
    };
    const r = numberWires(d, lookup);
    // 上の機器から先に番号を振る。1 は使用中
    expect(noOf(r.diagram, 'W1')).toBe('2');
    expect(noOf(r.diagram, 'W3')).toBe('3');
    expect(r.assigned).toBe(2);
    const p = numberWires(d, lookup, { prefix: 'N' });
    expect(noOf(p.diagram, 'W1')).toBe('N1');
    expect(noOf(p.diagram, 'W3')).toBe('N2');
    const off = numberWires(d, lookup, { assignNew: false });
    expect(off.diagram).toBe(d);
    expect(off.assigned).toBe(0);
  });

  it('同じ線に違う線番があれば手を付けない', () => {
    const d: Diagram = {
      devices: [psu(), dev('PL1', 'generic.pilot-lamp.dc24v', 0, 200), dev('PL2', 'generic.pilot-lamp.dc24v', 200, 200)],
      wires: [wire('W1', 'PSU1.+V1', 'PL1.X1', 'A'), wire('W2', 'PSU1.+V1', 'PL2.X1', 'B'), wire('W3', 'PL1.X1', 'PL2.X2')],
    };
    const r = numberWires(d, lookup);
    expect(r.diagram).toBe(d);
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0].wires.sort()).toEqual(['W1', 'W2', 'W3']);
    expect(r.conflicts[0].numbers.sort()).toEqual(['A', 'B']);
  });

  it('リンクの名前を線番にし、同じ名前のリンクでつながる電線に写す', () => {
    const d: Diagram = {
      devices: [psu(), dev('LK1', 'generic.link', 0, 200, { params: { name: 'P24' } }), dev('LK2', 'generic.link', 300, 0, { params: { name: 'P24' } }), dev('PL1', 'generic.pilot-lamp.dc24v', 300, 200)],
      wires: [wire('W1', 'PSU1.+V1', 'LK1.T'), wire('W2', 'LK2.T', 'PL1.X1')],
    };
    const r = numberWires(d, lookup);
    expect(noOf(r.diagram, 'W1')).toBe('P24');
    expect(noOf(r.diagram, 'W2')).toBe('P24');
    expect(r.assigned).toBe(2);
  });

  it('端子台の中を通っても同じ線、ブレーカーを通ると別の線', () => {
    const d: Diagram = {
      devices: [psu(), dev('TB1', 'generic.terminal-block.6p', 0, 200), dev('PL1', 'generic.pilot-lamp.dc24v', 0, 400), dev('ELB1', 'mitsubishi.nv32-sv.3p', 300, 0), dev('PS1', 'generic.power-source.3p200v', 300, -200)],
      wires: [wire('W1', 'PSU1.+V1', 'TB1.1a', 'P24'), wire('W2', 'TB1.1b', 'PL1.X1'), wire('W3', 'PS1.R', 'ELB1.1', 'R'), wire('W4', 'ELB1.2', 'PL1.X2')],
    };
    const r = numberWires(d, lookup);
    expect(noOf(r.diagram, 'W2')).toBe('P24');
    expect(noOf(r.diagram, 'W4')).toBeDefined();
    expect(noOf(r.diagram, 'W4')).not.toBe('R');
    expect(r.conflicts).toEqual([]);
  });

  it('PLC の入出力点 1 つだけにつながる線は、その入出力番号を線番にする（変換端子台を通る）', () => {
    const d: Diagram = {
      devices: [
        dev('PLC1', 'keyence.kv-8000.cpu', 0, 0),
        dev('IN1', 'keyence.kv-c32xc.input', 0, 0, { mount: { device: 'PLC1', slot: 1 } }),
        dev('TB1', 'generic.mil-terminal-block.34p', 0, 400),
        dev('PH1', 'keyence.pz-g41', 0, 700),
      ],
      wires: [{ ...wire('C1', 'IN1.CN1', 'TB1.CN'), wireType: 'CABLE' }, wire('W1', 'TB1.1', 'PH1.BK')],
    };
    const r = numberWires(d, lookup);
    expect(noOf(r.diagram, 'W1')).toBe('R000');
    expect(noOf(r.diagram, 'C1')).toBeUndefined();
  });

  it('ケーブルとチューブには付けない', () => {
    const d: Diagram = {
      devices: [dev('A', 'generic.air-source'), dev('B', 'smc.aw', 0, 200)],
      wires: [{ id: 'T1', from: { device: 'A', terminal: 'OUT' }, to: { device: 'B', terminal: 'IN' }, color: 'blue', sizeSq: 0, wireType: 'TU', tubeOD: 8 }],
    };
    expect(numberWires(d, lookup).diagram).toBe(d);
  });

  it('2 回かけても変わらない', () => {
    const d: Diagram = {
      devices: [psu(), dev('PL1', 'generic.pilot-lamp.dc24v', 0, 200)],
      wires: [wire('W1', 'PSU1.+V1', 'PL1.X1'), wire('W2', 'PSU1.-V1', 'PL1.X2')],
    };
    const once = numberWires(d, lookup);
    const twice = numberWires(once.diagram, lookup);
    expect(twice.diagram).toBe(once.diagram);
    expect(twice.assigned + twice.propagated).toBe(0);
  });

  describe('サンプル図面', () => {
    const stripped: Diagram = { ...sampleDiagram, wires: sampleDiagram.wires.map(({ wireNo: _n, ...w }) => w as DiagramWire) };
    const rules = (d: Diagram) => checkDiagram(d, lookup).filter((i) => i.rule === 'wire-no-duplicate');

    it('すでに全部付いていれば変えない。指摘も増えない', () => {
      const r = numberWires(sampleDiagram, lookup);
      expect(r.conflicts).toEqual([]);
      expect(r.diagram.wires.every((w) => w.wireNo || w.wireType === 'TU')).toBe(true);
      expect(rules(r.diagram).length).toBeLessThanOrEqual(rules(sampleDiagram).length);
    });

    it('線番を消してからかけると、入出力番号とリンク名が付き、重複の指摘が出ない', () => {
      const r = numberWires(stripped, lookup);
      const at = (dev: string, terminal: string) => r.diagram.wires.find((w) => [w.from, w.to].some((x) => x.device === dev && x.terminal === terminal));
      // シートをまたぐ電線はリンクで分かれている。リンクの名前（入出力番号）が両側の電線の線番になる
      expect(at('TB3', '1')?.wireNo).toBe('R000');
      expect(at('PH1', 'BK')?.wireNo).toBe('R000');
      expect(at('TB4', '1')?.wireNo).toBe('R200');
      expect(r.assigned).toBeGreaterThan(0);
      expect(rules(r.diagram)).toEqual([]);
      const again = numberWires(r.diagram, lookup);
      expect(again.diagram).toBe(r.diagram);
      const nos = r.diagram.wires.filter((w) => w.wireType === 'KIV').map((w) => w.wireNo);
      expect(nos.every(Boolean)).toBe(true);
    });
  });
});
