import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { toDiagramFile, type Diagram, type DiagramWire } from '../model/diagram';
import { extractFragment, insertFragment } from '../model/fragment';
import { sampleDiagram } from '../model/sample';
import { fragmentSize, fragmentToText, pasteMessage, textToFragment, UNREADABLE_MESSAGE } from './clipboard';
import { deviceSize } from '../devices/types';

const lookup = getDeviceDefinition;

const wire = (id: string, from: string, to: string, extra: Partial<DiagramWire> = {}): DiagramWire => {
  const [fd, ft] = from.split('.');
  const [td, tt] = to.split('.');
  return { id, from: { device: fd, terminal: ft }, to: { device: td, terminal: tt }, color: 'blue', sizeSq: 0.75, wireType: 'KIV', ...extra };
};

const base = (): Diagram => ({
  devices: [
    { id: 'PSU1', type: 'generic.psu.dc24v', x: 100, y: 50, params: { outputCurrent: 5 }, note: '電源' },
    { id: 'PL1', type: 'generic.pilot-lamp.dc24v', x: 160, y: 300 },
  ],
  wires: [wire('W1', 'PSU1.+V1', 'PL1.X1', { wireNo: 'U1', color: 'red', sizeSq: 1.25 }), wire('W2', 'PSU1.-V1', 'PL1.X2', { wireNo: 'U2' })],
});

/** コピー → 文字 → 貼り付け（同じ図面へ） */
const roundTrip = (d: Diagram, ids: string[]) => {
  const text = fragmentToText(extractFragment(d, ids, lookup), lookup);
  const parsed = textToFragment(text, lookup, deviceDefinitions);
  if (!parsed.ok) throw new Error(parsed.message);
  return { text, parsed, result: insertFragment(d, parsed.fragment, { at: { x: 1000, y: 1000 }, lookup }) };
};

describe('クリップボードの文字と断片', () => {
  it('コピーした文字は配線言語で、機器の位置（at）を含む', () => {
    const text = fragmentToText(extractFragment(base(), ['PSU1', 'PL1'], lookup), lookup);
    expect(text).toContain('PSU1 = generic.psu.dc24v');
    expect(text).toContain('at 0,0');
    expect(text).toContain('at 60,250');
  });

  it('コピー → 文字 → 貼り付けで、機器・電線の属性・コメントが保たれ、機器名・線番はぶつからないよう付け替わる', () => {
    const { parsed, result } = roundTrip(base(), ['PSU1', 'PL1']);
    expect(parsed.ok && parsed.source).toBe('cnk');
    expect(result.added).toEqual(['PSU2', 'PL2']);
    const added = result.diagram.devices.filter((x) => result.added.includes(x.id));
    expect(added.find((x) => x.id === 'PSU2')).toMatchObject({ x: 1000, y: 1000, note: '電源', params: { outputCurrent: 5 } });
    expect(added.find((x) => x.id === 'PL2')).toMatchObject({ x: 1060, y: 1250 });
    const newWires = result.diagram.wires.slice(2);
    expect(newWires).toHaveLength(2);
    const red = newWires.find((w) => w.from.terminal === '+V1' || w.to.terminal === '+V1')!;
    expect(red).toMatchObject({ color: 'red', sizeSq: 1.25, wireType: 'KIV' });
    expect(new Set(newWires.map((w) => w.wireNo))).toEqual(new Set(['U3', 'U4']));
    expect(result.renumbered.size).toBe(2);
  });

  it('装着したユニットも一緒にコピーされ、貼り付け先でも装着したまま', () => {
    const plc = sampleDiagram.devices.find((x) => x.mount)!.mount!.device;
    const { result } = roundTrip(sampleDiagram, [plc]);
    const units = result.diagram.devices.filter((x) => result.added.includes(x.id) && x.mount);
    expect(units.length).toBeGreaterThan(0);
    for (const u of units) expect(result.added).toContain(u.mount!.device);
    // 元の PLC とは別の名前
    expect(result.added).not.toContain(plc);
  });

  it('図面 JSON も貼り付けられる（左上をそろえ、シートは外す）', () => {
    const d = { ...base(), sheets: [{ id: 'S1', name: 'a' }] };
    const parsed = textToFragment(JSON.stringify(toDiagramFile(d), null, 2), lookup, deviceDefinitions);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.source).toBe('json');
    expect(parsed.fragment.devices.map((x) => [x.id, x.x, x.y, x.sheet])).toEqual([
      ['PSU1', 0, 0, undefined],
      ['PL1', 60, 250, undefined],
    ]);
    expect(parsed.fragment.wires).toHaveLength(2);
  });

  it('図面として読めない文字・誤りのある配線言語・機器のない文字は読めない', () => {
    for (const t of ['', 'こんにちは', 'K1 = no.such.device', '{"a": 1}', 'title "x"']) {
      const r = textToFragment(t, lookup, deviceDefinitions);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toBe(UNREADABLE_MESSAGE);
    }
  });

  it('手で書いた配線言語（位置なし）も貼り付けられる', () => {
    const r = textToFragment('PL1 = generic.pilot-lamp.dc24v\nPL2 = generic.pilot-lamp.dc24v\nPL1.X2 -- PL2.X2', lookup, deviceDefinitions);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.fragment.devices.map((x) => x.id)).toEqual(['PL1', 'PL2']);
    expect(r.fragment.wires).toHaveLength(1);
  });

  it('断片の大きさと、知らせの文', () => {
    const f = extractFragment(base(), ['PSU1', 'PL1'], lookup);
    const size = fragmentSize(f, (type, params) => deviceSize(lookup(type)!, params));
    expect(size.width).toBeGreaterThan(60);
    expect(size.height).toBeGreaterThan(250);
    const msg = pasteMessage('貼り付けました', { added: ['PSU2', 'PL1'], renamed: new Map([['PSU1', 'PSU2'], ['PL1', 'PL1']]), renumbered: new Map([['U1', 'U3']]) }, 2);
    expect(msg).toBe('機器 2 台・電線 2 本を貼り付けました（機器名を付け替え: PSU1→PSU2。線番を付け替え: U1→U3）');
  });
});
