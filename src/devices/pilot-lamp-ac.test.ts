/**
 * AC 表示灯（generic.pilot-lamp.ac）: 電圧（AC100V / AC200V）とレンズ色のパラメータ、受けられる電圧、消費電流。
 * 値は一般的な Φ22 LED 表示灯からの推定（定義の estimated）。
 */
import { describe, expect, it } from 'vitest';
import { checkDiagram } from '../check/checkDiagram';
import type { Diagram, DiagramWire } from '../model/diagram';
import { hasEstimates } from './estimates';
import { getDeviceDefinition } from './registry';
import { resolveDevice } from './resolve';
import { paramsWithDefaults } from './types';
import { paramVariants, validateDefinition } from './validate';

const TYPE = 'generic.pilot-lamp.ac';
const def = getDeviceDefinition(TYPE)!;

let seq = 0;
const w = (from: string, to: string): DiagramWire => {
  const [fd, ft] = from.split('.');
  const [td, tt] = to.split('.');
  return { id: `W${++seq}`, from: { device: fd, terminal: ft }, to: { device: td, terminal: tt }, color: 'black', sizeSq: 1.25, wireType: 'KIV' };
};
const errorsOf = (d: Diagram) => checkDiagram(d, getDeviceDefinition).filter((i) => i.severity === 'error').map((i) => i.rule);

/** 三相 AC200V 電源の R-S 間（AC200V）に、表示灯をつなぐ */
const onAc200 = (params: Record<string, string | number>): Diagram => ({
  devices: [
    { id: 'PS1', type: 'generic.power-source.3p200v', x: 0, y: 0 },
    { id: 'CP1', type: 'mitsubishi.cp30-ba.2p', x: 0, y: 0, params: { ratedCurrent: 3 } },
    { id: 'PL1', type: TYPE, x: 0, y: 0, params },
  ],
  wires: [w('PS1.R', 'CP1.1'), w('PS1.S', 'CP1.3'), w('CP1.2', 'PL1.X1'), w('CP1.4', 'PL1.X2')],
});

describe('AC 表示灯', () => {
  it('機器定義として妥当で、全パラメータの組み合わせで検査を通る', () => {
    for (const p of paramVariants(def)) expect(validateDefinition(def, p), JSON.stringify(p)).toEqual([]);
  });

  it('既定は AC200V・赤。電圧は AC100V / AC200V、端子は DC 版と同じ X1・X2', () => {
    expect(paramsWithDefaults(def, {})).toMatchObject({ voltage: '200', lensColor: 'red' });
    expect(def.params!.find((p) => p.key === 'voltage')!.options.map((o) => o.label)).toEqual(['AC100V', 'AC200V']);
    expect(resolveDevice(def).terminals.map((t) => t.id)).toEqual(['X1', 'X2']);
    const dc = getDeviceDefinition('generic.pilot-lamp.dc24v')!;
    expect(resolveDevice(def).terminals.map((t) => [t.id, t.x, t.y, t.side])).toEqual(resolveDevice(dc).terminals.map((t) => [t.id, t.x, t.y, t.side]));
  });

  it('受けられる電圧と消費電流は、選んだ電圧に合わせて変わる', () => {
    const at = (voltage: string) => resolveDevice(def, { voltage });
    // 受けられる電圧の範囲は、パラメータを受け取る関数（検査のときに選んだ電圧で評価される）
    const accepts = (voltage: string) => {
      const p = paramsWithDefaults(def, { voltage });
      const a = at(voltage).terminals[0].accepts as unknown as { system: string; minVoltage: (p: unknown) => number; maxVoltage: (p: unknown) => number };
      return [a.system, a.minVoltage(p), a.maxVoltage(p)];
    };
    expect(accepts('100')).toEqual(['AC', 90, 132]);
    expect(accepts('200')).toEqual(['AC', 180, 264]);
    const current = (voltage: string) => (def.loadCurrent as unknown as (p: unknown) => number)(paramsWithDefaults(def, { voltage }));
    expect(current('100')).toBe(0.01);
    expect(current('200')).toBe(0.008);
  });

  it('推定の値を含むと表示される', () => {
    expect(def.estimated).toBeTruthy();
    expect(hasEstimates(def)).toBe(true);
  });

  it('AC200V の表示灯は AC200V の電源につなげてエラーなし。AC100V の表示灯を AC200V につなぐと電圧不一致', () => {
    expect(errorsOf(onAc200({ voltage: '200' }))).toEqual([]);
    expect(errorsOf(onAc200({ voltage: '100' })).length).toBeGreaterThan(0);
  });

  it('DC24V の電源につなぐとエラー（AC 専用）', () => {
    const d: Diagram = {
      devices: [
        { id: 'PSU1', type: 'generic.psu.dc24v', x: 0, y: 0 },
        { id: 'PL1', type: TYPE, x: 0, y: 0 },
      ],
      wires: [w('PSU1.+V1', 'PL1.X1'), w('PSU1.-V1', 'PL1.X2')],
    };
    expect(errorsOf(d).length).toBeGreaterThan(0);
  });
});
