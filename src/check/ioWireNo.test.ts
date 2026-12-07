import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { compile } from '../lang/compile';
import { sampleDiagram } from '../model/sample';
import { circuitTemplates } from '../templates';
import { checkDiagram } from './checkDiagram';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };

const HEAD = `
PLC1 = keyence.kv-8000.cpu {
  IN1 = keyence.kv-c32xc.input
}
TB1 = generic.mil-terminal-block.34p
PH1 = keyence.pz-g41
PH2 = keyence.pz-g41
CBL1: IN1.CN1 -- TB1.CN
`;

/** io-wire-no の指摘の文言 */
const said = (source: string) => {
  const { diagram, ok } = compile(source, options);
  expect(ok).toBe(true);
  return checkDiagram(diagram, getDeviceDefinition)
    .filter((i) => i.rule === 'io-wire-no')
    .map((i) => `${i.severity} ${i.message}`);
};

describe('入出力番号と線番の食い違い（io-wire-no）', () => {
  it('線番が、つながっている入出力点の番号と同じなら指摘しない', () => {
    expect(said(`${HEAD}\nR000: PH1.BK -- IN1.R000\nR001: PH2.BK -- IN1.R001`)).toEqual([]);
  });

  it('線番が別の入出力点の番号なら注意を出す（変換端子台の端子の取り違え）', () => {
    // TB1 の 1 番は R000、3 番は R001。PH2 を R000 の端子につないでいるのに、線番は R001
    expect(said(`${HEAD}\nR001: PH2.BK -- IN1.R000`)).toEqual(['info 線番 R001 は別の入出力点の番号です（この線は R000 につながっています）']);
  });

  it('端子台の端子を直接指定しても同じ（TB1.1 は R000 のピンと導通）', () => {
    expect(said(`${HEAD}\nR001: PH2.BK -- TB1.1`)).toEqual(['info 線番 R001 は別の入出力点の番号です（この線は R000 につながっています）']);
    expect(said(`${HEAD}\nR000: PH1.BK -- TB1.1`)).toEqual([]);
  });

  it('入出力番号でない線番（P24 や任意の名前）は指摘しない', () => {
    expect(said(`${HEAD}\nSIG1: PH1.BK -- IN1.R000`)).toEqual([]);
  });

  it('1 つの線に入出力点が 2 つあるときは判定しない', () => {
    expect(said(`${HEAD}\nR001: IN1.R000 -- IN1.R001`)).toEqual([]);
  });

  it('見本・サンプル・回路テンプレートでは出ない', () => {
    const dir = resolve(import.meta.dirname, '../../examples');
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.cnk'))) {
      const r = readSource(readFileSync(resolve(dir, f), 'utf8'), options);
      expect(r.issues.filter((i) => i.rule === 'io-wire-no'), f).toEqual([]);
    }
    expect(checkDiagram(sampleDiagram, getDeviceDefinition).filter((i) => i.rule === 'io-wire-no')).toEqual([]);
    for (const t of circuitTemplates) {
      const r = compile(t.source, options);
      expect(checkDiagram(r.diagram, getDeviceDefinition).filter((i) => i.rule === 'io-wire-no'), t.id).toEqual([]);
    }
  });
});
