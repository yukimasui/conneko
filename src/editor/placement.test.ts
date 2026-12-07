import { describe, expect, it } from 'vitest';
import { freeSpot, freeSpotOrBeside, overlaps } from './placement';

describe('置く位置の重なりを避ける', () => {
  const boxes = [{ x: 0, y: 0, w: 100, h: 100 }];

  it('重ならなければそのまま', () => {
    expect(freeSpot({ x: 300, y: 0, w: 50, h: 50 }, boxes)).toEqual({ x: 300, y: 0 });
  });

  it('重なれば近くの空いた場所へずらす', () => {
    const p = freeSpot({ x: 20, y: 20, w: 50, h: 50 }, boxes);
    expect(overlaps({ x: p.x, y: p.y, w: 50, h: 50 }, boxes)).toBe(false);
  });

  it('近くに空きがなければ、すべての機器の右隣に置く', () => {
    // 探す範囲（800px）より大きな機器の固まり
    const big = [{ x: -2000, y: -2000, w: 4000, h: 4000 }];
    const p = freeSpotOrBeside({ x: 0, y: 0, w: 200, h: 200 }, big);
    expect(p.y).toBe(0);
    expect(p.x).toBeGreaterThanOrEqual(2000);
    expect(overlaps({ ...p, w: 200, h: 200 }, big)).toBe(false);
  });

  it('機器がなければそのまま', () => {
    expect(freeSpotOrBeside({ x: 5, y: 7, w: 10, h: 10 }, [])).toEqual({ x: 5, y: 7 });
  });
});
