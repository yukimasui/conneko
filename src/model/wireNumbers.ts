/**
 * 線番の自動付け。同じ 1 本の線（同じ電位の接続点）には同じ線番を付け、機器（ブレーカー・接点・コイル・電源など）を通ると線番が変わる。
 *
 * 「同じ 1 本の線」は、次のつながりをたどった範囲:
 * - 同じ端子につないだ電線、電線の両端
 * - 同じ名前のリンクどうし
 * - ケーブルでつないだコネクタのピンどうし（変換ケーブルの対応も含む）
 * - 端子台（分類 terminal）の中で常時導通する端子・ピン
 * check/model.ts の fixed はブレーカーの極など機器の中の導通も含むので使わず、buildModel が求めた電線・ケーブル・リンクの組だけを使う。
 */
import { buildModel, key, UnionFind } from '../check/model';
import type { DeviceDefinition } from '../devices/types';
import { mountedPositions } from './bus';
import { isTube, sheetsOf, sheetOf, CABLE_WIRE_TYPE, type Diagram, type DiagramWire } from './diagram';
import { ioHosts, ioSystem } from './io';

type DefLookup = (type: string) => DeviceDefinition | undefined;

export interface NumberingResult {
  diagram: Diagram;
  /** 同じ線のほかの電線から線番を写した本数 */
  propagated: number;
  /** 新しく線番を付けた本数 */
  assigned: number;
  /** 同じ線に違う線番が付いていて、手を付けなかった組 */
  conflicts: { wires: string[]; numbers: string[] }[];
}

export interface NumberingOptions {
  /** 新しい番号の頭に付ける文字（既定は空） */
  prefix?: string;
  /** 線番のない線に新しい番号を付けるか（既定 true。false なら写すだけ） */
  assignNew?: boolean;
}

const noop = () => {};
const noOf = (w: DiagramWire) => (w.wireNo ?? '').trim();

export function numberWires(d: Diagram, lookup: DefLookup, options: NumberingOptions = {}): NumberingResult {
  const prefix = options.prefix ?? '';
  const assignNew = options.assignNew ?? true;
  const m = buildModel(d, lookup, noop);

  // 同じ線: 電線・ケーブルのピン・リンク・端子台の中の導通だけでつなぐ
  const uf = new UnionFind();
  for (const w of m.wires) uf.union(key(w.from.device, w.from.terminal), key(w.to.device, w.to.terminal));
  for (const [a, b] of m.cablePairs) uf.union(a, b);
  for (const [a, b] of m.labelLinks) uf.union(a, b);
  for (const { device, def, r } of m.devices.values()) {
    if (def.category !== 'terminal') continue;
    for (const l of r.links) if (!l.switch && !l.directed) uf.union(key(device.id, l.from), key(device.id, l.to));
  }
  const netOf = (w: DiagramWire) => uf.find(key(w.from.device, w.from.terminal));

  // 電線だけ（ケーブルとチューブは m.wires に入っていないが、念のため除く）
  const targets = m.wires.filter((w) => w.wireType !== CABLE_WIRE_TYPE && !isTube(w));
  const nets = new Map<string, DiagramWire[]>();
  for (const w of targets) nets.set(netOf(w), [...(nets.get(netOf(w)) ?? []), w]);

  // 付ける順: シートの順 → 機器の位置（上から下、左から右）。電線は両端の機器のうち先の位置で並べる
  const sheetIndex = new Map(sheetsOf(d).map((s, i) => [s.id, i]));
  const mounted = mountedPositions(d.devices, lookup);
  const devById = new Map(d.devices.map((x) => [x.id, x]));
  const posOf = (id: string) => {
    const dev = devById.get(id);
    if (!dev) return { sheet: 0, x: 0, y: 0 };
    const p = mounted.get(id) ?? dev;
    return { sheet: sheetIndex.get(sheetOf(d, dev)) ?? 0, x: p.x, y: p.y };
  };
  const wireKey = (w: DiagramWire) => {
    const [a, b] = [posOf(w.from.device), posOf(w.to.device)];
    const first = a.sheet - b.sheet || a.y - b.y || a.x - b.x;
    return first <= 0 ? a : b;
  };
  const wireOrder = new Map(
    [...targets]
      .sort((p, q) => {
        const [a, b] = [wireKey(p), wireKey(q)];
        return a.sheet - b.sheet || a.y - b.y || a.x - b.x || p.id.localeCompare(q.id, 'en', { numeric: true });
      })
      .map((w, i) => [w.id, i]),
  );
  const orderedNets = [...nets.entries()]
    .map(([root, ws]) => ({ root, ws: [...ws].sort((p, q) => wireOrder.get(p.id)! - wireOrder.get(q.id)!) }))
    .sort((p, q) => wireOrder.get(p.ws[0].id)! - wireOrder.get(q.ws[0].id)!);

  // 線ごとの現状の線番
  const numbersOf = (ws: DiagramWire[]) => [...new Set(ws.map(noOf).filter(Boolean))];

  // 使われている番号（図面全体。ケーブル・チューブの線番も含む）
  const used = new Set(d.wires.map(noOf).filter(Boolean));

  // リンクの名前（線ごと）と、PLC の入出力番号（線ごと）
  const linkNamesOf = new Map<string, string[]>();
  for (const { device, def, r } of m.devices.values()) {
    if (!def.netLabel) continue;
    const name = String(r.params[def.netLabel.param] ?? '').trim();
    if (!name) continue;
    const root = uf.find(key(device.id, def.netLabel.terminal));
    linkNamesOf.set(root, [...(linkNamesOf.get(root) ?? []), name]);
  }
  const ioOf = new Map<string, Set<string>>();
  for (const host of ioHosts(d, lookup)) {
    for (const unit of ioSystem(d, host, lookup)?.units ?? []) {
      for (const p of unit.points) {
        const root = uf.find(key(p.device, p.terminal));
        const set = ioOf.get(root) ?? new Set<string>();
        set.add(`${p.device}:${p.terminal}|${p.address}`);
        ioOf.set(root, set);
      }
    }
  }

  const conflicts: NumberingResult['conflicts'] = [];
  const next = new Map<string, string>();
  let propagated = 0;
  let assigned = 0;
  let nextN = 1;
  const fresh = () => {
    while (used.has(`${prefix}${nextN}`)) nextN++;
    return `${prefix}${nextN}`;
  };

  for (const { root, ws } of orderedNets) {
    const numbers = numbersOf(ws);
    if (numbers.length > 1) {
      conflicts.push({ wires: ws.map((w) => w.id), numbers });
      continue;
    }
    if (numbers.length === 1) {
      for (const w of ws) {
        if (noOf(w) === numbers[0]) continue;
        next.set(w.id, numbers[0]);
        propagated++;
      }
      continue;
    }
    if (!assignNew) continue;
    // (a) リンクの名前 (b) 入出力点 1 つだけならその番号 (c) 空いている最小の番号。ほかの線と同じ番号にならないものだけ使う
    const names = linkNamesOf.get(root) ?? [];
    const points = [...(ioOf.get(root) ?? [])];
    const cands = [...names.slice(0, 1), ...(points.length === 1 ? [points[0].split('|')[1]] : [])].map((s) => s.trim()).filter(Boolean);
    const no = cands.find((c) => !used.has(c)) ?? fresh();
    used.add(no);
    for (const w of ws) next.set(w.id, no);
    assigned += ws.length;
  }

  if (!next.size) return { diagram: d, propagated, assigned, conflicts };
  return {
    diagram: { ...d, wires: d.wires.map((w) => (next.has(w.id) ? { ...w, wireNo: next.get(w.id)! } : w)) },
    propagated,
    assigned,
    conflicts,
  };
}
