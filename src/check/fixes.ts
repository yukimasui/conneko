/**
 * 配線チェックの指摘に付いた直し方（電線の色・太さ）を、電線ごとの変更にまとめる。
 * 画面の「直す」と、引いた電線の自動の色・太さに使う。
 */
import type { Diagram } from '../model/diagram';
import type { CheckIssue } from './model';

/** 電線 1 本に当てる変更 */
export interface WirePatch {
  color?: string;
  sizeSq?: number;
}

/** 指摘の直し方を、電線 ID ごとの変更にまとめる。only を渡すと、その電線だけ */
export function wirePatches(issues: readonly CheckIssue[], only?: ReadonlySet<string>): Map<string, WirePatch> {
  const patches = new Map<string, WirePatch>();
  for (const i of issues) {
    if (!i.fix) continue;
    for (const w of i.wires) {
      if (only && !only.has(w)) continue;
      patches.set(w, { ...patches.get(w), ...(i.fix.color ? { color: i.fix.color } : {}), ...(i.fix.sizeSq ? { sizeSq: i.fix.sizeSq } : {}) });
    }
  }
  return patches;
}

/** 図面の電線に変更を当てる（変更のない電線はそのまま） */
export function applyWirePatches(d: Diagram, patches: ReadonlyMap<string, WirePatch>): Diagram {
  if (!patches.size) return d;
  return { ...d, wires: d.wires.map((w) => (patches.has(w.id) ? { ...w, ...patches.get(w.id) } : w)) };
}
