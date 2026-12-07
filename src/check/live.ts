/**
 * 接点の開閉の状態から、どの線に電源が来ているかを求める（操作回路のチェックと、動かして確かめる機能が使う）。
 * 電線・常時導通の経路（m.fixed）をひとまとまりとし、閉じている接点・出力でまとまりをつなぐ。
 */
import { key, UnionFind, type Model, type Supply, type SwitchLink } from './model';

export interface LiveState {
  uf: UnionFind;
  /** 電源につながっているグループ（uf の代表） */
  live: Set<string>;
}

export function liveStates(m: Model) {
  const root = (k: string) => m.fixed.find(k);
  /** 受電端子（コイル・電源入力） */
  const inputsOf = (id: string) => {
    const d = m.devices.get(id);
    if (!d) return [];
    return d.r.terminals.filter((t) => t.role === 'input' && (m.terminals.get(key(id, t.id))?.accepts.length ?? 0) > 0).map((t) => key(id, t.id));
  };

  // 電源出力を、元の電源（受電端子のない機器）と、電源装置（受電端子のある機器）に分ける
  const origin: string[] = [];
  const derived = new Map<string, Supply[]>();
  for (const [k, s] of m.supplies) {
    if (s.conductor === 'PE') continue;
    if (inputsOf(s.device).length) derived.set(s.device, [...(derived.get(s.device) ?? []), s]);
    else origin.push(k);
  }

  /** closed の接点を閉じた状態。off の機器の OSSD 出力は止まっているとみなす */
  const stateOf = (closed: (s: SwitchLink) => boolean, off?: Set<string>): LiveState => {
    const uf = new UnionFind();
    for (const s of m.switchLinks) if (closed(s)) uf.union(root(s.a), root(s.b));
    const group = (k: string) => uf.find(root(k));
    const live = new Set(origin.map(group));
    const pending = new Map(derived);
    for (let changed = true; changed; ) {
      changed = false;
      for (const [device, supplies] of pending) {
        const inputs = inputsOf(device);
        if (inputs.filter((k) => live.has(group(k))).length < Math.min(2, inputs.length)) continue;
        for (const s of supplies) if (!(off?.has(device) && s.kind === 'ossd')) live.add(group(s.terminal));
        pending.delete(device);
        changed = true;
      }
    }
    return { uf, live };
  };

  return { inputsOf, stateOf };
}
