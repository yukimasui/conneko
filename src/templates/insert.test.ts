// 機器カタログ（registry）は、テンプレートの機器種別を引く前に読み込む（ファイルの先頭で import）
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { describe, expect, it } from 'vitest';
import { checkDiagram } from '../check/checkDiagram';
import { compile } from '../lang/compile';
import { emptyDiagram, type Diagram } from '../model/diagram';
import { circuitTemplates } from './index';
import { insertTemplate } from './insert';

const options = { at: { x: 0, y: 0 }, lookup: getDeviceDefinition, defs: deviceDefinitions };
const tpl = (id: string) => circuitTemplates.find((t) => t.id === id)!;

/** テンプレートを順に入れる（入れた回ごとの結果も返す） */
function build(ids: string[], start: Diagram = emptyDiagram()) {
  let diagram = start;
  const results = ids.map((id, i) => {
    const r = insertTemplate(diagram, tpl(id), { ...options, at: { x: i * 1000, y: 0 } });
    diagram = r.diagram;
    return r;
  });
  return { diagram, results };
}

const linkName = (d: Diagram, id: string) => {
  const dev = d.devices.find((x) => x.id === id)!;
  const nl = getDeviceDefinition(dev.type)?.netLabel;
  return nl ? String(dev.params?.[nl.param] ?? '') : undefined;
};

/** 機器につないだリンクの名前（入出力番号の形のもの） */
function ioLinksOf(d: Diagram, deviceId: string): string[] {
  const names: string[] = [];
  for (const w of d.wires) {
    const other = w.from.device === deviceId ? w.to.device : w.to.device === deviceId ? w.from.device : undefined;
    const n = other ? linkName(d, other) : undefined;
    if (n && /^[A-Z]{1,2}\d{3,}$/.test(n)) names.push(n);
  }
  return names.sort();
}

const errorsOf = (d: Diagram) => checkDiagram(d, getDeviceDefinition).filter((i) => i.severity === 'error');
const devicesOfType = (d: Diagram, prefix: string) => d.devices.filter((x) => x.type.startsWith(prefix)).map((x) => x.id);

describe('入出力番号の付け替え', () => {
  const full = build(['incoming-3p200v', 'dc24v-supply', 'plc-kv8000-io', 'sensor-npn-input', 'sensor-npn-input', 'sensor-npn-input', 'relay-output', 'relay-output', 'solenoid-cylinder']);

  it('PLC につないだ全体の構成で、エラーが 0 件', () => {
    expect(errorsOf(full.diagram).map((i) => i.message)).toEqual([]);
  });

  it('センサー 3 個が R000・R001・R002 につながる', () => {
    const sensors = devicesOfType(full.diagram, 'keyence.pz-g41');
    expect(sensors.length).toBe(3);
    expect(sensors.map((s) => ioLinksOf(full.diagram, s)[0]).sort()).toEqual(['R000', 'R001', 'R002']);
    expect(full.results[3].remapped.size).toBe(0);
    expect(full.results[4].remapped.get('R000')).toBe('R001');
    expect(full.results[5].remapped.get('R000')).toBe('R002');
  });

  it('リレー 2 個とシリンダの電磁弁が別の出力、シリンダのスイッチ 2 個が別の入力につながる', () => {
    const outs = [...devicesOfType(full.diagram, 'omron.my2n'), 'SOL1'].flatMap((id) => ioLinksOf(full.diagram, id).filter((n) => n.startsWith('R2')));
    expect(outs.length).toBe(3);
    expect(new Set(outs).size).toBe(3);
    const sw = ioLinksOf(full.diagram, 'CY1').filter((n) => n.startsWith('R0'));
    expect(sw.length).toBe(2);
    expect(new Set([...sw, 'R000', 'R001', 'R002']).size).toBe(5);
  });

  it('入出力の線番も、リンクと同じ名前に付け替わる', () => {
    const nos = full.diagram.wires.map((w) => w.wireNo).filter((n): n is string => !!n && /^R\d{3}$/.test(n));
    const names = new Set(full.diagram.devices.map((d) => linkName(full.diagram, d.id)).filter(Boolean));
    for (const n of nos) expect(names.has(n), n).toBe(true);
  });

  it('PLC のない図面にセンサー入力を 2 回入れると R000・R001', () => {
    const { diagram, results } = build(['sensor-npn-input', 'sensor-npn-input']);
    expect(results[0].remapped.size).toBe(0);
    expect(results[1].remapped.get('R000')).toBe('R001');
    const sensors = devicesOfType(diagram, 'keyence.pz-g41');
    expect(sensors.map((s) => ioLinksOf(diagram, s)[0]).sort()).toEqual(['R000', 'R001']);
  });
});

describe('電源の回路を 2 回入れる', () => {
  it('直入れ始動を 2 回入れると機器名・線番がぶつからず、電源のリンク名は同じまま', () => {
    const { diagram, results } = build(['dol-starter', 'dol-starter']);
    const ids = diagram.devices.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(['MC1', 'MC2']));
    const wireIds = diagram.wires.map((w) => w.id);
    expect(new Set(wireIds).size).toBe(wireIds.length);
    // 2 回目に入れた電線の線番は、1 回目のものと重ならない（電源のリンクにつなぐ電線は同じ名前のまま）
    const first = new Set(build(['dol-starter']).diagram.wires.map((w) => w.id));
    const linkNames = new Set(diagram.devices.map((d) => linkName(diagram, d.id)).filter(Boolean));
    const isLinkWire = (w: Diagram['wires'][number]) => linkNames.has(w.wireNo) || [w.from.device, w.to.device].some((id) => linkName(diagram, id));
    const firstNos = new Set(diagram.wires.filter((w) => first.has(w.id) && !isLinkWire(w)).map((w) => w.wireNo));
    const second = diagram.wires.filter((w) => !first.has(w.id) && !isLinkWire(w) && w.wireNo);
    expect(second.length).toBeGreaterThan(0);
    for (const w of second) expect(firstNos.has(w.wireNo), `線番 ${w.wireNo}`).toBe(false);
    // 非常停止の回路がない図面では、主幹の二次側（R1/S1/T1）と制御電源（R2/S2）につながる（2 回とも同じ名前）
    const names = new Set(diagram.devices.map((d) => linkName(diagram, d.id)).filter(Boolean));
    expect([...names].sort()).toEqual(['E', 'R1', 'R2', 'S1', 'S2', 'T1']);
    expect([...results[1].remapped].sort()).toEqual([['R3', 'R1'], ['R4', 'R2'], ['S3', 'S1'], ['S4', 'S2'], ['T3', 'T1']].sort());
  });

  it('空の図面に入れると、足りないリンクと、それを用意するテンプレートを知らせる', () => {
    const r = insertTemplate(emptyDiagram(), tpl('dol-starter'), options);
    // 非常停止の回路がないので、主幹の二次側と制御電源のリンクにつなぐ。どれも受電の回路が用意する
    expect(r.usedFallback).toBe(true);
    expect(r.missing.map((m) => m.name)).toEqual(['R1', 'S1', 'T1', 'E', 'R2', 'S2']);
    for (const m of r.missing) expect(m.providers.map((p) => p.id)).toContain('incoming-3p200v');
    expect(r.message).toContain('がまだありません');
    expect(r.message).toContain('受電');
    // 非常停止で切る回路にする方法も伝える
    expect(r.message).toContain('非常停止');
  });

  it('受電 + 直入れ始動だけで、警告のない回路になる（非常停止の回路がなければ、主幹の二次側と制御電源から受電する）', () => {
    const { diagram, results } = build(['incoming-3p200v', 'dol-starter']);
    expect(results[1].usedFallback).toBe(true);
    expect(results[1].missing).toEqual([]);
    const issues = checkDiagram(diagram, getDeviceDefinition).filter((i) => i.severity !== 'info');
    expect(issues.map((i) => `${i.rule}: ${i.message}`)).toEqual([]);
    // 線番もリンクと同じ名前に付け替わる
    const names = new Set(diagram.devices.map((d) => linkName(diagram, d.id)).filter(Boolean));
    expect(names.has('R3')).toBe(false);
    expect(diagram.wires.some((w) => w.wireNo === 'R3' || w.wireNo === 'R4')).toBe(false);
    expect(diagram.wires.some((w) => w.wireNo === 'R2')).toBe(true);
  });

  it('非常停止の回路が先にあれば、電動機の回路は非常停止で切れる R3/S3/T3・R4/S4 につながる', () => {
    const { diagram, results } = build(['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'reversing-starter']);
    expect(results[3].usedFallback).toBe(false);
    expect(results[3].remapped.size).toBe(0);
    expect(results[3].message).not.toContain('非常停止の回路がまだない');
    expect(checkDiagram(diagram, getDeviceDefinition).filter((i) => i.severity !== 'info').map((i) => i.rule)).toEqual([]);
  });

  it('電動機の回路を入れたあとに非常停止の回路を入れると、非常停止で切れないことを配線チェックが知らせる', () => {
    const { diagram } = build(['incoming-3p200v', 'dc24v-supply', 'dol-starter', 'estop-safety-relay']);
    const rules = checkDiagram(diagram, getDeviceDefinition).map((i) => i.rule);
    expect(rules).toContain('estop-bypass');
  });

  it('相手がそろっていれば missing は空', () => {
    const { results } = build(['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'dol-starter']);
    expect(results[2].missing).toEqual([]);
    expect(results[3].missing).toEqual([]);
  });
});

describe('位置とシート', () => {
  it('at を左上にして置き、sheet を渡したらそのシートに入れる', () => {
    const d: Diagram = { ...emptyDiagram(), sheets: [{ id: 's1', name: '1' }, { id: 's2', name: '2' }] };
    const r = insertTemplate(d, tpl('sensor-npn-input'), { ...options, at: { x: 500, y: 300 }, sheet: 's2' });
    const added = r.diagram.devices.filter((x) => r.added.includes(x.id));
    expect(Math.min(...added.map((x) => x.x))).toBe(500);
    expect(Math.min(...added.map((x) => x.y))).toBe(300);
    expect(added.every((x) => x.sheet === 's2')).toBe(true);
  });
});

describe('すべてのテンプレートを 2 回ずつ入れる', () => {
  for (const t of circuitTemplates) {
    it(`${t.id}: エラーが増えない`, () => {
      const once = build([t.id]);
      const twice = build([t.id, t.id]);
      expect(errorsOf(once.diagram).length).toBe(0);
      expect(errorsOf(twice.diagram).length).toBeLessThanOrEqual(errorsOf(once.diagram).length);
      expect(new Set(twice.diagram.devices.map((d) => d.id)).size).toBe(twice.diagram.devices.length);
    });
  }
});

describe('自分で描いた PLC まわり（テンプレートを使わない）でも空いている点につながる', () => {
  // KEYENCE 純正の変換端子台（テンプレートとは別の機種）に、入力 3 点分のリンクを自分で引いた図面
  const own = compile(
    `PLC1 = keyence.kv-8000.cpu {
  IN1 = keyence.kv-c32xc.input
}
TB1 = keyence.xc-t34b1
CBL1: IN1.CN1 -- TB1.CN
IN1.R000 -- <R000>  blue 0.75sq
IN1.R001 -- <R001>  blue 0.75sq
IN1.R002 -- <R002>  blue 0.75sq
PH9 = keyence.pz-g41
PH9.BK -- <R000>  blue 0.75sq`,
    { lookup: getDeviceDefinition, defs: deviceDefinitions },
  );

  it('使われている R000 を避け、待っている R001・R002 の順につながる', () => {
    expect(own.ok).toBe(true);
    const { results } = build(['sensor-npn-input', 'sensor-npn-input'], own.diagram);
    expect([...results[0].remapped]).toEqual([['R000', 'R001']]);
    expect([...results[1].remapped]).toEqual([['R000', 'R002']]);
  });
});
