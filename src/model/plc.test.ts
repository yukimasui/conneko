import { describe, expect, it } from 'vitest';
import { checkDiagram } from '../check/checkDiagram';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import type { Diagram } from './diagram';
import { ioSystem } from './io';
import { addUnit, attachBase, currentSlots, fitBase, freeUnits, mountUnit, moveUnit, needsBase, renumberIoNames, unmountUnit } from './plc';
import { mountedPositions } from './bus';
import { sampleDiagram } from './sample';

const lookup = getDeviceDefinition;
const linkNames = (d: Diagram) => d.devices.filter((x) => x.type === 'generic.link').map((x) => String(x.params?.name)).sort();
const address = (d: Diagram, unit: string) => ioSystem(d, 'PLC1', lookup)!.units.find((u) => u.device.id === unit)!.points[0].address;

describe('PLC エディタの操作', () => {
  it('ユニットの順番を入れ替えると番号が変わり、線番とリンク名も新しい番号に付け替わる', () => {
    const before = sampleDiagram;
    expect(address(before, 'IN1')).toBe('R000');
    expect(address(before, 'OUT1')).toBe('R200');
    const moved = moveUnit(before, 'PLC1', 'OUT1', 1, lookup);
    expect([...currentSlots(moved, 'PLC1')]).toEqual([
      [1, 'OUT1'],
      [2, 'IN1'],
    ]);
    expect(address(moved, 'OUT1')).toBe('R000');
    expect(address(moved, 'IN1')).toBe('R200');
    const out = renumberIoNames(before, moved, 'PLC1', lookup);
    // 入力（R000〜R005）と出力（R200〜R204）が入れ替わっても、名前がぶつからずに付け替わる（リンクは 2 つのシートに 1 つずつ）
    const twice = (names: string[]) => names.flatMap((x) => [x, x]);
    expect(linkNames(out).filter((n) => /^R\d{3}$/.test(n)).sort()).toEqual(twice(['R000', 'R001', 'R002', 'R003', 'R004', 'R200', 'R201', 'R202', 'R203', 'R204', 'R205']));
    const sensorWire = out.wires.find((w) => w.to.device === 'PH1' && w.to.terminal === 'BK') ?? out.wires.find((w) => w.from.device === 'PH1' && w.from.terminal === 'BK');
    expect(sensorWire?.wireNo).toBe('R200');
    expect(checkDiagram(out, lookup).filter((i) => !i.devices.includes('FAN1'))).toEqual([]);
  });

  it('ユニットの追加・取り外し・図面の未装着ユニットの装着', () => {
    const def = deviceDefinitions.find((x) => x.type === 'keyence.kv-c32xc.input')!;
    let d = addUnit(sampleDiagram, 'PLC1', def, lookup);
    const added = d.devices.at(-1)!;
    expect(added.mount).toEqual({ device: 'PLC1', slot: 3 });
    d = unmountUnit(d, 'IN1', lookup);
    expect([...currentSlots(d, 'PLC1')]).toEqual([
      [1, 'OUT1'],
      [2, added.id],
    ]);
    expect(freeUnits(d, 'PLC1', lookup).map((x) => x.id)).toEqual(['IN1']);
    d = mountUnit(d, 'PLC1', 'IN1', lookup);
    expect(d.devices.find((x) => x.id === 'IN1')!.mount).toEqual({ device: 'PLC1', slot: 3 });
  });

  it('スロットの位置が決まったベースユニットでは、空きを残して動かし、ほかのユニットと入れ替える', () => {
    const d: Diagram = {
      devices: [
        { id: 'BASE', type: 'mitsubishi.r35b', x: 0, y: 0 },
        { id: 'PW', type: 'mitsubishi.r61p', x: 0, y: 0, mount: { device: 'BASE', slot: 1 } },
        { id: 'CPU', type: 'mitsubishi.r04cpu', x: 0, y: 0, mount: { device: 'BASE', slot: 2 } },
        { id: 'X1', type: 'mitsubishi.rx40c7', x: 0, y: 0, mount: { device: 'BASE', slot: 3 } },
        { id: 'Y1', type: 'mitsubishi.ry10r2', x: 0, y: 0, mount: { device: 'BASE', slot: 5 } },
      ],
      wires: [],
    };
    const moved = moveUnit(d, 'BASE', 'X1', 6, lookup);
    expect([...currentSlots(moved, 'BASE')].sort((a, b) => a[0] - b[0])).toEqual([
      [1, 'PW'],
      [2, 'CPU'],
      [5, 'Y1'],
      [6, 'X1'],
    ]);
    const swapped = moveUnit(d, 'BASE', 'X1', 5, lookup);
    expect(swapped.devices.find((x) => x.id === 'Y1')!.mount!.slot).toBe(3);
    // 新しい入出力ユニットは、電源・CPU 専用の位置を避けて最初の空きへ
    const added = addUnit(d, 'BASE', deviceDefinitions.find((x) => x.type === 'mitsubishi.rx40c7')!, lookup);
    expect(added.devices.at(-1)!.mount!.slot).toBe(4);
  });
});

describe('ベースユニットの自動付加と大きさの調整（三菱 iQ-R）', () => {
  const io = (id: string, slot: number) => ({ id, type: 'mitsubishi.rx40c7', x: 0, y: 0, mount: { device: 'BASE1', slot } });

  it('単独の CPU にはベースユニットが要り、付けると CPU スロットに装着して電源ユニットも付ける', () => {
    const d: Diagram = { devices: [{ id: 'CPU1', type: 'mitsubishi.r04cpu', x: 500, y: 300 }], wires: [] };
    expect(needsBase(d, 'CPU1', lookup, deviceDefinitions)).toBe(true);
    const r = attachBase(d, 'CPU1', lookup, deviceDefinitions);
    expect(r.baseId).toBe('BASE1');
    const base = r.diagram.devices.find((x) => x.id === 'BASE1')!;
    expect(base.type).toBe('mitsubishi.r35b');
    expect(r.diagram.devices.find((x) => x.id === 'CPU1')?.mount).toEqual({ device: 'BASE1', slot: 2 });
    const ps = r.diagram.devices.find((x) => x.mount?.slot === 1);
    expect(ps?.type).toBe('mitsubishi.r61p');
    // CPU が今の位置のまま見えるように、ベースユニットを左に置く
    expect(mountedPositions(r.diagram.devices, lookup).get('CPU1')).toEqual({ x: 500, y: 300 });
    expect(needsBase(r.diagram, 'CPU1', lookup, deviceDefinitions)).toBe(false);
  });

  it('装着したユニットに合わせて、ベースユニットを大きく・小さく替える', () => {
    const base = (n: number): Diagram => ({
      devices: [{ id: 'BASE1', type: 'mitsubishi.r35b', x: 0, y: 0 }, ...Array.from({ length: n }, (_, i) => io(`X${i + 1}`, i + 3))],
      wires: [],
    });
    expect(fitBase(base(5), 'BASE1', lookup, deviceDefinitions).model).toBeUndefined();
    expect(fitBase(base(6), 'BASE1', lookup, deviceDefinitions).model).toBe('R38B');
    expect(fitBase(base(9), 'BASE1', lookup, deviceDefinitions).model).toBe('R312B');
    const big: Diagram = { ...base(2), devices: base(2).devices.map((x) => (x.id === 'BASE1' ? { ...x, type: 'mitsubishi.r312b' } : x)) };
    expect(fitBase(big, 'BASE1', lookup, deviceDefinitions).model).toBe('R35B');
  });

  it('スロット数のないベースに替えられない CPU（KEYENCE・FX5）にはベースを付けない', () => {
    const d: Diagram = { devices: [{ id: 'PLC1', type: 'keyence.kv-8000.cpu', x: 0, y: 0 }, { id: 'PLC2', type: 'mitsubishi.fx5u-32mt-es', x: 0, y: 0 }], wires: [] };
    expect(needsBase(d, 'PLC1', lookup, deviceDefinitions)).toBe(false);
    expect(needsBase(d, 'PLC2', lookup, deviceDefinitions)).toBe(false);
  });
});
