import { describe, expect, it } from 'vitest';
import { getDeviceDefinition } from '../devices/registry';
import type { Diagram } from '../model/diagram';
import { sampleDiagram } from '../model/sample';
import { findInDiagram } from './findInDiagram';
import { freeSpot } from './placement';

const lookup = getDeviceDefinition;

const d: Diagram = {
  sheets: [
    { id: 'S1', name: '主回路' },
    { id: 'S2', name: '制御' },
  ],
  devices: [
    { id: 'PSU1', type: 'generic.psu.dc24v', x: 0, y: 0, sheet: 'S1', note: '制御電源' },
    { id: 'PL1', type: 'generic.pilot-lamp.dc24v', x: 0, y: 200, sheet: 'S2', note: '運転中表示' },
    { id: 'PL12', type: 'generic.pilot-lamp.dc24v', x: 100, y: 200, sheet: 'S2' },
    { id: 'LK1', type: 'generic.link', x: 300, y: 0, sheet: 'S1', params: { name: 'P24', side: 'auto' } },
  ],
  wires: [
    { id: 'W1', from: { device: 'PSU1', terminal: '+V1' }, to: { device: 'LK1', terminal: 'T' }, color: 'blue', sizeSq: 0.75, wireType: 'KIV', wireNo: 'P24' },
    { id: 'W2', from: { device: 'PL1', terminal: 'X1' }, to: { device: 'PL12', terminal: 'X1' }, color: 'blue', sizeSq: 0.75, wireType: 'KIV', wireNo: '101' },
  ],
};

describe('図面の中を探す', () => {
  it('機器名はそのまま一致 → 先頭が一致の順。シートの名前も返す', () => {
    const hits = findInDiagram(d, 'pl1', lookup);
    expect(hits.map((h) => h.id)).toEqual(['PL1', 'PL12']);
    expect(hits[0]).toMatchObject({ kind: 'device', sheet: 'S2', sheetName: '制御' });
  });

  it('コメント・機種の名前で探せる。空白区切りはすべてを含むもの', () => {
    expect(findInDiagram(d, '運転', lookup).map((h) => h.id)).toEqual(['PL1']);
    expect(findInDiagram(d, '表示灯', lookup).map((h) => h.id).sort()).toEqual(['PL1', 'PL12']);
    expect(findInDiagram(d, '表示灯 運転', lookup).map((h) => h.id)).toEqual(['PL1']);
  });

  it('電線は線番で探せる（機器のあと）。リンクは名前でも探せる', () => {
    const hits = findInDiagram(d, '101', lookup);
    expect(hits).toEqual([expect.objectContaining({ kind: 'wire', id: 'W2', title: '線番 101', sheet: 'S2' })]);
    const p24 = findInDiagram(d, 'P24', lookup);
    expect(p24.map((h) => `${h.kind}:${h.id}`)).toEqual(['device:LK1', 'wire:W1']);
  });

  it('全角・大文字小文字の違いを気にしない。空の検索語は何も返さない', () => {
    expect(findInDiagram(d, 'ＰＳＵ', lookup).map((h) => h.id)).toEqual(['PSU1']);
    expect(findInDiagram(d, '  ', lookup)).toEqual([]);
  });

  it('サンプル図面でも動き、件数の上限を守る', () => {
    expect(findInDiagram(sampleDiagram, 'K', lookup, 5).length).toBeLessThanOrEqual(5);
    expect(findInDiagram(sampleDiagram, 'ELB1', lookup)[0].id).toBe('ELB1');
  });
});

describe('置く位置の重なりを避ける', () => {
  const boxes = [{ x: 0, y: 0, w: 100, h: 100 }];
  it('重ならなければそのまま', () => {
    expect(freeSpot({ x: 300, y: 0, w: 50, h: 50 }, boxes)).toEqual({ x: 300, y: 0 });
  });
  it('重なれば、近くの重ならない位置へずらす', () => {
    const p = freeSpot({ x: 10, y: 10, w: 50, h: 50 }, boxes);
    expect(p).not.toEqual({ x: 10, y: 10 });
    const overlaps = p.x < 100 + 20 && p.x + 50 + 20 > 0 && p.y < 100 + 30 && p.y + 50 + 30 > 0;
    expect(overlaps).toBe(false);
    // 遠くへは飛ばさない
    expect(Math.hypot(p.x - 10, p.y - 10)).toBeLessThan(200);
  });
});
