/**
 * 接点・出力の開閉で起きる短絡の検査。
 *
 * 次の状態ごとに同電位グループを作り直し、電源出力どうしの矛盾（短絡・混触・地絡など）を探す。
 * - 通常時: すべての b 接点が閉、a 接点と出力が開
 * - 機器ごとの動作時: その機器の a 接点・出力が閉、b 接点が開（ほかの機器は通常時のまま）
 *   セレクタスイッチの位置で閉じる a 接点（positions）は、位置ごとに閉じる（別の位置の接点が同時に閉じたとはみなさない）
 *   ただし、機器の外のもので開く b 接点（safetyContact。ティーチングボックスの非常停止接点など）は閉じたまま
 *
 * 1 台ずつ動作させるので、正逆転のように 2 台が同時に動作しないことを前提にした回路は誤検出しない。
 * 常時の状態ですでに見つかった矛盾は重ねて報告しない。
 */
import { classifySupplies, terminalName, UnionFind, type Model, type Push, type SwitchLink } from './model';

export function checkSwitchStates(m: Model, push: Push, conflictRoots: Set<string>) {
  if (!m.switchLinks.length || m.supplies.size < 2) return;
  const supplyKeys = [...m.supplies.keys()];
  // 常時の状態で矛盾しているグループに属する電源出力は対象外
  const skip = new Set(supplyKeys.filter((k) => conflictRoots.has(m.fixed.find(k))));
  const reported = new Set<string>();
  const name = (k: string) => terminalName(m, k);

  /** closed の経路を閉じた状態で、only の経路を含むグループ（null なら全部）の矛盾を報告する */
  const evaluate = (closed: SwitchLink[], only: SwitchLink[] | null, describe: string, devices: string[]) => {
    // 常時導通の範囲（fixed）の代表どうしをつなげば十分
    const uf = new UnionFind();
    for (const s of closed) uf.union(m.fixed.find(s.a), m.fixed.find(s.b));
    const target = only && new Set(only.map((s) => uf.find(m.fixed.find(s.a))));
    const groups = new Map<string, string[]>();
    for (const k of supplyKeys) {
      const g = uf.find(m.fixed.find(k));
      groups.set(g, [...(groups.get(g) ?? []), k]);
    }
    for (const [g, keys] of groups) {
      if (keys.length < 2 || keys.some((k) => skip.has(k)) || (target && !target.has(g))) continue;
      // 常時の状態で同じグループなら（矛盾なしと判定済み）対象外
      if (new Set(keys.map((k) => m.fixed.find(k))).size < 2) continue;
      const c = classifySupplies(
        keys.map((k) => m.supplies.get(k)!),
        name,
      );
      if (c.kind !== 'conflict') continue;
      const signature = [...keys].sort().join('|');
      if (reported.has(signature)) continue;
      reported.add(signature);
      push({
        severity: 'error',
        rule: c.rule,
        message: `${describe}${c.message}`,
        devices: [...new Set([...devices, ...c.devices])],
        wires: [],
        key: `state:${c.rule}:${signature}`,
      });
    }
  };

  const nc = m.switchLinks.filter((s) => s.link.switch === 'NC');
  evaluate(nc, null, '通常時（b 接点が閉じた状態）に', []);

  // 動作の単位: 機器ごと。機器の中に別々に動く負荷（リレーターミナルのリレーなど。link.actor）があれば、その負荷ごと。
  // セレクタスイッチの位置で閉じる接点（link.positions）は、位置ごと
  const byActor = new Map<string, SwitchLink[]>();
  const addTo = (k: string, s: SwitchLink) => byActor.set(k, [...(byActor.get(k) ?? []), s]);
  for (const s of m.switchLinks) {
    if (s.link.positions) for (const p of s.link.positions) addTo(`${s.device}\u0000${s.link.actor ?? ''}\u0000${p}`, s);
    else addTo(`${s.device}\u0000${s.link.actor ?? ''}\u0000`, s);
  }
  for (const [k, links] of byActor) {
    const [device, actor, position] = k.split('\u0000');
    const active = links.filter((s) => s.link.switch !== 'NC');
    if (!active.length) continue;
    // 動作したときに開く b 接点は、同じ単位のものだけ（ほかの単位の b 接点は閉じたまま）
    const inUnit = (s: SwitchLink) =>
      s.device === device && (s.link.actor ?? '') === actor && !s.link.safetyContact && (position ? !!s.link.positions?.includes(position) : !s.link.positions);
    const what = active.every((s) => s.link.switch === 'output') ? '出力が ON になる' : '動作する';
    const who = actor ? `${device} の ${actorLabel(m, device, actor)}` : device;
    const describe = position ? `${device} を位置 ${position} にすると` : `${who} が${what}と`;
    evaluate([...nc.filter((s) => !inUnit(s)), ...active], active, describe, [device]);
  }
}

/** 機器の中の負荷の表示名（internalLoads の label。なければ id） */
function actorLabel(m: Model, device: string, actor: string): string {
  const d = m.devices.get(device);
  if (!d) return actor;
  const loads = typeof d.def.internalLoads === 'function' ? d.def.internalLoads(d.r.params) : (d.def.internalLoads ?? []);
  return loads.find((l) => l.id === actor)?.label ?? actor;
}

/**
 * インタロックの検査（電磁接触器の同時投入）。
 *
 * 2 台の電磁接触器の主接点が同時に閉じると電源どうしが短絡する回路（正逆転、スター・デルタなど）で、
 * 片方が動作していても、もう片方のコイルに電圧がかかりうる配線を知らせる（相手の b 接点が、コイルの回路に直列に入っていない）。
 *
 * コイルに電圧がかかりうるかは、いちばん緩い条件で調べる: 動作中の接触器の b 接点だけを開き、押しボタン・リレー・PLC の出力など、
 * ほかの接点はすべて閉じたとみなす（主接点は、動作中の 1 台のほかは開いたまま。閉じると、調べたい短絡そのもので電位がまとまってしまう）。
 * サーマルリレーの接点のように、コイルではないもので動く接点（link.actor）は、相手が動作しても開かないのでインタロックにならない。
 */
export function checkInterlocks(m: Model, push: Push, conflictRoots: Set<string>) {
  if (m.supplies.size < 2) return;
  const role = (k: string) => m.terminals.get(k)?.terminal.role;
  /** 機器そのもの（コイル）で動く接点 */
  const own = (s: SwitchLink) => !s.link.actor && !s.link.positions && !s.link.safetyContact;
  const isMain = (s: SwitchLink) => s.link.switch === 'NO' && own(s) && (role(s.a) === 'line' || role(s.a) === 'load');
  const mains = new Map<string, SwitchLink[]>();
  for (const s of m.switchLinks) {
    if (!isMain(s) || m.devices.get(s.device)?.def.category !== 'contactor') continue;
    mains.set(s.device, [...(mains.get(s.device) ?? []), s]);
  }
  if (mains.size < 2) return;

  const supplyKeys = [...m.supplies.keys()].filter((k) => !conflictRoots.has(m.fixed.find(k)));
  const name = (k: string) => terminalName(m, k);
  /** devices が動作した状態（a 接点が閉、b 接点が開。ほかは通常時）で、矛盾する電源出力の組 */
  const conflicts = (devices: string[]) => {
    const uf = new UnionFind();
    const acting = (s: SwitchLink) => devices.includes(s.device) && own(s);
    for (const s of m.switchLinks) {
      if (acting(s) ? s.link.switch === 'NO' : s.link.switch === 'NC') uf.union(m.fixed.find(s.a), m.fixed.find(s.b));
    }
    const groups = new Map<string, string[]>();
    for (const k of supplyKeys) {
      const g = uf.find(m.fixed.find(k));
      groups.set(g, [...(groups.get(g) ?? []), k]);
    }
    const out: string[] = [];
    for (const keys of groups.values()) {
      if (keys.length < 2 || new Set(keys.map((k) => m.fixed.find(k))).size < 2) continue;
      const c = classifySupplies(
        keys.map((k) => m.supplies.get(k)!),
        name,
      );
      if (c.kind === 'conflict') out.push(c.message);
    }
    return out;
  };
  if (conflicts([]).length) return; // 通常時にすでに矛盾している（別の指摘が出る）

  /** コイル（受電端子） */
  const coilOf = (device: string) => [...m.terminals].filter(([, i]) => i.device.id === device && i.terminal.role === 'input' && i.accepts.length).map(([k]) => k);
  /** on が動作中で、ほかの接点をすべて閉じたとき、target のコイルの 2 つの端子に別々の電源が来るか */
  const energizable = (on: string, target: string) => {
    const uf = new UnionFind();
    for (const s of m.switchLinks) {
      if (s.device === on && own(s) && s.link.switch === 'NC') continue;
      if (isMain(s) && s.device !== on) continue;
      uf.union(m.fixed.find(s.a), m.fixed.find(s.b));
    }
    const live = new Set([...m.supplies].filter(([, s]) => s.conductor !== 'PE').map(([k]) => uf.find(m.fixed.find(k))));
    const groups = new Set(
      coilOf(target)
        .map((k) => uf.find(m.fixed.find(k)))
        .filter((g) => live.has(g)),
    );
    return groups.size >= 2;
  };

  const rootsOf = (device: string) => new Set(mains.get(device)!.flatMap((s) => [m.fixed.find(s.a), m.fixed.find(s.b)]));
  const ids = [...mains.keys()];
  const alone = new Map(ids.map((id) => [id, conflicts([id])]));
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const [a, b] = [ids[i], ids[j]];
      // 1 台だけで矛盾する接触器は、その指摘が先（checkSwitchStates）
      if (alone.get(a)!.length || alone.get(b)!.length) continue;
      const ra = rootsOf(a);
      if (![...rootsOf(b)].some((r) => ra.has(r))) continue;
      const both = conflicts([a, b]);
      if (!both.length) continue;
      const open = [energizable(a, b) && b, energizable(b, a) && a].filter(Boolean) as string[];
      if (!open.length) continue;
      const which = open.length === 2 ? `${a}・${b} のどちらのコイルの回路にも、相手の b 接点が入っていません` : `${open[0]} のコイルの回路に、${open[0] === a ? b : a} の b 接点が入っていません`;
      const what = both[0].startsWith('短絡: ') ? `短絡します（${both[0].slice('短絡: '.length)}）` : `電源どうしがつながります（${both[0]}）`;
      push({
        severity: 'warning',
        rule: 'interlock-missing',
        message: `インタロックがありません: ${a} と ${b} が同時に動作すると${what}。${which}（相手の補助 b 接点を、コイルの回路に直列に入れます。サーマルリレーの接点はインタロックになりません）`,
        devices: [a, b],
        wires: [],
        key: `interlock-missing:${a}:${b}`,
      });
    }
  }

  // 3 台が同時に入ったときにだけ短絡する組（スターデルタ始動の、主・スター用・デルタ用）。
  // 2 台ずつでは短絡しないので、上の検査には出ない。3 台のうちのどの 2 台にも、互いの b 接点（インタロック）がなければ知らせる
  if (ids.length < 3 || ids.length > 24) return;
  const sound = ids.filter((id) => !alone.get(id)!.length);
  const pairShort = new Map<string, boolean>();
  const shortTogether = (a: string, b: string) => {
    const k = `${a}\u0000${b}`;
    if (!pairShort.has(k)) pairShort.set(k, conflicts([a, b]).length > 0);
    return pairShort.get(k)!;
  };
  /** 主接点の片側を、極どうしで短絡してある（スター結線の中性点を作る接触器） */
  const isStar = (id: string) => {
    const links = mains.get(id)!;
    return links.length >= 2 && [(s: SwitchLink) => s.a, (s: SwitchLink) => s.b].some((end) => new Set(links.map((s) => m.fixed.find(end(s)))).size === 1);
  };
  const told = new Set<string>();
  for (let i = 0; i < sound.length; i++) {
    for (let j = i + 1; j < sound.length; j++) {
      for (let k = j + 1; k < sound.length; k++) {
        const three = [sound[i], sound[j], sound[k]];
        const roots = three.map(rootsOf);
        // 主回路でつながっている 3 台だけ（どの 1 台も、ほかの 2 台のどちらかと同じ線につながる）
        if (!roots.every((r, x) => roots.some((q, y) => x !== y && [...q].some((n) => r.has(n))))) continue;
        if (shortTogether(three[0], three[1]) || shortTogether(three[0], three[2]) || shortTogether(three[1], three[2])) continue;
        const all = conflicts(three);
        if (!all.length) continue;
        const pairs: [string, string][] = [
          [three[0], three[1]],
          [three[0], three[2]],
          [three[1], three[2]],
        ];
        if (pairs.some(([a, b]) => !energizable(a, b) && !energizable(b, a))) continue;
        // インタロックを入れる 2 台: スター用の接触器と、その相手（スター用と同じ線に主接点をつないだもの）。なければ、同じ線につながる最初の 2 台
        const star = three.find(isStar);
        const mate = star && three.find((x) => x !== star && [...rootsOf(x)].some((n) => rootsOf(star).has(n)));
        const [a, b] = star && mate ? [star, mate] : pairs.find(([x, y]) => [...rootsOf(y)].some((n) => rootsOf(x).has(n)))!;
        const rest = three.find((x) => x !== a && x !== b)!;
        const key = `interlock-missing:${[a, b].sort().join(':')}`;
        if (told.has(key)) continue;
        told.add(key);
        const what = all[0].startsWith('短絡: ') ? `短絡します（${all[0].slice('短絡: '.length)}）` : `電源どうしがつながります（${all[0]}）`;
        push({
          severity: 'warning',
          rule: 'interlock-missing',
          message: `インタロックがありません: ${rest} が入っているときに、${a} と ${b} が同時に動作すると${what}。${a}・${b} のコイルの回路に、互いの補助 b 接点を直列に入れます${star ? '（スターデルタ始動では、スター用とデルタ用の電磁接触器を、互いの b 接点でインタロックします）' : ''}`,
          devices: [a, b, rest],
          wires: [],
          key,
        });
      }
    }
  }
}
