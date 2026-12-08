import { describe, expect, it } from 'vitest';
import { assignLanes, autoInner, lCorner, manualRoute, orthogonalize, routeWire } from './routing';

describe('routeWire', () => {
  it('上下の端子を直交配線でつなぐ', () => {
    const { points } = routeWire({ sx: 0, sy: 0, sSide: 'bottom', tx: 100, ty: 200, tSide: 'top' }, 0);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      expect(a.x === b.x || a.y === b.y).toBe(true);
    }
    expect(points[0]).toEqual({ x: 0, y: 0 });
    expect(points[points.length - 1]).toEqual({ x: 100, y: 200 });
  });
});

describe('L 字の経路', () => {
  // 下向きの端子（センサーの芯線など）から、右下にあるリンク（左向き）へ
  const down = { sx: 0, sy: 0, sSide: 'bottom' as const, tx: 21, ty: 100, tSide: 'left' as const };

  it('上下と左右に出る端子どうしは、角が両方の外側にあれば角 1 つでつなぐ', () => {
    expect(lCorner(down)).toEqual({ x: 0, y: 100 });
    expect(routeWire(down, 0).points).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 100 },
      { x: 21, y: 100 },
    ]);
    // 編集用の頂点もスタブの先・角・スタブの先
    expect(autoInner(down, 0)).toEqual([
      { x: 0, y: 30 },
      { x: 0, y: 100 },
      { x: -9, y: 100 },
    ]);
  });

  it('角が端子の内側や近すぎる位置になるときは、従来の経路にする', () => {
    // リンクが端子の左にある（角がリンクの裏側になる）
    expect(lCorner({ ...down, tx: -30 })).toBeUndefined();
    // リンクが端子のすぐ下（下へ出す長さが足りない）
    expect(lCorner({ ...down, ty: 10 })).toBeUndefined();
    // 端子が機器の奥にありスタブが長いときは、スタブの長さ以上離れていること
    expect(lCorner({ ...down, sStub: 120 })).toBeUndefined();
    // 両端が同じ向きの系統（上下と上下）は対象外
    expect(lCorner({ sx: 0, sy: 0, sSide: 'bottom', tx: 100, ty: 200, tSide: 'top' })).toBeUndefined();
  });

  it('曲がり位置をずらした電線は L 字にしない', () => {
    expect(routeWire(down, 20).points.length).toBeGreaterThan(3);
  });

  it('L 字の電線はレーンの割り当ての対象にしない', () => {
    const lanes = assignLanes([
      { ...down, id: 'a', manual: false },
      { ...down, id: 'b', sx: 5, manual: false },
    ]);
    expect(lanes.size).toBe(0);
  });
});

describe('assignLanes', () => {
  it('平行に走る配線を別々のレーンに振り分ける', () => {
    const wire = (id: string, x: number) => ({ id, sx: x, sy: 0, sSide: 'bottom' as const, tx: x + 100, ty: 200, tSide: 'top' as const, manual: false });
    const lanes = assignLanes([wire('a', 0), wire('b', 20), wire('c', 40)]);
    const values = ['a', 'b', 'c'].map((id) => lanes.get(id));
    expect(new Set(values).size).toBe(3);
    // 右下へ向かう配線は、左側の配線ほど下のレーンを通ると交差しない
    expect(values[0]!).toBeGreaterThan(values[2]!);
  });

  it('手動で調整した配線はレーン割り当ての対象外', () => {
    const lanes = assignLanes([
      { id: 'a', sx: 0, sy: 0, sSide: 'bottom', tx: 100, ty: 200, tSide: 'top', manual: true },
      { id: 'b', sx: 20, sy: 0, sSide: 'bottom', tx: 120, ty: 200, tSide: 'top', manual: false },
    ]);
    expect(lanes.size).toBe(0);
  });
});

describe('routeWire（同じ向きの端子）', () => {
  it('上向きの端子どうしは、両方の端子より上で折り返す', () => {
    const { points } = routeWire({ sx: 0, sy: 0, sSide: 'top', tx: 300, ty: 200, tSide: 'top', sStub: 20, tStub: 20 }, 0);
    expect(Math.min(...points.map((p) => p.y))).toBe(-20);
    // 始点側の機器を下向きに横切らない
    expect(points.filter((p) => p.x === 0).every((p) => p.y <= 0)).toBe(true);
  });
});

describe('手で編集した経路', () => {
  it('そろっていない点の間に角を入れて直交にする', () => {
    expect(orthogonalize([{ x: 0, y: 0 }, { x: 10, y: 20 }], true)).toEqual([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 20 },
    ]);
  });

  it('スタブの先から経路の頂点を通り、直交の折れ線になる', () => {
    const e = { sx: 0, sy: 0, sSide: 'bottom' as const, tx: 100, ty: 0, tSide: 'bottom' as const, sStub: 30, tStub: 30 };
    const { points } = manualRoute(e, [{ x: 0, y: 80 }, { x: 100, y: 80 }]);
    expect(points).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 80 },
      { x: 100, y: 80 },
      { x: 100, y: 0 },
    ]);
    for (let i = 1; i < points.length; i++) expect(points[i].x === points[i - 1].x || points[i].y === points[i - 1].y).toBe(true);
  });
});

describe('回り込む経路（向かい合っていない端子どうし）', () => {
  // 左下の機器の下に出る端子から、右上の機器の上に出る端子へ（相手が自分より上にある）
  const sBox = { x: 0, y: 100, w: 100, h: 100 };
  const tBox = { x: 200, y: 0, w: 60, h: 100 };
  const wire = (sx: number, tx: number) => ({ sx, sy: 200, sSide: 'bottom' as const, tx, ty: 0, tSide: 'top' as const, sStub: 30, tStub: 30, sBox, tBox });
  /** 折れ線が外形の内側（縁を除く）を通るか */
  const crosses = (points: { x: number; y: number }[], b: typeof sBox) =>
    points.some((p, i) => {
      if (!i) return false;
      const q = points[i - 1];
      const [x1, x2, y1, y2] = [Math.min(p.x, q.x), Math.max(p.x, q.x), Math.min(p.y, q.y), Math.max(p.y, q.y)];
      return x1 < b.x + b.w && x2 > b.x && y1 < b.y + b.h && y2 > b.y;
    });

  it('機器の本体を通らず、2 つの機器の間を回り込む', () => {
    const { points } = routeWire(wire(50, 230), 0);
    expect(points).toEqual([
      { x: 50, y: 200 },
      { x: 50, y: 230 },
      { x: 150, y: 230 },
      { x: 150, y: -30 },
      { x: 230, y: -30 },
      { x: 230, y: 0 },
    ]);
    // 端子の出入りの 1 区間を除いて、どちらの機器の内側も通らない
    expect(crosses(points.slice(1, -1), sBox)).toBe(false);
    expect(crosses(points.slice(1, -1), tBox)).toBe(false);
  });

  it('相手が自分のスタブの先より先にあれば、いままでどおり中間で折れる', () => {
    const { points } = routeWire({ sx: 50, sy: 100, sSide: 'bottom', tx: 230, ty: 300, tSide: 'top', sStub: 30, tStub: 30 }, 0);
    expect(points).toEqual([
      { x: 50, y: 100 },
      { x: 50, y: 200 },
      { x: 230, y: 200 },
      { x: 230, y: 300 },
    ]);
  });

  it('向かい合った端子は、すき間がスタブより狭くても回り込まない（真下に付けた機器へまっすぐ入る）', () => {
    const below = { x: 0, y: 220, w: 100, h: 100 };
    const straight = routeWire({ sx: 50, sy: 200, sSide: 'bottom', tx: 50, ty: 220, tSide: 'top', sStub: 30, tStub: 30, sBox, tBox: below }, 0);
    expect(straight.points).toEqual([
      { x: 50, y: 200 },
      { x: 50, y: 220 },
    ]);
    const shifted = routeWire({ sx: 50, sy: 200, sSide: 'bottom', tx: 70, ty: 220, tSide: 'top', sStub: 30, tStub: 30, sBox, tBox: below }, 0);
    expect(shifted.points).toEqual([
      { x: 50, y: 200 },
      { x: 50, y: 210 },
      { x: 70, y: 210 },
      { x: 70, y: 220 },
    ]);
  });

  it('機器の間にすき間がなければ、外側を回る', () => {
    // 真上にある機器の上の端子へ
    const above = { x: 0, y: -150, w: 100, h: 100 };
    const { points } = routeWire({ sx: 50, sy: 200, sSide: 'bottom', tx: 30, ty: -150, tSide: 'top', sStub: 30, tStub: 30, sBox, tBox: above }, 0);
    expect(crosses(points.slice(1, -1), sBox)).toBe(false);
    expect(crosses(points.slice(1, -1), above)).toBe(false);
    for (let i = 1; i < points.length; i++) expect(points[i].x === points[i - 1].x || points[i].y === points[i - 1].y).toBe(true);
  });

  it('並んだ端子からの電線は、重ならず交差もしない（外側の電線ほど大きく回る）', () => {
    const wires = [
      { id: 'a', ...wire(30, 215), manual: false },
      { id: 'b', ...wire(50, 230), manual: false },
      { id: 'c', ...wire(70, 245), manual: false },
    ];
    const lanes = assignLanes(wires);
    // 中間セグメントから遠い端子（a）ほど外側
    expect(lanes.get('a')).toBeGreaterThan(lanes.get('b')!);
    expect(lanes.get('b')).toBeGreaterThan(lanes.get('c')!);
    const routes = wires.map((w) => routeWire(w, lanes.get(w.id) ?? 0).points);
    const segs = routes.map((pts) => pts.slice(1).map((p, i) => [pts[i], p] as const));
    const hit = (s: readonly [{ x: number; y: number }, { x: number; y: number }], t: typeof s) => {
      const r = (u: typeof s) => [Math.min(u[0].x, u[1].x), Math.max(u[0].x, u[1].x), Math.min(u[0].y, u[1].y), Math.max(u[0].y, u[1].y)];
      const [a1, a2, b1, b2] = r(s);
      const [c1, c2, d1, d2] = r(t);
      return a1 <= c2 && a2 >= c1 && b1 <= d2 && b2 >= d1;
    };
    for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) for (const s of segs[i]) for (const t of segs[j]) expect(hit(s, t)).toBe(false);
  });

  it('編集用の頂点列は、直交の折れ線になる', () => {
    const inner = autoInner(wire(50, 230), 9);
    for (let i = 1; i < inner.length; i++) expect(inner[i].x === inner[i - 1].x || inner[i].y === inner[i - 1].y).toBe(true);
  });
});
