/**
 * 図面データの共通の正規化。配線言語のコンパイラ（src/lang/compile.ts）と図面 JSON の読み込み（src/io/source.ts）の両方が使う。
 *
 * 1. 電線の種類を、両端の端子の役割から決める
 *    - コネクタどうし → ケーブル（wireType: 'CABLE'）
 *    - エアのポートどうし → チューブ（normalizeTubes。外径・色を補う）
 *    - 電気の端子どうし → 電線（wireType がケーブル・チューブなら既定の電線にする）
 *    片方の端子が分からない接続、コネクタやエアのポートと電気の端子の接続は変えない（配線チェックが誤りとして指摘する）
 * 2. シートをまたぐ電線を、両端に置いた同じ名前のリンクの組に置き換える（splitCrossSheetWires）
 *
 * map を渡すと、置き換えでできた電線・リンクに、元の電線の位置（ソースの行など）を引き継ぐ。
 */
import { isTubeType } from '../data/tubes';
import { DEFAULT_WIRE, WIRE_COLORS } from '../data/wires';
import { resolveDevice } from '../devices/resolve';
import type { DeviceDefinition, TerminalDef } from '../devices/types';
import { normalizeTubes } from './air';
import { computeBus, effectiveParams } from './bus';
import { CABLE_WIRE_TYPE, type Diagram, type DiagramWire, type TerminalRef } from './diagram';
import { splitCrossSheetWires } from './ops';

type DefLookup = (type: string) => DeviceDefinition | undefined;

/** 電線の種類（両端の端子の役割で決まる） */
export type WireKind = 'wire' | 'cable' | 'tube';

/**
 * 両端の端子の役割から電線の種類を決める。どちらかが分からない、または種類の合わない組み合わせ
 * （コネクタと電気の端子、エアのポートと電気の端子）は undefined
 */
export function wireKindOf(a: Pick<TerminalDef, 'role'> | undefined, b: Pick<TerminalDef, 'role'> | undefined): WireKind | undefined {
  if (!a || !b) return undefined;
  const ca = a.role === 'connector';
  const cb = b.role === 'connector';
  const aa = a.role === 'air';
  const ab = b.role === 'air';
  if (ca && cb) return 'cable';
  if (aa && ab) return 'tube';
  if (ca || cb || aa || ab) return undefined;
  return 'wire';
}

/** 端子の役割を引く関数（装着で決まるパラメータを加えて機器を解決する） */
export function portLookup(d: Diagram, lookup: DefLookup): (r: TerminalRef) => TerminalDef | undefined {
  const bus = computeBus(d.devices, lookup);
  const byId = new Map(d.devices.map((x) => [x.id, x]));
  return (r) => {
    const dev = byId.get(r.device);
    const def = dev && lookup(dev.type);
    if (!def) return undefined;
    const x = resolveDevice(def, effectiveParams(dev, bus));
    return x.terminal(r.terminal) ?? (x.pin(r.terminal) as TerminalDef | undefined);
  };
}

/** 電線の種類を両端の端子の役割にそろえる（チューブは normalizeTubes が扱う） */
export function normalizeWireKinds(d: Diagram, lookup: DefLookup): Diagram {
  const port = portLookup(d, lookup);
  let changed = false;
  const wires = d.wires.map((w): DiagramWire => {
    const kind = wireKindOf(port(w.from), port(w.to));
    if (kind === 'cable') {
      if (w.wireType === CABLE_WIRE_TYPE) return w;
      changed = true;
      const { tubeOD: _o, fromTermination: _f, toTermination: _t, ...rest } = w;
      return { ...rest, wireType: CABLE_WIRE_TYPE, color: 'black', sizeSq: 0 };
    }
    if (kind === 'wire') {
      const badType = w.wireType === CABLE_WIRE_TYPE || isTubeType(w.wireType);
      const badColor = !WIRE_COLORS.some((c) => c.id === w.color);
      const badSize = !(w.sizeSq > 0);
      if (!badType && !badColor && !badSize && w.tubeOD === undefined && w.cable === undefined) return w;
      changed = true;
      const { tubeOD: _o, cable: _c, ...rest } = w;
      return {
        ...rest,
        wireType: badType ? DEFAULT_WIRE.wireType : w.wireType,
        color: badColor ? DEFAULT_WIRE.color : w.color,
        sizeSq: badSize ? DEFAULT_WIRE.sizeSq : w.sizeSq,
      };
    }
    return w;
  });
  return changed ? { ...d, wires } : d;
}

/** 電線 ID・機器名 → 位置（ソースの行など）。正規化で電線・リンクが置き換わったとき、元の位置を引き継ぐ */
export interface PlaceMap<T> {
  devices: Map<string, T>;
  wires: Map<string, T>;
}

/** 電線の種類をそろえ、シートをまたぐ電線をリンクの組に置き換える。同じ端子と同じリンクを結ぶ、属性も同じ電線の重なりは 1 本にする */
export function normalizeDiagram<T>(d: Diagram, lookup: DefLookup, map?: PlaceMap<T>): Diagram {
  let out = normalizeTubes(d, lookup);
  out = normalizeWireKinds(out, lookup);
  return mergeLinkWires(splitCrossSheets(out, lookup, map), lookup);
}

/**
 * 同じ端子と同じリンクを結ぶ、属性も同じ電線の重なりを 1 本にする（先に書かれたものを残す）。
 * 以前の版で保存した図面には、シートをまたぐ電線をリンクに置き換えたとき、同じ端子から出る電線の数だけ重なってできたものが残っている。
 * 「この端子はこのリンクにつながる」の意味は 1 本で足りる（配線言語で書き出すときも 1 本になる）
 */
export function mergeLinkWires(d: Diagram, lookup: DefLookup): Diagram {
  const links = new Set(d.devices.filter((x) => lookup(x.type)?.netLabel).map((x) => x.id));
  if (!links.size) return d;
  const seen = new Set<string>();
  const wires = d.wires.filter((w) => {
    if (!links.has(w.from.device) && !links.has(w.to.device)) return true;
    const ends = [refKey(w.from), refKey(w.to)].sort();
    const k = JSON.stringify([...ends, w.wireNo ?? '', w.wireType, w.sizeSq, w.color, w.tubeOD ?? '', w.cable ?? '', w.fromTermination ?? '', w.toTermination ?? '']);
    return !seen.has(k) && !!seen.add(k);
  });
  return wires.length === d.wires.length ? d : { ...d, wires };
}

const refKey = (r: TerminalRef) => `${r.device}\u0000${r.terminal}`;
const sameWire = (a: DiagramWire, b: DiagramWire) => refKey(a.from) === refKey(b.from) && refKey(a.to) === refKey(b.to);

/**
 * シートをまたぐ電線をリンクの組に置き換え、置き換えでできた電線・リンクにも元の電線の位置と端末処理を引き継ぐ
 * （チェックの指摘をソースの行に戻せるようにする）。
 *
 * 置き換えでできる電線は「元の電線の端子（from）— リンク」。元の電線 1 本につき、両端に 1 本ずつできる。
 * どの元の電線からできたかは、端子・属性（線番・種類・太さ・色）と、同じ名前のリンクの相手側の端子で見分ける
 * （同じ端子からシートをまたぐ電線が何本も出ているとき、それぞれの行に戻すため）。
 */
function splitCrossSheets<T>(d: Diagram, lookup: DefLookup, map: PlaceMap<T> | undefined): Diagram {
  const out = splitCrossSheetWires(d, lookup);
  if (out === d) return d;
  const before = new Map(d.wires.map((w) => [w.id, w]));
  const after = new Map(out.wires.map((w) => [w.id, w]));
  const oldDevices = new Set(d.devices.map((x) => x.id));
  const isNew = (w: DiagramWire) => !before.has(w.id) || !sameWire(before.get(w.id)!, w);
  const removed = d.wires.filter((w) => !after.has(w.id) || !sameWire(w, after.get(w.id)!));
  // 置き換えでできた電線は、なくなった電線の ID を使い回すことがある。元の位置は先に控えておく
  const places = new Map(removed.map((r) => [r.id, map?.wires.get(r.id)]));
  if (map) for (const r of removed) map.wires.delete(r.id);

  const devices = new Map(out.devices.map((x) => [x.id, x]));
  const linkKeyOf = (w: DiagramWire) => {
    const link = devices.get(w.to.device);
    const label = link && lookup(link.type)?.netLabel;
    return link && label ? `${link.type}\u0000${String(link.params?.[label.param] ?? '')}` : '';
  };
  const created = out.wires.filter(isNew);
  /** リンクの名前 → その名前のリンクにつないだ、置き換えでできた電線の端子 */
  const endsByLink = new Map<string, Set<string>>();
  for (const w of created) {
    const k = linkKeyOf(w);
    if (!endsByLink.has(k)) endsByLink.set(k, new Set());
    endsByLink.get(k)!.add(refKey(w.from));
  }
  const sameAttrs = (a: DiagramWire, b: DiagramWire) => (a.wireNo ?? '') === (b.wireNo ?? '') && a.wireType === b.wireType && a.sizeSq === b.sizeSq && a.color === b.color;
  /** 元の電線ごとの、対応づけ済みの端子 */
  const usedEnds = new Map<string, Set<string>>();
  const fixed = new Map<string, DiagramWire>();
  for (const w of created) {
    const end = refKey(w.from);
    const partners = endsByLink.get(linkKeyOf(w)) ?? new Set<string>();
    const other = (r: DiagramWire) => (refKey(r.from) === end ? refKey(r.to) : refKey(r.from));
    const candidates = removed.filter((r) => (refKey(r.from) === end || refKey(r.to) === end) && !usedEnds.get(r.id)?.has(end));
    const src =
      candidates.find((r) => sameAttrs(r, w) && partners.has(other(r))) ?? candidates.find((r) => sameAttrs(r, w)) ?? candidates.find((r) => partners.has(other(r))) ?? candidates[0];
    if (!src) continue;
    if (!usedEnds.has(src.id)) usedEnds.set(src.id, new Set());
    usedEnds.get(src.id)!.add(end);
    const place = places.get(src.id);
    if (map && place !== undefined) {
      map.wires.set(w.id, place);
      for (const r of [w.from, w.to]) if (!oldDevices.has(r.device) && !map.devices.has(r.device)) map.devices.set(r.device, place);
    }
    // 元の電線の、この端子の側の端末処理を引き継ぐ（置き換えでは引き継がれないため）
    const termination = refKey(src.from) === end ? src.fromTermination : src.toTermination;
    if (termination) fixed.set(w.id, { ...w, fromTermination: termination });
  }
  return fixed.size ? { ...out, wires: out.wires.map((w) => fixed.get(w.id) ?? w) } : out;
}
