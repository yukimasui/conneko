import { describe, expect, it } from 'vitest';
import { besideLast, freeSpot, freeSpotOrBeside, overlaps } from './placement';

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

describe('besideLast（リストのクリックで続けて置く）', () => {
  const want = { x: 400, y: 300, w: 100, h: 120 };

  it('空いていれば、そのままの位置', () => {
    expect(besideLast(want, [])).toEqual({ x: 400, y: 300 });
    expect(besideLast(want, [{ x: 0, y: 0, w: 100, h: 100 }])).toEqual({ x: 400, y: 300 });
  });

  it('ふさがっていれば、最後に置いた機器の右隣に、上をそろえて、電線の通る余白をあけて置く', () => {
    const first = { x: 400, y: 300, w: 160, h: 200 };
    const p = besideLast(want, [first]);
    expect(p.y).toBe(300);
    expect(p.x - (first.x + first.w)).toBeGreaterThanOrEqual(60);
    // 続けて置くと、左から右へ並ぶ
    const second = { ...want, ...p };
    const q = besideLast(want, [first, second]);
    expect(q.y).toBe(300);
    expect(q.x - (second.x + second.w)).toBeGreaterThanOrEqual(60);
  });

  it('段の幅を超えたら、下の段の左端へ', () => {
    const row = Array.from({ length: 6 }, (_, i) => ({ x: 400 + i * 240, y: 300, w: 160, h: 200 }));
    const p = besideLast(want, row);
    expect(p.x).toBe(400);
    expect(p.y).toBeGreaterThanOrEqual(300 + 200 + 60);
  });
});
