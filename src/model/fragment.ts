/**
 * 図面の断片: 選んだ機器とそのあいだの電線を取り出し、別の場所（同じ図面・別の図面）へ名前がぶつからないように入れる。
 * コピー・貼り付け・複製と、決まった回路（テンプレート）の挿入に使う。画面には依存しない。
 * いずれも元のデータは変えず、新しいオブジェクトを返す。
 */
import type { DeviceDefinition } from '../devices/types';
import { mountedPositions } from './bus';
import { nextDeviceId, nextWireId, sheetsOf, type Diagram, type DiagramDevice, type DiagramWire } from './diagram';

type DefLookup = (type: string) => DeviceDefinition | undefined;

export interface Fragment {
  devices: DiagramDevice[];
  wires: DiagramWire[];
}

const clone = <T>(v: T): T => structuredClone(v);

/** 機器がリンク（同じ名前どうしがつながる記号）か */
const isLink = (lookup: DefLookup, d: DiagramDevice) => !!lookup(d.type)?.netLabel;

/** リンクの名前（netLabel.param のパラメータ） */
function linkName(lookup: DefLookup, d: DiagramDevice): string {
  const def = lookup(d.type);
  return def?.netLabel ? String(d.params?.[def.netLabel.param] ?? '').trim() : '';
}

/**
 * 選んだ機器（ids）と、装着したユニット、そのあいだの電線、選んだ機器につないだリンクを取り出す。
 * 位置は断片の左上を (0,0) にそろえ、sheet は外す。
 * 装着されたユニットだけが選ばれ親が選ばれていないときは、mount を外して単独の機器として取り出す。
 */
export function extractFragment(d: Diagram, ids: string[], lookup: DefLookup): Fragment {
  const byId = new Map(d.devices.map((x) => [x.id, x]));
  const picked = new Set(ids.filter((id) => byId.has(id)));
  // 親が選ばれていれば、装着したユニットも一緒に取り出す
  for (const x of d.devices) if (x.mount && picked.has(x.mount.device)) picked.add(x.id);

  // 選んだ機器に電線でつないだリンクも取り出す（同じ名前でつながりを保つため）
  const chosen = new Set(picked);
  for (const w of d.wires) {
    const a = byId.get(w.from.device);
    const b = byId.get(w.to.device);
    if (!a || !b) continue;
    if (picked.has(a.id) && !picked.has(b.id) && isLink(lookup, b) && !isLink(lookup, a)) chosen.add(b.id);
    if (picked.has(b.id) && !picked.has(a.id) && isLink(lookup, a) && !isLink(lookup, b)) chosen.add(a.id);
  }

  const mounted = mountedPositions(d.devices, lookup);
  // 親が取り出されない装着ユニットは、いまの見た目の位置で単独の機器にする
  const devices = d.devices
    .filter((x) => chosen.has(x.id))
    .map((x) => {
      const detached = !!x.mount && !chosen.has(x.mount.device);
      const { sheet: _sheet, mount, ...rest } = clone(x);
      const pos = detached ? (mounted.get(x.id) ?? { x: x.x, y: x.y }) : { x: x.x, y: x.y };
      return { ...rest, ...pos, ...(mount && !detached ? { mount } : {}) } as DiagramDevice;
    });

  // 左上をそろえる（装着したユニットの位置は親から決まるので数えない）
  const free = devices.filter((x) => !x.mount);
  const ox = free.length ? Math.min(...free.map((x) => x.x)) : 0;
  const oy = free.length ? Math.min(...free.map((x) => x.y)) : 0;
  for (const x of devices) {
    if (x.mount) continue;
    x.x -= ox;
    x.y -= oy;
  }
  const wires = d.wires
    .filter((w) => chosen.has(w.from.device) && chosen.has(w.to.device))
    .map((w) => {
      const c = clone(w);
      if (c.route) c.route = c.route.map((p) => ({ x: p.x - ox, y: p.y - oy }));
      return c;
    });
  return { devices, wires };
}

export interface InsertOptions {
  at: { x: number; y: number };
  sheet?: string;
  lookup: DefLookup;
}

export interface InsertResult {
  diagram: Diagram;
  /** 入れた機器の（付け替えたあとの）ID */
  added: string[];
  /** 元の ID → 新しい ID（付け替えなかった機器も同じ ID で入る） */
  renamed: Map<string, string>;
  /** 元の線番 → 新しい線番（変えたものだけ） */
  renumbered: Map<string, string>;
}

/** ぶつかった線番の新しい候補: 末尾が数字なら増やす（桁はそろえる）、そうでなければ 2, 3, … を足す */
function bumpNumber(no: string, taken: Set<string>): string {
  const m = /^(.*?)(\d+)$/.exec(no);
  if (m) {
    const width = m[2].length;
    for (let n = Number(m[2]) + 1; ; n++) {
      const cand = m[1] + String(n).padStart(width, '0');
      if (!taken.has(cand)) return cand;
    }
  }
  for (let n = 2; ; n++) if (!taken.has(`${no}${n}`)) return `${no}${n}`;
}

/** 断片の機器から名前の接頭辞を決める（機器定義の labelPrefix、なければ元の名前の数字を除いたもの） */
function prefixOf(lookup: DefLookup, x: DiagramDevice): string {
  return lookup(x.type)?.labelPrefix || x.id.replace(/\d+$/, '') || 'D';
}

/**
 * 断片を図面に入れる。機器名・線番が図面にすでにあれば付け替える（リンクの名前と、リンクにつないだ線番は変えない）。
 * 位置は at を足す。sheet を指定したらそのシートに置く（図面にないシートなら最初のシート）。
 */
export function insertFragment(d: Diagram, f: Fragment, options: InsertOptions): InsertResult {
  const { at, lookup } = options;
  const used = new Set(d.devices.map((x) => x.id));
  const inFragment = new Set(f.devices.map((x) => x.id));

  // 機器名: 空いていればそのまま。ぶつかるものは、断片の中のほかの名前とも重ならない空きにする
  const renamed = new Map<string, string>();
  const reserved = new Set([...used, ...inFragment]);
  for (const x of f.devices) {
    if (!used.has(x.id)) {
      renamed.set(x.id, x.id);
      continue;
    }
    const id = nextDeviceId(prefixOf(lookup, x), reserved);
    reserved.add(id);
    renamed.set(x.id, id);
  }
  const rename = (id: string) => renamed.get(id) ?? id;

  const sheetId = options.sheet === undefined ? undefined : sheetsOf(d).some((s) => s.id === options.sheet) ? options.sheet : sheetsOf(d)[0].id;

  const devices: DiagramDevice[] = f.devices.map((x) => {
    const c = clone(x);
    const mountOk = !!c.mount && inFragment.has(c.mount.device);
    const { mount, sheet: _sheet, ...rest } = c;
    return {
      ...rest,
      id: rename(x.id),
      // 装着したユニットの位置は親から決まるのでそのまま
      x: mountOk ? x.x : x.x + at.x,
      y: mountOk ? x.y : x.y + at.y,
      ...(mountOk && mount ? { mount: { ...mount, device: rename(mount.device) } } : {}),
      ...(sheetId !== undefined ? { sheet: sheetId } : {}),
    };
  });

  // 線番: リンクの名前と同じもの・リンクにつないだ電線のものは変えない。ほかで図面とぶつかるものは付け替える
  const linkDevices = new Set(f.devices.filter((x) => isLink(lookup, x)).map((x) => x.id));
  const linkNames = new Set(f.devices.filter((x) => linkDevices.has(x.id)).map((x) => linkName(lookup, x)).filter(Boolean));
  const existing = new Set(d.wires.map((w) => w.wireNo).filter((n): n is string => !!n));
  const taken = new Set([...existing, ...f.wires.map((w) => w.wireNo).filter((n): n is string => !!n)]);
  const renumbered = new Map<string, string>();
  const newNo = (w: DiagramWire): string | undefined => {
    const no = w.wireNo;
    if (!no) return undefined;
    if (linkDevices.has(w.from.device) || linkDevices.has(w.to.device) || linkNames.has(no)) return no;
    if (!existing.has(no)) return no;
    let to = renumbered.get(no);
    if (!to) {
      to = bumpNumber(no, taken);
      taken.add(to);
      renumbered.set(no, to);
    }
    return to;
  };

  const usedWires = new Set(d.wires.map((w) => w.id));
  const wires: DiagramWire[] = f.wires.map((w) => {
    const c = clone(w);
    const id = nextWireId(usedWires);
    usedWires.add(id);
    const wireNo = newNo(w);
    const { wireNo: _no, ...rest } = c;
    return {
      ...rest,
      id,
      from: { ...c.from, device: rename(c.from.device) },
      to: { ...c.to, device: rename(c.to.device) },
      ...(wireNo ? { wireNo } : {}),
      ...(c.route ? { route: c.route.map((p) => ({ x: p.x + at.x, y: p.y + at.y })) } : {}),
    };
  });

  return {
    diagram: { ...d, devices: [...d.devices, ...devices], wires: [...d.wires, ...wires] },
    added: devices.map((x) => x.id),
    renamed,
    renumbered,
  };
}
