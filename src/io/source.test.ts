import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { formatDiagnostic } from '../lang/check';
import { printDiagram } from '../lang/print';
import { CABLE_WIRE_TYPE, toDiagramFile } from '../model/diagram';
import { sampleDiagram } from '../model/sample';
import { detectFormat, readSource, stripFence } from './source';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
/** コードと文言（「N 行目」の行番号は表記で違うので伏せる） */
const said = (text: string) =>
  readSource(text, options)
    .diagnostics.map((d) => `${d.severity} ${d.code} ${d.message.replace(/\d+ 行目/g, 'N 行目')}`)
    .sort();
const json = (o: unknown) => JSON.stringify(o, null, 2);

describe('表記の見分け', () => {
  it('先頭が { か ```json なら JSON、ほかは配線言語', () => {
    expect(detectFormat('  {"devices": []}')).toBe('json');
    expect(detectFormat('```json\n{"devices": []}\n```')).toBe('json');
    expect(detectFormat('```\n{"devices": []}\n```')).toBe('json');
    expect(detectFormat('```cnk\nPS1 = generic.power-source.3p200v\n```')).toBe('cnk');
    expect(detectFormat('PS1 = generic.power-source.3p200v')).toBe('cnk');
  });

  it('コードブロックの印は空行にする（行番号は変わらない）', () => {
    expect(stripFence('```cnk\nA = b\n```\n')).toBe('\nA = b\n\n');
    const r = readSource('```cnk\nPS1 = generic.power-source.3p200\n```', options);
    expect(r.format).toBe('cnk');
    expect(r.diagnostics[0]).toMatchObject({ code: 'unknown-device', span: { start: { line: 2 } } });
  });
});

describe('同じ誤りには、どちらの表記でも同じコード・同じ文言', () => {
  const cnk = `
PS1  = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=25, foo=1)
MC1  = mitsubishi.s-t10.ac200
M1   = generic.motor.3p
PLC1 = keyence.kv-8000.cpu {
  IN1  = keyence.kv-c32xc.input
  OUT1 = keyence.kv-c32tc.output
}
TB1  = generic.mil-terminal-block.34p
PH1  = keyence.pz-g41
tubeRoll 50
operation "搬送" 10s off M9
R: PS1.R -- ELB1.1  KIV 3.5sq
R: PS1.R -- ELB1.1  KIV 3.5sq
ELB2.2 -- M1.U
ELB1.2 -- M1.X
PH1.BK -- IN1.CN1#1
PH1.BU -- IN1.R000
ELB1.4 -- ELB1.4
ELB1.6 -- M1.W  KIV 4.5sq
OUT1.CN1 -- TB1.CN  cable=foo
`;
  const data = {
    format: 'conneko-diagram',
    version: 1,
    settings: { tubeRoll: 50, operation: [{ name: '搬送', seconds: 10, off: ['M9'] }] },
    devices: [
      { id: 'PS1', type: 'generic.power-source.3p200v' },
      { id: 'ELB1', type: 'mitsubishi.nv32-sv.3p', params: { ratedCurrent: 25, foo: 1 } },
      { id: 'MC1', type: 'mitsubishi.s-t10.ac200' },
      { id: 'M1', type: 'generic.motor.3p' },
      { id: 'PLC1', type: 'keyence.kv-8000.cpu' },
      { id: 'IN1', type: 'keyence.kv-c32xc.input', mount: { device: 'PLC1', slot: 1 } },
      { id: 'OUT1', type: 'keyence.kv-c32tc.output', mount: { device: 'PLC1', slot: 2 } },
      { id: 'TB1', type: 'generic.mil-terminal-block.34p' },
      { id: 'PH1', type: 'keyence.pz-g41' },
    ],
    wires: [
      { from: 'PS1.R', to: 'ELB1.1', wireNo: 'R', wireType: 'KIV', sizeSq: 3.5 },
      { from: 'PS1.R', to: 'ELB1.1', wireNo: 'R', wireType: 'KIV', sizeSq: 3.5 },
      { from: 'ELB2.2', to: 'M1.U' },
      { from: 'ELB1.2', to: 'M1.X' },
      { from: 'PH1.BK', to: 'IN1.CN1#1' },
      { from: 'PH1.BU', to: 'IN1.R000' },
      { from: 'ELB1.4', to: 'ELB1.4' },
      { from: 'ELB1.6', to: 'M1.W', wireType: 'KIV', sizeSq: 4.5 },
      { from: { device: 'OUT1', terminal: 'CN1' }, to: { device: 'TB1', terminal: 'CN' }, cable: 'foo' },
    ],
  };

  it('配線言語と図面 JSON で、指摘のコード・文言がそろう', () => {
    const a = said(cnk);
    const b = said(json(data));
    expect(a).toEqual(b);
    expect(new Set(a.map((x) => x.split(' ')[1]))).toEqual(
      new Set(['invalid-param', 'unknown-param', 'unknown-device', 'invalid-setting', 'duplicate-wire', 'unknown-terminal', 'pin-wire', 'self-wire', 'wire-size', 'unknown-cable']),
    );
  });

  it('JSON の指摘は、場所（wires[3].to など）と行を示す', () => {
    const text = json(data);
    const r = readSource(text, options);
    expect(r.ok).toBe(false);
    expect(r.checked).toBe(false);
    const d = r.diagnostics.find((x) => x.code === 'unknown-terminal')!;
    expect(d.path).toBe('wires[3].to');
    const line = text.split('\n')[d.span!.start.line - 1];
    expect(line).toContain('"M1.X"');
    expect(formatDiagnostic(d, text, 'a.json')).toContain('= 場所: wires[3].to');
    expect(r.diagnostics.find((x) => x.code === 'invalid-param')?.path).toBe('devices[1].params.ratedCurrent');
  });
});

describe('図面 JSON の読み込み', () => {
  it('知らないキーは、近いキーを添えて警告する', () => {
    const text = json({ devices: [{ id: 'PS1', type: 'generic.power-source.3p200v', prams: {} }], wires: [], setings: {} });
    const r = readSource(text, options);
    const keys = r.diagnostics.filter((d) => d.code === 'unknown-key');
    expect(keys).toHaveLength(2);
    expect(keys.map((d) => d.message)).toEqual(expect.arrayContaining([expect.stringContaining('もしかして: settings'), expect.stringContaining('もしかして: params')]));
    expect(r.diagnostics.find((d) => d.message.includes('"prams"'))?.path).toBe('devices[0].prams');
  });

  it('同じリンクの記号と同じ端子の間に 2 本目の電線があれば、重複として警告する（画面で重ねて引いた電線）', () => {
    const wire = { from: { device: 'M1', terminal: 'E' }, to: { device: 'LK1', terminal: 'T' } };
    const text = json({
      devices: [
        { id: 'M1', type: 'generic.motor.3p' },
        { id: 'LK1', type: 'generic.link', params: { name: 'E' } },
      ],
      wires: [wire, wire],
    });
    const dup = readSource(text, options).diagnostics.filter((d) => d.code === 'duplicate-wire');
    expect(dup.map((d) => d.severity)).toEqual(['warning']);
    expect(dup[0].path).toBe('wires[1]');
  });

  it('打ち間違えた wirNo は警告して読み飛ばす（線番は付かない）', () => {
    const text = `{
  "devices": [
    { "id": "PSU1", "type": "generic.psu.dc24v" },
    { "id": "PL1", "type": "generic.pilot-lamp.dc24v" }
  ],
  "wires": [
    { "from": "PSU1.+V1", "to": "PL1.X1", "wirNo": "P24" }
  ]
}`;
    const r = readSource(text, options);
    const d = r.diagnostics.find((x) => x.code === 'unknown-key')!;
    expect(d).toMatchObject({ severity: 'warning', path: 'wires[0].wirNo', span: { start: { line: 7 } } });
    expect(d.message).toContain('もしかして: wireNo');
    expect(r.diagram.wires[0].wireNo).toBeUndefined();
  });

  it('JSON の構文の誤りは、その位置を指す', () => {
    const r = readSource('{\n  "devices": [\n    { "id": "A", "type": "x" },\n  ]\n}', options);
    expect(r.diagnostics).toHaveLength(1);
    // 次の行の ] ではなく、余分なカンマそのもの（3 行目）を指す
    expect(r.diagnostics[0]).toMatchObject({ code: 'syntax', span: { start: { line: 3, col: 31 } } });
    expect(r.diagnostics[0].message).toContain('ここのカンマが余分です');
    const o = readSource('{"a": 1,}', options);
    expect(o.diagnostics[0]).toMatchObject({ code: 'syntax', span: { start: { line: 1, col: 8 } } });
    const inner = readSource('{"devices": [], "wires": [1, 2,]}', options);
    expect(inner.diagnostics[0].span?.start.col).toBe(31);
  });

  it('型の違う属性（線番を数値、太さを文字列）は、書いた場所を示して知らせる', () => {
    const r = readSource('{\n"devices": [],\n"wires": [{"from": "A.1", "to": "B.1", "wireNo": 5, "sizeSq": "1.25"}]\n}', options);
    expect(r.ok).toBe(false);
    expect(r.diagnostics.map((d) => [d.code, d.path, d.span?.start.line])).toEqual([
      ['syntax', 'wires[0].wireNo', 3],
      ['syntax', 'wires[0].sizeSq', 3],
    ]);
  });

  it('構造の誤り（wires[2].to の形）には行・桁と場所が付く', () => {
    const r = readSource('{\n"devices": [{"id": "A", "type": "generic.psu.dc24v"}],\n"wires": [\n{"from": "A.+V1", "to": 5}\n]}', options);
    expect(r.diagnostics[0]).toMatchObject({ code: 'syntax', path: 'wires[0].to', span: { start: { line: 4 } } });
  });

  it('構造の誤り（from の形・devices の形）は syntax', () => {
    const r = readSource(json({ devices: [{ id: 'A' }], wires: [{ from: 1, to: 'A.1' }] }), options);
    expect(r.diagnostics.map((d) => [d.code, d.path])).toEqual([
      ['syntax', 'devices[0]'],
      ['syntax', 'wires[0].from'],
    ]);
  });

  it('電線の種類は端子の役割から決まる（コネクタどうし → ケーブル。電気の端子どうしのケーブル → 電線）', () => {
    const r = readSource(
      json({
        devices: [
          { id: 'PLC1', type: 'keyence.kv-8000.cpu' },
          { id: 'IN1', type: 'keyence.kv-c32xc.input', mount: { device: 'PLC1', slot: 1 } },
          { id: 'TB1', type: 'generic.mil-terminal-block.34p' },
          { id: 'PSU1', type: 'generic.psu.dc24v' },
          { id: 'PL1', type: 'generic.pilot-lamp.dc24v' },
        ],
        wires: [
          { from: 'IN1.CN1', to: 'TB1.CN' },
          { from: 'PSU1.+V1', to: 'PL1.X1', wireType: 'CABLE' },
        ],
      }),
      options,
    );
    expect(r.diagram.wires.map((w) => w.wireType)).toEqual([CABLE_WIRE_TYPE, 'KIV']);
    expect(r.diagram.wires[1]).toMatchObject({ sizeSq: 2, color: 'black' });
  });

  it('入出力番号で書いた端子は、変換端子台の端子に置き換えて読む（ケーブルが後ろに書かれていてもよい）', () => {
    const r = readSource(
      json({
        devices: [
          { id: 'PLC1', type: 'keyence.kv-8000.cpu' },
          { id: 'IN1', type: 'keyence.kv-c32xc.input', mount: { device: 'PLC1', slot: 1 }, comments: { R000: 'ワーク検出' } },
          { id: 'TB1', type: 'generic.mil-terminal-block.34p' },
          { id: 'PH1', type: 'keyence.pz-g41' },
        ],
        wires: [
          { from: 'PH1.BK', to: 'PLC1.R000', wireNo: 'R000' },
          { from: 'IN1.CN1', to: 'TB1.CN' },
        ],
      }),
      options,
    );
    expect(r.diagnostics.filter((d) => d.phase === 'compile')).toEqual([]);
    expect(r.diagram.wires[0].to.device).toBe('TB1');
    expect(r.diagram.devices.find((d) => d.id === 'IN1')?.comments).toEqual({ 'CN1#1': 'ワーク検出' });
  });

  it('シートをまたぐ電線はリンクの組に置き換え、指摘は元の電線の場所に戻す', () => {
    const text = json({
      sheets: [
        { id: 'S1', name: '電源' },
        { id: 'S2', name: '表示灯' },
      ],
      devices: [
        { id: 'PSU1', type: 'generic.psu.dc24v', sheet: 'S1' },
        { id: 'PL1', type: 'generic.pilot-lamp.dc24v', sheet: 'S2' },
      ],
      wires: [{ from: 'PSU1.+V1', to: 'PL1.X1', wireNo: 'P24', color: 'red' }],
    });
    const r = readSource(text, options);
    expect(r.checked).toBe(true);
    expect(r.diagram.devices.filter((d) => d.type === 'generic.link')).toHaveLength(2);
    const color = r.diagnostics.find((d) => d.code === 'wire-color');
    expect(color?.path).toBe('wires[0]');
  });

  it('アプリのサンプル図面の JSON は、指摘がアプリと同じ（名前の解決の誤りなし）', () => {
    const r = readSource(json(toDiagramFile(sampleDiagram)), options);
    expect(r.ok).toBe(true);
    expect(r.diagnostics.filter((d) => d.phase === 'compile')).toEqual([]);
    expect(r.diagnostics.map((d) => d.code).sort()).toEqual(['unconnected', 'unconnected']);
    // 言語にしても読める
    expect(readSource(printDiagram(r.diagram, { lookup: getDeviceDefinition }), options).ok).toBe(true);
  });
});
