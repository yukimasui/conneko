/**
 * 画面の読み込み（App の loadDiagram）は normalizeDiagram を通す。コマンド（npm run cnk -- check）と
 * 読み込みの窓（readSource）も同じ正規化を通すので、同じ図面になる。二重に掛けても変わらないことを確かめる。
 */
import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { toDiagramFile } from '../model/diagram';
import { normalizeDiagram } from '../model/normalize';
import { sampleDiagram } from '../model/sample';

const opts = { lookup: getDeviceDefinition, defs: deviceDefinitions };

describe('読み込みの正規化', () => {
  it('normalizeDiagram は二重に掛けても変わらない（見本の図面）', () => {
    const once = normalizeDiagram(sampleDiagram, getDeviceDefinition);
    expect(normalizeDiagram(once, getDeviceDefinition)).toEqual(once);
  });

  it('保存した JSON を readSource で読んだ図面は、もう一度正規化しても変わらない（画面とコマンドで同じ図面）', () => {
    const json = JSON.stringify(toDiagramFile(sampleDiagram), null, 2);
    const r = readSource(json, opts);
    expect(r.format).toBe('json');
    expect(r.ok).toBe(true);
    expect(normalizeDiagram(r.diagram, getDeviceDefinition)).toEqual(r.diagram);
    // 機器・電線の数は、画面で正規化したものと同じ
    const app = normalizeDiagram(sampleDiagram, getDeviceDefinition);
    expect(r.diagram.devices.map((d) => d.id).sort()).toEqual(app.devices.map((d) => d.id).sort());
    expect(r.diagram.wires.length).toBe(app.wires.length);
  });
});
