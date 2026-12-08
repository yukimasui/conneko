import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { resolveDevice } from '../devices/resolve';
import { readSource } from '../io/source';
import { ioSystem } from '../model/io';
import { checkSource } from './check';
import { compile } from './compile';
import { firstWord } from './names';
import { toDiagramFile } from '../model/diagram';
import { printDiagram } from './print';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const lookup = getDeviceDefinition;

/**
 * 入出力番号（ピンの表示名の先頭の語）→ 変換端子台のネジ端子 ID を、機器定義から求める
 * （ユニットのピン n とケーブルで同じ番号の端子台のピン CN#n、それと常時導通するネジ端子）
 */
function expectedScrew(unitType: string, unitParams: Record<string, number | string>, tbType: string, address: string): string {
  const unit = resolveDevice(lookup(unitType)!, unitParams);
  const pin = unit.pins.find((p) => p.label && firstWord(p.label) === address)!;
  const n = pin.id.split('#')[1];
  const tb = resolveDevice(lookup(tbType)!);
  const link = tb.links.find((l) => !l.switch && (l.from === `CN#${n}` || l.to === `CN#${n}`))!;
  return link.from === `CN#${n}` ? link.to : link.from;
}

describe('端子の別名', () => {
  for (const tb of ['generic.mil-terminal-block.34p', 'keyence.xc-t34b1']) {
    it(`入出力番号で書いた端子は、変換端子台（${tb}）のネジ端子になる`, () => {
      const source = `
PSU1 = generic.psu.dc24v
PLC1 = keyence.kv-8000.cpu {
  IN1 = keyence.kv-c32xc.input
}
TB1 = ${tb}
PH1 = keyence.pz-g41
PH2 = keyence.pz-g41
PH3 = keyence.pz-g41
wire KIV 0.75sq blue {
  R000: PH1.BK -- IN1.R000
  R001: PH2.BK -- PLC1.R001
  R100: PH3.BK -- IN1.R100
  P24: PSU1.+V1 -- IN1.COM0
}
// ケーブルは後ろに書いてもよい
CBL1: IN1.CN1 -- TB1.CN
comment IN1.R000 "PH1 ワーク検出"
comment PLC1.R100 "PH3"
`;
      const r = compile(source, options);
      expect(r.diagnostics).toEqual([]);
      const ends = Object.fromEntries(r.diagram.wires.filter((w) => w.wireNo).map((w) => [w.wireNo, `${w.to.device}.${w.to.terminal}`]));
      // 装着位置で決まる先頭番号（CPU の右隣 1 台目は R000）で、機器定義から求めた端子
      const unitParams = { ioIn: 0 };
      for (const [no, address] of [
        ['R000', 'R000'],
        ['R001', 'R001'],
        ['R100', 'R100'],
        ['P24', 'COM0'],
      ]) {
        expect([no, ends[no]]).toEqual([no, `TB1.${expectedScrew('keyence.kv-c32xc.input', unitParams, tb, address)}`]);
      }
      // 入力点は、I/O の一覧（io.ts）が求める「電線をつなぐ端子」とも同じ
      const points = ioSystem(r.diagram, 'PLC1', lookup)!.units[0].points;
      for (const no of ['R000', 'R001', 'R100']) {
        expect(ends[no]).toBe(`${points.find((p) => p.address === no)!.endpoint!.device}.${points.find((p) => p.address === no)!.endpoint!.terminal}`);
      }
      // コメントはピンに付く。言語にすると正式な ID で書く
      const in1 = r.diagram.devices.find((d) => d.id === 'IN1')!;
      expect(Object.keys(in1.comments!).sort()).toEqual(['CN1#1', 'CN1#2']);
      const printed = printDiagram(r.diagram, { lookup });
      expect(printed).toContain('comment IN1.CN1#1 "PH1 ワーク検出"');
      expect(printed).not.toContain('IN1.R000');
      expect(printed).toContain(`PH1.BK -- TB1.${expectedScrew('keyence.kv-c32xc.input', unitParams, tb, 'R000')}`);

      // 同じ図面を JSON で書いても同じ端子になる
      const json = JSON.stringify({
        devices: [
          { id: 'PSU1', type: 'generic.psu.dc24v' },
          { id: 'PLC1', type: 'keyence.kv-8000.cpu' },
          { id: 'IN1', type: 'keyence.kv-c32xc.input', mount: { device: 'PLC1', slot: 1 } },
          { id: 'TB1', type: tb },
          { id: 'PH1', type: 'keyence.pz-g41' },
          { id: 'PH2', type: 'keyence.pz-g41' },
          { id: 'PH3', type: 'keyence.pz-g41' },
        ],
        wires: [
          { from: 'PH1.BK', to: 'IN1.R000', wireNo: 'R000' },
          { from: 'PH2.BK', to: 'PLC1.R001', wireNo: 'R001' },
          { from: 'PH3.BK', to: 'IN1.R100', wireNo: 'R100' },
          { from: 'PSU1.+V1', to: 'IN1.COM0', wireNo: 'P24' },
          { from: 'IN1.CN1', to: 'TB1.CN', wireNo: 'CBL1' },
        ],
      });
      const j = readSource(json, options);
      expect(j.diagnostics.filter((d) => d.phase === 'compile')).toEqual([]);
      expect(Object.fromEntries(j.diagram.wires.filter((w) => w.wireNo !== 'CBL1').map((w) => [w.wireNo, `${w.to.device}.${w.to.terminal}`]))).toEqual(
        Object.fromEntries(Object.entries(ends).filter(([k]) => k !== 'CBL1')),
      );
    });
  }

  it('2 台目のユニットの入出力番号も、装着位置で決まる番号で探す', () => {
    const r = compile(
      `
PLC1 = keyence.kv-8000.cpu {
  IN1 = keyence.kv-c32xc.input
  IN2 = keyence.kv-c32xc.input
}
TB2 = generic.mil-terminal-block.34p
PH1 = keyence.pz-g41
CBL2: IN2.CN1 -- TB2.CN
PH1.BK -- PLC1.R200
`,
      options,
    );
    expect(r.diagnostics).toEqual([]);
    expect(r.diagram.wires[1].to.device).toBe('TB2');
  });

  it('/ で区切った端子 ID の一部・表示名で書ける（MC1.L1 → 1/L1、MC1.T1 → 2/T1）', () => {
    const r = compile('MC1 = mitsubishi.s-t10.ac200v\nM1 = generic.motor.3p\nMC1.T1 -- M1.U\nMC1.L1 -- MC1.13', options);
    expect(r.diagnostics).toEqual([]);
    expect(r.diagram.wires.map((w) => `${w.from.terminal}-${w.to.terminal}`)).toEqual(['2/T1-U', '1/L1-13']);
  });

  it('当たる端子が 2 つ以上なら、候補を並べたエラー', () => {
    const r = checkSource(
      `
PSU1 = generic.psu.dc24v
PLC1 = keyence.kv-8000.cpu {
  IN1 = keyence.kv-c32xc.input
  IN2 = keyence.kv-c32xc.input
}
PSU1.+V1 -- PLC1.COM0
`,
      options,
    );
    const d = r.diagnostics.find((x) => x.code === 'ambiguous-terminal')!;
    expect(d.message).toContain('IN1.CN1#33');
    expect(d.message).toContain('IN2.CN1#33');
    expect(d.span?.start.line).toBe(7);
  });

  it('変換端子台がなければ、直し方つきのエラー', () => {
    const r = checkSource('PLC1 = keyence.kv-8000.cpu {\n  IN1 = keyence.kv-c32xc.input\n}\nPH1 = keyence.pz-g41\nPH1.BK -- IN1.R000', options);
    expect(r.diagnostics.map((d) => d.code)).toEqual(['pin-wire']);
    expect(r.diagnostics[0].message).toContain('IN1.CN1 に変換端子台がつながっていません。`CBL1: IN1.CN1 -- TB1.CN` のようにケーブルでつないでから書きます');
    expect(r.checked).toBe(false);
  });
});

describe('入出力番号の範囲を添える指摘', () => {
  const head = `PLC1 = keyence.kv-8000.cpu {
  IN1 = keyence.kv-c32xc.input
  OUT1 = keyence.kv-c32tc.output
}
TB1 = generic.mil-terminal-block.34p
PH1 = keyence.pz-g41\n`;
  const messageOf = (text: string) => readSource(text, options).diagnostics.find((d) => d.code === 'unknown-terminal')?.message;

  it('ユニットに無い番号を書くと、そのユニットの範囲が出る', () => {
    expect(messageOf(`${head}R1: PH1.BK -- OUT1.R000`)).toContain('OUT1 の入出力番号は R200〜R215、R300〜R315 です（装着位置で決まります）');
  });

  it('本体名で書くと、ユニットごとの範囲を並べる', () => {
    expect(messageOf(`${head}R1: PH1.BK -- PLC1.R999`)).toContain('PLC1 の入出力番号はユニットごとに IN1（入力）R000〜R015、R100〜R115、OUT1（出力）R200〜R215、R300〜R315');
  });

  it('図面 JSON でも同じ文になる', () => {
    const cnk = `${head}R1: PH1.BK -- OUT1.R000`;
    const base = JSON.parse(JSON.stringify(toDiagramFile(readSource(head, options).diagram)));
    base.wires = [{ from: { device: 'PH1', terminal: 'BK' }, to: { device: 'OUT1', terminal: 'R000' } }];
    const fromJson = readSource(JSON.stringify(base), options).diagnostics.find((d) => d.code === 'unknown-terminal');
    expect(fromJson?.message).toBe(messageOf(cnk));
  });

  it('入出力番号の形でない端子名には範囲を添えない', () => {
    expect(messageOf(`${head}R1: PH1.BK -- OUT1.FOO`)).not.toContain('入出力番号は');
  });
});
