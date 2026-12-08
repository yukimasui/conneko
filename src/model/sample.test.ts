import { describe, expect, it } from 'vitest';
import { checkDiagram } from '../check/checkDiagram';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { printDiagram } from '../lang/print';
import { buildSchematic } from '../schematic/layout';
import { sampleDiagram } from './sample';

describe('サンプル図面', () => {
  it('同じ 2 つの端子を結ぶ電線が重なっていない（配線言語に書き出して読み直しても本数が変わらない）', () => {
    const pairs = sampleDiagram.wires.map((w) => [`${w.from.device}.${w.from.terminal}`, `${w.to.device}.${w.to.terminal}`].sort().join(' -- '));
    expect(pairs.filter((p, i) => pairs.indexOf(p) !== i)).toEqual([]);
    const r = readSource(printDiagram(sampleDiagram, { lookup: getDeviceDefinition }), { lookup: getDeviceDefinition, defs: deviceDefinitions });
    expect(r.diagram.wires).toHaveLength(sampleDiagram.wires.length);
  });

  it('意図的に未配線にしたファン（FAN1）以外に指摘がない', () => {
    const issues = checkDiagram(sampleDiagram, getDeviceDefinition);
    const others = issues.filter((i) => !i.devices.includes('FAN1'));
    expect(others.map((i) => `${i.rule}: ${i.message}`)).toEqual([]);
    expect(issues.length).toBeGreaterThan(0);
  });

  it('展開図の見本の配置は、すべて実在する要素を指す', () => {
    const b = buildSchematic(sampleDiagram, getDeviceDefinition);
    const items = sampleDiagram.schematic!.sheets.flatMap((s) => s.items.map((i) => i.element));
    expect(items.filter((id) => !b.byId.get(id)?.placed)).toEqual([]);
    expect(b.doc.sheets.map((s) => s.inserts.length)).toEqual(sampleDiagram.schematic!.sheets.map((s) => s.items.length));
  });
});
