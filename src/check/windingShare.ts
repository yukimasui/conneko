/**
 * 6 本出しの電動機（スターデルタ始動）へ行く回路の途中（電磁接触器の極・サーマルリレーの素子・ブレーカーの極）に流れる電流の種類を決める。
 *
 * デルタ結線では、1 つの相から 2 つの巻線へ分かれる。分かれる前を通るのは線電流（定格電流）、分かれたあとを通るのは巻線の電流（定格電流の 1/√3）。
 * そこで、その経路を外したときに、負荷側の端子から（主回路の導通だけをたどって）届く巻線の端の数で決める:
 * - 巻線の端 1 つだけ: 巻線の電流（winding）
 * - 巻線の端 2 つ以上: 線電流（line）
 * - スター用の電磁接触器（主接点の片側を極どうしで短絡したもの）の極: スター結線の電流（star。選定の目安は定格電流の 1/3）
 *
 * たどるのは、電線・ケーブル・常時導通の内部経路（端子台・ブレーカー・サーマルリレーの素子）と、主回路の接点（閉じているとみなす）。
 * 向きのある経路は、電源側から負荷側へだけ進む。
 * スター用の電磁接触器は、デルタで運転している間は開いているので通らない。電動機の巻線そのものも通らない。
 * 短絡片で結線を決めた電動機（同じ線に巻線の端が 2 つ以上ある）は、どこも線電流。
 */
import { windingsOf } from './logic';
import { key, type Model, type SwitchLink } from './model';

export type WindingShare = 'line' | 'winding' | 'star';

/** 電流の種類ごとの、定格電流に掛ける値 */
export const SHARE_FACTOR: Record<WindingShare, number> = { line: 1, winding: 1 / Math.sqrt(3), star: 1 / 3 };

export interface WindingShares {
  /** 6 本出しの電動機（機器 ID） */
  motors: string[];
  /** スター用の電磁接触器（主接点の片側を極どうしで短絡してある）か */
  isStar(device: string): boolean;
  /**
   * 経路 cut（端子キーの組）を外したとき、端子 side の側へ流れる、電動機 motor の電流の種類。
   * side の側から motor の巻線の端に届かなければ undefined。経路を外しても電源に届く（並列の経路がある）ときは線電流
   */
  shareOf(cut: { a: string; b: string }, side: string, motor: string): WindingShare | undefined;
  /** 外した経路のどちらの側が負荷側か分からないとき（向きのない経路）: 電源に届かない側で求める。両側とも届く・届かないときは、線電流（巻線の端に届く側があれば） */
  shareOfEither(cut: { a: string; b: string }, motor: string): WindingShare | undefined;
}

const cache = new WeakMap<Model, WindingShares>();

export function windingShares(m: Model): WindingShares {
  const hit = cache.get(m);
  if (hit) return hit;

  const role = (k: string) => m.terminals.get(k)?.terminal.role;
  /** 主回路の接点（電源側・負荷側の端子をつなぐ開閉する経路） */
  const isMain = (s: SwitchLink) => ['line', 'load'].includes(role(s.a) ?? '') && ['line', 'load'].includes(role(s.b) ?? '');
  const mains = new Map<string, SwitchLink[]>();
  for (const s of m.switchLinks) if (isMain(s)) mains.set(s.device, [...(mains.get(s.device) ?? []), s]);
  const star = new Set<string>();
  for (const [device, links] of mains) {
    if (links.length < 2) continue;
    if ([(x: SwitchLink) => x.a, (x: SwitchLink) => x.b].some((end) => new Set(links.map((x) => m.fixed.find(end(x)))).size === 1)) star.add(device);
  }

  /** 巻線の端（端子キー）→ 電動機と巻線の番号 */
  const ends = new Map<string, { motor: string; winding: number }>();
  /** 短絡片で結線を決めた電動機 */
  const jumpered = new Set<string>();
  const motors: string[] = [];
  for (const { device, def } of m.devices.values()) {
    const windings = windingsOf(def);
    if (!windings.length) continue;
    motors.push(device.id);
    const keys = windings.flat().map((t) => key(device.id, t));
    if (new Set(keys.map((k) => m.fixed.find(k))).size < keys.length) jumpered.add(device.id);
    windings.forEach((w, i) => w.forEach((t) => ends.set(key(device.id, t), { motor: device.id, winding: i })));
  }

  // 主回路の導通（端子キー → 進める先）。向きのある経路（ブレーカー・サーマルリレーの素子・電磁接触器の主接点）は、電源側から負荷側へだけ進む
  // （正逆転の 2 台の電磁接触器を通って、電源側の母線へ回り込まないように）
  const adj = new Map<string, string[]>();
  const add = (a: string, b: string, directed = false) => {
    adj.set(a, [...(adj.get(a) ?? []), b]);
    if (!directed) adj.set(b, [...(adj.get(b) ?? []), a]);
  };
  if (motors.length) {
    for (const w of m.wires) add(key(w.from.device, w.from.terminal), key(w.to.device, w.to.terminal));
    for (const [a, b] of m.cablePairs) add(a, b);
    const internal = new Set<string>();
    for (const { device, r } of m.devices.values()) {
      for (const l of r.links) {
        const [a, b] = [key(device.id, l.from), key(device.id, l.to)];
        internal.add(`${a}|${b}`);
        if (!l.switch) add(a, b, !!l.directed);
      }
    }
    // 同じ名前のリンク・装着（バス）による導通
    for (const [a, b] of m.fixedLinks) if (!internal.has(`${a}|${b}`)) add(a, b);
    for (const [device, links] of mains) if (!star.has(device)) for (const x of links) add(x.a, x.b, !!x.link.directed);
  }

  const reach = (cut: { a: string; b: string }, side: string, motor: string) => {
    const seen = new Set([side]);
    const queue = [side];
    const found = new Set<string>();
    let supply = false;
    for (let i = 0; i < queue.length; i++) {
      const k = queue[i];
      const e = ends.get(k);
      if (e?.motor === motor) found.add(k);
      const s = m.supplies.get(k);
      if (s && s.conductor !== 'PE') supply = true;
      for (const n of adj.get(k) ?? []) {
        if ((k === cut.a && n === cut.b) || (k === cut.b && n === cut.a) || seen.has(n)) continue;
        seen.add(n);
        queue.push(n);
      }
    }
    return { ends: found.size, supply };
  };

  const decide = (r: { ends: number; supply: boolean }, motor: string): WindingShare | undefined => {
    if (!r.ends) return undefined;
    return jumpered.has(motor) || r.supply || r.ends > 1 ? 'line' : 'winding';
  };

  const out: WindingShares = {
    motors,
    isStar: (device) => star.has(device),
    shareOf: (cut, side, motor) => decide(reach(cut, side, motor), motor),
    shareOfEither: (cut, motor) => {
      const sides = [reach(cut, cut.a, motor), reach(cut, cut.b, motor)];
      const down = sides.filter((r) => !r.supply);
      if (down.length === 1) return decide(down[0], motor);
      return sides.some((r) => r.ends) ? 'line' : undefined;
    },
  };
  cache.set(m, out);
  return out;
}
