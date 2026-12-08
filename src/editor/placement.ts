/**
 * 置く位置の重なりを避ける。React に依存しない。
 * クイック追加・貼り付けで置く位置が既存の機器に重なるとき、重ならない近くの位置を探す。
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 機器どうしのすき間（電線と機器名のラベルを通す余白） */
const GAP_X = 20;
const GAP_Y = 30;
/** 探す刻み[px]（キャンバスの格子に合わせる） */
const STEP = 20;
/** 探す範囲（刻みの数） */
const RINGS = 40;

const hits = (a: Box, boxes: Box[]) => boxes.some((b) => a.x < b.x + b.w + GAP_X && a.x + a.w + GAP_X > b.x && a.y < b.y + b.h + GAP_Y && a.y + a.h + GAP_Y > b.y);

/**
 * 左上 (x, y)・大きさ (w, h) の範囲が boxes に重なれば、重ならない近くの左上を返す（重ならなければそのまま）。
 * 近い順（距離）に格子の上を探し、見つからなければ元の位置を返す
 */
export function freeSpot(want: Box, boxes: Box[]): { x: number; y: number } {
  if (!hits(want, boxes)) return { x: want.x, y: want.y };
  for (let r = 1; r <= RINGS; r++) {
    // 半径 r の輪の上の点を、元の位置に近い順に試す（同じ距離なら右・下を先に）
    const ring: { dx: number; dy: number }[] = [];
    for (let i = -r; i <= r; i++) {
      ring.push({ dx: i, dy: -r }, { dx: i, dy: r });
      if (i !== -r && i !== r) ring.push({ dx: -r, dy: i }, { dx: r, dy: i });
    }
    ring.sort((a, b) => Math.hypot(a.dx, a.dy) - Math.hypot(b.dx, b.dy) || b.dx - a.dx || b.dy - a.dy);
    for (const { dx, dy } of ring) {
      const c = { ...want, x: want.x + dx * STEP, y: want.y + dy * STEP };
      if (!hits(c, boxes)) return { x: c.x, y: c.y };
    }
  }
  return { x: want.x, y: want.y };
}

/** 範囲が boxes に重なるか（freeSpot と同じすき間で見る） */
export const overlaps = (a: Box, boxes: Box[]) => hits(a, boxes);

/**
 * freeSpot で近くに空きが見つからなければ、シートのすべての機器の右隣（上は want にそろえる）に置く。
 * テンプレート・複製など大きなものを続けて入れても、重ならないようにする
 */
export function freeSpotOrBeside(want: Box, boxes: Box[]): { x: number; y: number } {
  const p = freeSpot(want, boxes);
  if (!boxes.length || !hits({ ...want, ...p }, boxes)) return p;
  const right = Math.max(...boxes.map((b) => b.x + b.w));
  return { x: Math.ceil((right + GAP_X * 3) / 10) * 10, y: want.y };
}

/** クリックで続けて置く機器どうしのすき間（間に電線を 3 本ほど通して、機器の外を回り込めるだけの余白） */
const ROW_GAP_X = 80;
const ROW_GAP_Y = 90;
/** 1 段の幅の目安。これを超えたら下の段へ */
const ROW_WIDTH = 1300;

/**
 * リストのクリックで続けて置く機器の位置。want（画面の中央）が空いていればそこ、
 * ふさがっていれば最後に置いた機器（boxes の末尾）の右隣に上をそろえて置く。段の幅を超えたら下の段の左端へ。
 * 置いた順に左から右へ並び、機器の間に電線の通る余白が残る
 */
export function besideLast(want: Box, boxes: Box[]): { x: number; y: number } {
  const hit = (a: Box) => boxes.find((b) => a.x < b.x + b.w + ROW_GAP_X && a.x + a.w + ROW_GAP_X > b.x && a.y < b.y + b.h + ROW_GAP_Y && a.y + a.h + ROW_GAP_Y > b.y);
  if (!boxes.length || !hit(want)) return { x: want.x, y: want.y };
  const snap = (v: number) => Math.ceil(v / 10) * 10;
  const last = boxes[boxes.length - 1];
  const left = Math.min(...boxes.map((b) => b.x));
  let c = { ...want, x: snap(last.x + last.w + ROW_GAP_X), y: last.y };
  for (let i = 0; i < 80; i++) {
    if (c.x + c.w - left > ROW_WIDTH) {
      // 下の段へ: いまの段より下にある機器も含めて、いちばん下の機器の下
      c = { ...c, x: left, y: snap(Math.max(...boxes.map((b) => b.y + b.h)) + ROW_GAP_Y) };
    }
    const b = hit(c);
    if (!b) break;
    c = { ...c, x: snap(b.x + b.w + ROW_GAP_X) };
  }
  return { x: c.x, y: c.y };
}
