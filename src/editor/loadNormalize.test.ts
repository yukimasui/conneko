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

  it('保存した JSON は、窓を出さずにそのまま開ける（構文・名前の指摘がなく、配置も電線も変わらない）', () => {
    const r = readSource(JSON.stringify(toDiagramFile(sampleDiagram), null, 2), opts);
    expect(r.diagnostics.filter((d) => d.phase === 'compile' && d.severity !== 'info')).toEqual([]);
    const app = normalizeDiagram(sampleDiagram, getDeviceDefinition);
    // 機器の位置・パラメータ・コメント、電線の属性・曲がり、シートが、画面で持っている図面と同じ
    // （保存のときに座標を丸めるので、保存した形どうしで比べる。もう一度保存しても同じファイルになる）
    expect(toDiagramFile(r.diagram)).toEqual(toDiagramFile(app));
  });
});
