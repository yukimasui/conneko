/**
 * 動かして確かめるチェック。動かして確かめる機能（simulate.ts）で、押しボタン・切り換えスイッチ・タイマーを自動で順に操作し、
 * 図面から意図が分からなくても「危ない」と言える動きを探す。
 *
 * - estop-restart: 非常停止（安全センサー）を動作させて戻しただけで、止まっていた電動機・電磁弁が再び動く
 *   （リセットを押しただけで再び動く場合も含む。運転の自己保持が、非常停止で切れていない）
 * - estop-reset-start: リセットを押しただけで、電動機・電磁弁が動き出す
 * - overload-reset-start: サーマルリレーをリセットしただけで、再び動く
 * - coil-flutter: リレー・電磁接触器が、入り切りを繰り返す（ばたつき）
 * - run-not-held: 電動機が、押しボタンを押している間だけ動く（自己保持の入れ忘れか、寸動）
 * - contact-race: 押しボタンの a 接点と b 接点の切り換わりの早さで、電動機・電磁弁が動くかどうかが変わる
 * - star-delta-direct: スターデルタ始動の回路なのに、起動すると、スター結線を通らずにデルタ結線で回り始める
 * - star-delta-stuck: スター結線で回り始めるが、どの操作・タイマーでもデルタ結線に切り換わらない（切り換えで止まるものも含む）
 * - star-delta-open-phase: 6 本出しの電動機の、3 つの巻線の一部にしか電圧がかからない（スター用が 2 極しか短絡していない、など）
 * - estop-not-to-plc: PLC の出力で動かしているのに、非常停止の状態が PLC の入力に入っていない
 *
 * 操作するのは、押しボタン（押して離す）・切り換えスイッチの位置・タイマーの時間がたつこと。リミットスイッチ・センサーの検出は操作しない
 * （PLC の出力は、estop-not-to-plc のときだけ、すべて ON にする）。たどる状態の数には上限がある（大きな図面では、見つけられないことがある）。
 * 配線から決まる motorControl.ts の同じ名前のルールが先に言った機器には、重ねて言わない。
 */
import { isDetector, literalOf, loadName, type LoadLogic, type LogicLiteral } from './logic';
import type { CheckIssue, Model, Push, SwitchLink } from './model';
import { wireName } from './wireName';
import { createSimulator, MODE_NAMES, selectorPath, type SimControl, type SimSnapshot, type WindingMode } from './simulate';

/** たどる状態の数と、接点の状態を求め直す回数の上限 */
const MAX_NODES = 32;
const MAX_STEPS = 600;

interface Node {
  positions: Map<string, string>;
  snap: SimSnapshot;
  /** ここまでの操作（文にする） */
  path: string[];
  /** 切り換えスイッチを動かした */
  switched: boolean;
}

/**
 * @param safetyDriven 安全出力で駆動しているコイル（安全機器の ID → 接触器・リレーの ID）。checkSafety の戻り値
 * @param issues ここまでに出した指摘（同じことを重ねて言わないために見る）
 */
export function checkBehaviour(m: Model, push: Push, logic: LoadLogic[], safetyDriven: Map<string, string[]>, issues: readonly CheckIssue[]) {
  const sim = createSimulator(m, logic);
  if (!sim.controls.length) return;
  const category = (id: string) => m.devices.get(id)?.def.category;
  const actuator = (id: string) => m.devices.get(id)?.def.schematic?.actuator;
  const named = (c: SimControl) => (c.note ? `${c.label}（${c.note}）` : c.label);

  // --- 動くと危ない負荷（電動機・電磁弁。電動機を描いていない図面では、主回路用の電磁接触器のコイル） ---
  const start = sim.start();
  const safetyCoils = new Set([...safetyDriven.values()].flat());
  const hasMotor = start.loads.some((l) => l.load === 'motor');
  /** 主接点（主回路を開閉する接点）のある電磁接触器。リレーは含めない */
  const mainPoles = new Set(m.switchLinks.filter((s) => s.link.switch === 'NO' && ['line', 'load'].includes(m.terminals.get(s.a)?.terminal.role ?? '')).map((s) => s.device));
  const moving = (l: { device: string; load: string }) => l.load === 'motor' || category(l.device) === 'valve' || (!hasMotor && mainPoles.has(l.device) && !safetyCoils.has(l.device));
  const movingOn = (s: SnapshotLike) => new Set(s.loads.filter((l) => l.on && moving(l)).map((l) => l.name));
  /** before では止まっていて after で動いている負荷（表示灯・ブザーを除く）。危ない負荷が 1 つもなければ空 */
  const started = (before: SimSnapshot, after: SimSnapshot) => {
    const was = new Set(before.loads.filter((l) => l.on).map((l) => l.name));
    const up = after.loads.filter((l) => l.on && !was.has(l.name) && l.load !== 'lamp' && l.load !== 'buzzer' && !safetyCoils.has(l.device));
    return up.some(moving) ? up.map((l) => l.name) : [];
  };
  /**
   * 自動運転の負荷（切り換えスイッチの位置や、液面などの検出で動く接点で入り切りする。リレー・電磁接触器を介していてもよい）。
   * 止めたあとに自動で再び動くのは、設計として選ぶことがあるので、警告にしない
   */
  const rows = new Map(logic.filter((l) => l.kind === 'when').map((l) => [l.part ? `${l.device}（${l.part}）` : l.device, l] as const));
  const automatic = (names: string[]) => {
    const seen = new Set<string>();
    const auto = (name: string, depth: number): boolean => {
      if (seen.has(name) || depth > 4) return false;
      seen.add(name);
      return !!rows.get(name)?.terms.flat().some((x) => x.id.startsWith('pos:') || (!!x.contact && isDetector(m.devices.get(x.device))) || (x.contact === 'a' && !x.actor && auto(x.device, depth + 1)));
    };
    return names.some((n) => auto(n, 0));
  };
  const deviceOf = new Map(start.loads.map((l) => [l.name, l.device] as const));

  let steps = 0;
  const step = (on: string[], positions: Map<string, string>, prev: SimSnapshot) => {
    steps++;
    return sim.step({ on: new Set(on), positions }, prev.state);
  };
  const after = (path: string[]) => (path.length ? `「${path.join(' → ')}」のあと` : '何も操作していない状態で');

  // --- 入り切りを繰り返す ---
  const flutters = new Map<string, string>();
  const noteFlutter = (snap: SimSnapshot, path: string[]) => {
    if (snap.stable || !snap.flutter.length) return;
    const k = [...snap.flutter].sort().join('・');
    if (!flutters.has(k)) flutters.set(k, path.length ? `「${path.join(' → ')}」と操作すると` : '電源を入れると');
  };
  noteFlutter(start, []);

  // --- 押しボタン・切り換えスイッチ・タイマーを順に操作して、たどれる状態を集める ---
  const buttons = sim.controls.filter((c) => c.kind === 'momentary');
  const selectors = sim.controls.filter((c) => c.kind === 'selector');
  const timers = sim.controls.filter((c) => c.kind === 'timer');
  const keyOf = (n: { positions: Map<string, string>; snap: SimSnapshot }) => {
    const st = n.snap.state;
    return JSON.stringify([[...n.positions].sort(), [...st.coils].sort(), [...st.safety].sort(), [...st.elapsed].sort(), [...st.held].sort()]);
  };
  const nodes: Node[] = [{ positions: new Map(), snap: start, path: [], switched: false }];
  const seen = new Set([keyOf(nodes[0])]);
  /** リセットを押しただけで動き出した（リセットのボタン → その前の操作・動き出した負荷） */
  const resetStarts: { reset: SimControl; node: Node; loads: string[] }[] = [];
  /** 押しボタンを押している間に回った電動機（電動機 → 押したボタン・そのとき入った電磁接触器・その前の操作） */
  const whilePressed = new Map<string, { button: SimControl; coils: string[]; path: string[] }>();
  const motorsOn = (snap: SimSnapshot) => snap.loads.filter((l) => l.on && l.load === 'motor').map((l) => l.name);
  /** a 接点・b 接点の切り換わりの早さで結果が変わる押しボタン（ボタン → 離したときか押したときか・変わる負荷・その前の操作） */
  const races = new Map<string, { button: SimControl; when: 'press' | 'release'; fast: string[]; slow: string[]; path: string[] }>();
  /** 接点が同時に切り換わった結果 fast と、両方開いている間にリレーが落ち着いた結果を比べる */
  const noteRace = (c: SimControl, when: 'press' | 'release', x: Node, from: SimSnapshot, fast: SimSnapshot) => {
    if (!c.changeover || races.has(c.id) || !fast.stable) return;
    const on = when === 'press' ? [c.id] : [];
    steps += 2;
    const mid = sim.step({ on: new Set(on), positions: x.positions, mid: new Set([c.id]) }, from.state);
    const slow = sim.step({ on: new Set(on), positions: x.positions }, mid.state);
    const a = movingOn(fast);
    const b = movingOn(slow);
    if ([...a].some((n) => !b.has(n)) || [...b].some((n) => !a.has(n))) races.set(c.id, { button: c, when, fast: [...a].filter((n) => !b.has(n)), slow: [...b].filter((n) => !a.has(n)), path: x.path });
  };
  // --- スターデルタ始動の順序（6 本出しの電動機の結線が、止まっている → スター → デルタ の順に変わるか） ---
  const windingMotors = new Set(logic.filter((l) => l.windings && l.kind === 'when').map(loadName));
  const modeOf = (snap: SimSnapshot, name: string) => snap.loads.find((l) => l.name === name && l.on)?.mode;
  /** 止まっている状態から、いきなりデルタ結線で回り始めた（電動機 → そこまでの操作・そのとき入ったコイル） */
  const directDelta = new Map<string, { path: string[]; coils: string[] }>();
  /** 3 つの巻線の一部にしか電圧がかからない状態になった（電動機 → そこまでの操作・その前の結線） */
  const openPhase = new Map<string, { path: string[]; from?: WindingMode }>();
  /** スター結線で回っていて、タイマーの時間がたつと止まった（電動機 → そこまでの操作） */
  const starThenOff = new Map<string, string[]>();
  const sawMode = new Map<string, Set<WindingMode>>();
  const noteMode = (before: SimSnapshot, snap: SimSnapshot, path: string[], timer = false) => {
    for (const name of windingMotors) {
      const was = modeOf(before, name);
      const now = modeOf(snap, name);
      if (was === 'star' && !now && timer && snap.stable && !starThenOff.has(name)) starThenOff.set(name, path);
      if (!now) continue;
      sawMode.set(name, (sawMode.get(name) ?? new Set()).add(now));
      if (now === 'delta' && !was && !directDelta.has(name)) {
        const coils = [...snap.state.coils].filter((u) => !before.state.coils.has(u)).map((u) => u.split('[')[0]);
        directDelta.set(name, { path, coils: [...new Set(coils)].sort() });
      }
      if (now === 'partial' && snap.stable && !openPhase.has(name)) openPhase.set(name, { path, ...(was ? { from: was } : {}) });
    }
  };
  const visit = (from: Node, snap: SimSnapshot, positions: Map<string, string>, what: string, switched: boolean) => {
    const path = [...from.path, what];
    noteFlutter(snap, path);
    const n: Node = { positions, snap, path, switched: from.switched || switched };
    const k = keyOf(n);
    if (seen.has(k) || nodes.length >= MAX_NODES || !snap.stable) return;
    seen.add(k);
    nodes.push(n);
  };
  for (let i = 0; i < nodes.length && steps < MAX_STEPS; i++) {
    const x = nodes[i];
    for (const c of buttons) {
      const pressed = step([c.id], x.positions, x.snap);
      noteFlutter(pressed, [...x.path, `${c.label} を押す`]);
      const released = step([], x.positions, pressed);
      noteRace(c, 'press', x, x.snap, pressed);
      noteRace(c, 'release', x, pressed, released);
      noteMode(x.snap, pressed, [...x.path, `${c.label} を押す`]);
      noteMode(pressed, released, [...x.path, `${c.label} を押す`]);
      const was = new Set(motorsOn(x.snap));
      for (const name of motorsOn(pressed)) {
        if (was.has(name) || whilePressed.has(name)) continue;
        const coils = [...pressed.state.coils].filter((u) => !x.snap.state.coils.has(u) && mainPoles.has(u.split('[')[0])).sort();
        whilePressed.set(name, { button: c, coils, path: x.path });
      }
      // 安全機器が入り、同じ操作で危ない負荷が動き出した: リセットしただけで動く
      const reset = sim.safety.some((id) => !x.snap.state.safety.has(id) && pressed.state.safety.has(id));
      const up = reset ? started(x.snap, released) : [];
      if (up.length) resetStarts.push({ reset: c, node: x, loads: up });
      visit(x, released, x.positions, `${c.label} を押す`, false);
    }
    for (const c of selectors) {
      const now = x.positions.get(c.device) ?? c.home ?? c.positions![0];
      for (const pos of c.positions!) {
        if (pos === now) continue;
        // つまみは、間の位置を通って動く
        let snap = x.snap;
        let positions = x.positions;
        for (const p of selectorPath(c, now, pos)) {
          positions = new Map(positions).set(c.device, p);
          const next = step([], positions, snap);
          noteMode(snap, next, [...x.path, `${c.label} を ${pos} にする`]);
          snap = next;
        }
        visit(x, snap, positions, `${c.label} を ${pos} にする`, true);
      }
    }
    for (const c of timers) {
      steps++;
      const snap = sim.elapse(c.id, { on: new Set(), positions: x.positions }, x.snap.state);
      noteMode(x.snap, snap, [...x.path, `${c.label} の時間がたつ`], true);
      visit(x, snap, x.positions, `${c.label} の時間がたつ`, false);
    }
  }

  // --- スターデルタ始動: デルタ結線で直接回り始める・スター結線のまま切り換わらない ---
  if (windingMotors.size) {
    const root = (k: string) => m.fixed.find(k);
    const isMain = (s: SwitchLink) => s.link.switch === 'NO' && ['line', 'load'].includes(m.terminals.get(s.a)?.terminal.role ?? '');
    /** 電動機の巻線の端子につないだ、スター用の電磁接触器（主接点の片側を極どうしで短絡し、反対側が巻線の端子へ行く） */
    const starOf = (name: string) => {
      const ends = new Set((logic.find((l) => loadName(l) === name)?.windings ?? []).flat().map(root));
      const byDevice = new Map<string, SwitchLink[]>();
      for (const s of m.switchLinks) if (isMain(s)) byDevice.set(s.device, [...(byDevice.get(s.device) ?? []), s]);
      return [...byDevice].filter(([, links]) => links.length >= 2 && [(s: SwitchLink) => [s.a, s.b], (s: SwitchLink) => [s.b, s.a]].some((side) => new Set(links.map((s) => root(side(s)[0]))).size === 1 && links.every((s) => ends.has(root(side(s)[1]))))).map(([id]) => id);
    };
    /**
     * 限時接点の呼び名（端子つき）と、同じ極の反対の接点（限時 a なら限時 b）、つなぎ替える電線。
     * 電線は、その接点だけの端子（共通の端子でない方）につないだもの。どの行を直すかが分かるように、文と指摘の位置に出す
     */
    const timedName = (lit: LogicLiteral) => {
      const s = m.switchLinks.find((x) => literalOf(m, x).id === lit.id);
      const idOf = (k: string) => m.terminals.get(k)?.terminal.id ?? k;
      const pair = (x: SwitchLink) => `端子 ${idOf(x.a)}–${idOf(x.b)}`;
      const other = s && m.switchLinks.find((x) => x.device === s.device && x !== s && x.link.switch !== s.link.switch && [x.a, x.b].some((k) => k === s.a || k === s.b) && literalOf(m, x).timed);
      const own = (x: SwitchLink, y: SwitchLink) => [x.a, x.b].find((k) => k !== y.a && k !== y.b);
      const from = s && other ? own(s, other) : undefined;
      const to = s && other ? own(other, s) : undefined;
      const wires = from ? (m.wiresAt.get(from) ?? []) : [];
      return {
        here: s ? `（${pair(s)}${wires.length ? `。電線 ${wires.map(wireName).join('・')}` : ''}）` : '',
        other: other ? `（${pair(other)}）` : '',
        // 「その電線の TR1 側を、端子 18 へ」
        move: wires.length && to && s ? `（電線の ${s.device} 側を、端子 ${idOf(to)} へ）` : '',
        wires: wires.map((w) => w.id),
      };
    };
    /**
     * デルタ用・スター用のコイルの回路に入っている限時接点が逆（デルタ用に限時 b、スター用に限時 a）なら、その接点を名指しする。
     * デルタ用は、いま入ったコイルのうち、主接点がスター用と同じ巻線の端子につながる電磁接触器
     */
    /** いま入ったコイルのうち、デルタ用の電磁接触器（主接点が、スター用と同じ巻線の端子につながる） */
    const deltaOf = (star: string[], coils: string[]) => {
      const starSide = new Set(m.switchLinks.filter((s) => star.includes(s.device) && isMain(s)).flatMap((s) => [root(s.a), root(s.b)]));
      return [...new Set(m.switchLinks.filter((s) => isMain(s) && !star.includes(s.device) && coils.includes(s.device) && [s.a, s.b].some((k) => starSide.has(root(k)))).map((s) => s.device))];
    };
    /** コイルの回路に入っている限時接点 */
    const timedIn = (id: string) => (logic.find((l) => l.device === id && !l.part && l.load === 'coil')?.terms ?? []).flat().filter((x) => x.timed);
    const timedSwap = (star: string[], coils: string[]): { text: string; wires: string[] } => {
      const delta = deltaOf(star, coils);
      const timedOf = (id: string, contact: 'a' | 'b') => {
        const lits = timedIn(id);
        // 反対の限時接点も入っているコイル（正しい接点と、誤った接点の並列など）は、名指ししない
        return lits.some((x) => x.contact !== contact) ? [] : [...new Map(lits.map((x) => [x.id, x])).values()];
      };
      const out: string[] = [];
      const wires: string[] = [];
      // スターデルタ用のタイマー（スター用の接点 = 計時中だけ閉じる a 接点、デルタ用の接点 = 限時 a 接点）: 2 つの接点の取り違え
      const isInterval = (lit: LogicLiteral) => lit.id.includes(':interval:');
      /** そのタイマーの、スター用（interval）・デルタ用（on-delay）の接点 */
      const idOf = (k: string) => m.terminals.get(k)?.terminal.id ?? k;
      const isStarDeltaTimer = (device: string) => m.switchLinks.some((z) => z.device === device && z.link.timed === 'interval');
      const sdLink = (device: string, timed: 'interval' | 'on-delay') => (isStarDeltaTimer(device) ? m.switchLinks.find((y) => y.device === device && y.link.timed === timed) : undefined);
      const sdContact = (device: string, timed: 'interval' | 'on-delay') => {
        const x = sdLink(device, timed);
        return x ? `端子 ${idOf(x.a)}–${idOf(x.b)}` : '';
      };
      /** 取り違えた接点につないだ電線（その接点だけの端子につないだもの）と、移す先の端子 */
      const sdMove = (device: string, from: 'interval' | 'on-delay', to: 'interval' | 'on-delay') => {
        const x = sdLink(device, from);
        const y = sdLink(device, to);
        const own = (p: SwitchLink, q: SwitchLink) => [p.a, p.b].find((k) => k !== q.a && k !== q.b);
        const at = x && y ? own(x, y) : undefined;
        const dest = x && y ? own(y, x) : undefined;
        const ws = at ? (m.wiresAt.get(at) ?? []) : [];
        wires.push(...ws.map((w) => w.id));
        return { here: ws.length ? `。電線 ${ws.map(wireName).join('・')}` : '', move: ws.length && dest ? `（電線の ${device} 側を、端子 ${idOf(dest)} へ）` : '' };
      };
      for (const d of delta)
        for (const lit of [...new Map(timedIn(d).filter(isInterval).map((x) => [x.id, x])).values()]) {
          if (timedIn(d).some((x) => x.device === lit.device && !isInterval(x))) continue;
          const t = sdMove(lit.device, 'interval', 'on-delay');
          out.push(`デルタ用 ${d} のコイルの回路に、${lit.device} のスター用の接点（${sdContact(lit.device, 'interval')}${t.here}）が入っています（電圧がかかると閉じ、時間がたつと開く接点なので、起動と同時に ${d} が入ります）。デルタ用の接点（${sdContact(lit.device, 'on-delay')}）につなぎ替えます${t.move}`);
        }
      for (const d of star)
        for (const lit of [...new Map(timedIn(d).filter((x) => !isInterval(x) && x.contact === 'a' && isStarDeltaTimer(x.device)).map((x) => [x.id, x])).values()]) {
          if (timedIn(d).some((x) => x.device === lit.device && isInterval(x))) continue;
          const t = sdMove(lit.device, 'on-delay', 'interval');
          out.push(`スター用 ${d} のコイルの回路に、${lit.device} のデルタ用の接点（${sdContact(lit.device, 'on-delay')}${t.here}）が入っています（時間がたつまで開いている接点なので、起動のときに ${d} が入りません）。スター用の接点（${sdContact(lit.device, 'interval')}）につなぎ替えます${t.move}`);
        }
      for (const d of delta)
        for (const lit of timedOf(d, 'b')) {
          const t = timedName(lit);
          wires.push(...t.wires);
          out.push(`デルタ用 ${d} のコイルの回路に、${lit.device} の限時 b 接点${t.here}が入っています（時間がたつまで閉じている接点なので、起動と同時に ${d} が入ります）。限時 a 接点${t.other}につなぎ替えます${t.move}`);
        }
      for (const d of star)
        for (const lit of timedOf(d, 'a')) {
          // スターデルタ用のタイマーの接点は、上で言った（スター用の接点は a 接点が正しい）
          if (isStarDeltaTimer(lit.device)) continue;
          const t = timedName(lit);
          wires.push(...t.wires);
          out.push(`スター用 ${d} のコイルの回路に、${lit.device} の限時 a 接点${t.here}が入っています（時間がたつまで開いている接点なので、起動のときに ${d} が入りません）。限時 b 接点${t.other}につなぎ替えます${t.move}`);
        }
      return { text: out.length ? `原因と思われる所: ${out.join('。')}` : '', wires: [...new Set(wires)] };
    };
    for (const [name, { path, coils }] of directDelta) {
      const star = starOf(name);
      // スター用の電磁接触器のない電動機（デルタ結線だけで使う）には言わない
      if (!star.length) continue;
      // 起動の操作の前にタイマーの時間がたっている: タイマーのコイルに、起動の前から電圧がかかっている
      // （そのタイマーの限時接点が、デルタ用のコイルの回路に入っているときだけ言う。別の用途のタイマーは名指ししない）
      const first = path.length > 1 && path[0].endsWith(' の時間がたつ') ? path[0].replace(/ の時間がたつ$/, '') : undefined;
      const early = first && deltaOf(star, coils).some((d) => timedIn(d).some((x) => x.device === first)) ? first : undefined;
      const swapped = early ? undefined : timedSwap(star, coils);
      const cause = early
        ? `原因と思われる所: ${early} のコイルに、起動の前から電圧がかかっています（起動する前に時間がたってしまいます）。${early} のコイルは、起動してから電圧がかかる所（主の電磁接触器のコイルと同じ線など）につなぎます`
        : swapped!.text;
      const picked = coils.length ? `このとき入るのは ${coils.join('・')} です。` : '';
      // 原因を名指しできないときは、確かめる所と、よくある原因を並べる
      const general = `デルタ用の電磁接触器のコイルに、タイマーの限時 a 接点（時間がたつと閉じる）を通らずに電圧がかかる経路がないかを確かめます。よくある原因: タイマーの限時 a 接点と限時 b 接点（スター用 ${star.join('・')} のコイルの回路に入れる。時間がたつと開く）の取り違え、デルタ用の自己保持の接点をほかの電磁接触器から取っている、タイマーのコイルに起動の前から電圧がかかっている`;
      push({
        severity: 'warning',
        rule: 'star-delta-direct',
        message: `${name}: 「${path.join(' → ')}」と操作すると、スター結線を通らずに、いきなりデルタ結線で回り始めます（スターデルタ始動になっていません。直入れ始動と同じ大きさの始動電流が流れます）。${picked}${cause || general}（コイルごとの条件は「動きの確認」、動きは「動かして確かめる」で見られます）`,
        devices: [deviceOf.get(name) ?? name, ...star],
        // つなぎ替える電線（指摘の位置が、その電線を書いた行になる）
        wires: swapped?.wires ?? [],
        key: `star-delta-direct:${name}`,
      });
    }
    for (const [name, { path, from }] of openPhase) {
      const star = starOf(name);
      const what = from ? `${MODE_NAMES[from]}から、巻線の一部にしか電圧がかからない状態に変わります` : '3 つの巻線の一部にしか電圧がかかりません';
      push({
        severity: 'warning',
        rule: 'star-delta-open-phase',
        message: `${name}: 「${path.join(' → ')}」と操作すると、${what}（欠相。単相運転になり、起動できずにうなって過熱します）。${star.length ? `スター用の電磁接触器 ${star.join('・')} が巻線の終わり 3 本（U2・V2・W2）をすべて短絡しているか、` : 'スター用の電磁接触器が巻線の終わり 3 本（U2・V2・W2）をすべて短絡しているか、'}デルタ用の電磁接触器の 3 極が、巻線の終わりと次の相をつないでいるかを確かめます（使っていない極が残っていないか）`,
        devices: [deviceOf.get(name) ?? name, ...star],
        wires: [],
        key: `star-delta-open-phase:${name}`,
      });
    }
    if (nodes.length < MAX_NODES && steps < MAX_STEPS) {
      for (const name of windingMotors) {
        const modes = sawMode.get(name);
        // 短絡片でスター結線にした電動機（スター用の電磁接触器がない）には言わない。欠相を言ったものには、重ねて言わない
        if (!modes?.has('star') || modes.has('delta') || modes.has('partial') || !starOf(name).length) continue;
        // タイマーの時間がたつと、デルタ用が入らずに止まる回路と、スター結線のまま回り続ける回路とで、文を分ける
        const off = starThenOff.get(name);
        const what = off
          ? `スター結線で回り始めますが、「${off.join(' → ')}」で、デルタ結線に切り換わらずに止まります（スター用の電磁接触器は切れますが、デルタ用の電磁接触器が入りません）`
          : 'スター結線で回り始めますが、どの操作・タイマーの時間がたっても、デルタ結線に切り換わりません（スター結線のまま運転を続けると、負荷がかかったときに電流が増えて過熱します）';
        push({
          severity: 'warning',
          rule: 'star-delta-stuck',
          message: `${name}: ${what}。タイマーの限時 a 接点（時間がたつと閉じる）でデルタ用の電磁接触器が入るか、デルタ用の電磁接触器の主接点を巻線の終わり（U2・V2・W2）と次の相につないでいるかを確かめます（PLC の出力で切り換える回路は、プログラムしだいです）`,
          devices: [deviceOf.get(name) ?? name, ...starOf(name)],
          wires: [],
          key: `star-delta-stuck:${name}`,
        });
      }
    }
  }

  // --- 押している間だけ動く電動機（どの操作のあとも、手を離すと止まっている） ---
  if (nodes.length < MAX_NODES && steps < MAX_STEPS) {
    const keeps = new Set(nodes.flatMap((n) => motorsOn(n.snap)));
    // 自己保持・運転の接点の誤りを先に警告している電磁接触器には、重ねて言わない
    const flagged = new Set(issues.filter((i) => i.severity !== 'info' && ['stop-bypassed', 'coil-always-on', 'hold-other-device', 'nc-contact-bypass', 'coil-own-nc'].includes(i.rule)).flatMap((i) => i.devices));
    for (const [name, w] of whilePressed) {
      if (keeps.has(name) || w.coils.some((u) => flagged.has(u.split('[')[0]))) continue;
      const mc = w.coils.length ? w.coils.join('・') : '電磁接触器';
      push({
        severity: 'info',
        rule: 'run-not-held',
        message: `${name}: ${named(w.button)}${named(w.button).endsWith('）') ? '' : ' '}を押している間だけ動き、離すと止まります（自己保持がありません${w.path.length ? `。${after(w.path)}` : ''}）。運転を続ける回路なら、${mc} の補助 a 接点を ${w.button.label} の a 接点と並列に入れます。押している間だけ動かす回路（寸動）なら、このままでかまいません`,
        devices: [deviceOf.get(name) ?? name, w.button.device, ...w.coils.map((u) => u.split('[')[0])],
        wires: [],
        key: `run-not-held:${name}`,
      });
    }
  }

  // --- 押しボタンの a 接点・b 接点の切り換わりの早さで、結果が変わる ---
  for (const r of races.values()) {
    const c = r.button;
    const did = r.when === 'release' ? '離した' : '押した';
    // 同時に切り換わると入ったまま・間にリレーが落ちると切れる（寸動ボタンの b 接点で自己保持を切る回路）
    const outcome = r.fast.length
      ? `${r.fast.join('・')} が入ったままになることがあります（a 接点と b 接点の両方が開いている間に、リレー・電磁接触器が落ちれば切れ、落ちなければ入ったままです）`
      : `${r.slow.join('・')} が入ることがあります（a 接点と b 接点の両方が開いている間に、リレー・電磁接触器が落ちると入ります）`;
    push({
      severity: 'info',
      rule: 'contact-race',
      message: `${c.label}: a 接点と b 接点の両方を使っていて、2 つの接点は同時には切り換わりません（開くほうが先です）。${r.path.length ? `${after(r.path)}、` : ''}${named(c)}${named(c).endsWith('）') ? '' : ' '}を${did}ときに、${outcome}。接点の早さに頼らない回路にします（押している間だけ動かす寸動なら、切り換えスイッチで自己保持の回路を切るか、寸動用のリレーを使います）`,
      devices: [c.device, ...new Set([...r.fast, ...r.slow].map((n) => deviceOf.get(n) ?? n))],
      wires: [],
      key: `contact-race:${c.device}`,
    });
  }

  // --- 動いている状態で、非常停止・安全センサー・サーマルリレーを動作させて戻す ---
  const guards = sim.controls.filter((c) => c.guard);
  const isEstop = (c: SimControl) => ['emergency', 'pull'].includes(actuator(c.device) ?? '');
  const staticRestart = new Set(issues.filter((i) => i.rule === 'estop-restart').map((i) => i.devices[0]));
  const staticReset = new Set(issues.filter((i) => i.rule === 'estop-reset-start').map((i) => i.devices[0]));
  const known = (set: Set<string>, loads: string[]) => loads.some((n) => set.has(deviceOf.get(n) ?? n));
  /** 止めている間も入ったままのリレー・電磁接触器（自己保持が残っている） */
  const kept = (snap: SimSnapshot) => [...snap.state.coils].filter((u) => ['relay', 'contactor'].includes(category(u.split('[')[0]) ?? '') && !safetyCoils.has(u)).sort();
  const done = new Set<string>();
  for (const x of nodes) {
    if (steps >= MAX_STEPS) break;
    if (!movingOn(x.snap).size) continue;
    for (const g of guards) {
      if (done.has(g.id)) continue;
      const halted = step([g.id], x.positions, x.snap);
      noteFlutter(halted, [...x.path, `${g.label}${g.onText}`]);
      const back = step([], x.positions, halted);
      const holders = kept(halted);
      const held = holders.length ? `${g.kind === 'trip' ? 'トリップしている' : '止めている'}間も ${holders.join('・')} が入ったままです。` : '';
      let loads = started(halted, back);
      let how = g.kind === 'trip' ? 'リセットしただけで' : '戻しただけで';
      // 安全機器のリセットが要る回路: リセットを押しただけで、再び動くか
      if (!loads.length && g.kind !== 'trip') {
        for (const c of buttons) {
          const pressed = step([c.id], x.positions, back);
          if (!sim.safety.some((id) => !back.state.safety.has(id) && pressed.state.safety.has(id))) continue;
          loads = started(back, step([], x.positions, pressed));
          // 何も操作していない状態からリセットしただけで動く回路は、estop-reset-start で言う
          if (loads.length && resetStarts.some((r) => r.reset.id === c.id)) loads = [];
          if (loads.length) {
            how = `戻して ${named(c)}${named(c).endsWith('）') ? '' : ' '}を押しただけで`;
            break;
          }
        }
      }
      if (!loads.length) continue;
      done.add(g.id);
      const names = loads.join('・');
      const auto = automatic(loads);
      if (g.kind === 'trip') {
        // 自動運転の負荷は、サーマルリレーをリセットすれば再び動くのがふつう。
        // 何も操作しないのに動いている回路・リセットしただけで動く回路は、ほかのルール（coil-always-on・estop-reset-start など）が先に言っている
        if (auto || !x.path.length || resetStarts.some((r) => r.loads.some((n) => loads.includes(n)))) continue;
        if (known(staticReset, loads)) continue;
        push({
          severity: 'info',
          rule: 'overload-reset-start',
          message: `${g.device}: サーマルリレーを${how}、${names} が再び動きます（${after(x.path)}、${g.device} がトリップして、リセットした場合）。${held}リセットしたあとは運転の操作をやり直す回路にするなら、サーマルリレーの b 接点（95-96）を、自己保持しているリレー・電磁接触器${holders.length ? `（${holders.join('・')}）` : ''}のコイルの回路にも直列に入れます（操作回路の電源側に入れて、操作回路ごと切る形でもかまいません）。リセットと同時に動き出してよい設備なら、このままでかまいません`,
          devices: [g.device, ...new Set(loads.map((n) => deviceOf.get(n) ?? n))],
          wires: [],
          key: `overload-reset-start:${g.device}`,
        });
        continue;
      }
      if (known(staticRestart, loads) || known(staticRestart, holders)) continue;
      const estop = isEstop(g);
      push({
        // 切り換えスイッチの位置で動かす回路・安全センサーは、自動で再び動かす設計のことがあるので注意にとどめる
        severity: estop && !x.switched && !auto ? 'warning' : 'info',
        rule: 'estop-restart',
        message: `${g.label}: ${estop ? '非常停止を' : ''}${how}、${names} が再び動きます（${after(x.path)}、${g.label} を${estop ? '押して戻した' : '動作させて戻した'}場合）。${held}${estop ? '非常停止を解除しただけでは動かず、運転の操作をやり直すまで止まったままにします' : '自動で再び動かしてよい設備かを確かめます'}（${estop ? '非常停止' : g.label}で、運転の自己保持も切れるようにします。自己保持しているリレー・電磁接触器の回路に、${estop ? '非常停止の b 接点（または、非常停止で切れる接触器の補助 a 接点）' : '安全出力の接点'}を直列に入れるか、操作回路の電源ごと切ります）`,
        devices: [g.device, ...new Set(loads.map((n) => deviceOf.get(n) ?? n))],
        wires: [],
        key: `estop-restart:sim:${g.device}`,
      });
    }
  }

  // --- リセットしただけで動き出す ---
  const resetDone = new Set<string>();
  for (const r of resetStarts) {
    // 運転の自己保持が残ったままリセットで動く回路は、motorControl.ts の estop-restart が言っている
    if (resetDone.has(r.reset.id) || known(staticReset, r.loads) || known(staticRestart, [...r.loads, ...kept(r.node.snap)])) continue;
    resetDone.add(r.reset.id);
    const auto = r.node.switched || automatic(r.loads);
    push({
      severity: auto ? 'info' : 'warning',
      rule: 'estop-reset-start',
      message: `${r.loads.join('・')}: ${named(r.reset)}${named(r.reset).endsWith('）') ? '' : ' '}を押しただけ（安全機器をリセットしただけ）で、動き出します（${after(r.node.path)}）。リセットでは機械を動かさず、起動は別の操作にします${auto ? '（自動運転（切り換えスイッチの位置や、液面などの検出で動かす回路）で、リセットのあとに再び動かしてよい設備なら、このままでかまいません）' : ''}`,
      devices: [...new Set(r.loads.map((n) => deviceOf.get(n) ?? n)), r.reset.device],
      wires: [],
      key: `estop-reset-start:sim:${r.reset.device}`,
    });
  }

  // --- 入り切りを繰り返す ---
  const ownNc = new Set(issues.filter((i) => i.rule === 'coil-own-nc').map((i) => i.devices[0]));
  for (const [names, when] of flutters) {
    const devices = names.split('・').map((u) => u.split('[')[0]);
    if (devices.some((d) => ownNc.has(d))) continue;
    push({
      severity: 'warning',
      rule: 'coil-flutter',
      message: `${names}: ${when}、入り切りを繰り返します（ばたつき）。励磁されると、その接点（ほかのリレーを通る場合も含む）で、自分のコイルの回路が切れる形になっています。条件の b 接点が、切ろうとしているコイル自身によって動いていないかを確かめます（動きは、「動きの確認」・コマンド sim で確かめられます）`,
      devices: [...new Set(devices)],
      wires: [],
      key: `coil-flutter:${names}`,
    });
  }

  checkPlcSeesStop(m, push, sim, { start, step, started, movingOn, named });
}

type SnapshotLike = Pick<SimSnapshot, 'loads'>;

/**
 * 非常停止・安全機器の状態が、PLC の入力に入っているか。
 * PLC の出力で負荷を動かしているのに、止まったことが PLC に分からないと、出力が入ったままになり、解除・リセットしたときに再び動く
 */
function checkPlcSeesStop(
  m: Model,
  push: Push,
  sim: ReturnType<typeof createSimulator>,
  h: {
    start: SimSnapshot;
    step: (on: string[], positions: Map<string, string>, prev: SimSnapshot) => SimSnapshot;
    started: (before: SimSnapshot, after: SimSnapshot) => string[];
    movingOn: (s: SnapshotLike) => Set<string>;
    named: (c: SimControl) => string;
  },
) {
  const isPlc = (id: string) => m.devices.get(id)?.def.category === 'plc';
  const outputs = sim.controls.filter((c) => c.kind === 'output' && isPlc(c.device)).map((c) => c.id);
  if (!outputs.length) return;
  const none = new Map<string, string>();
  const buttons = sim.controls.filter((c) => c.kind === 'momentary');
  /** 入っていない安全機器を、リセットのボタンで入れる */
  const reset = (snap: SimSnapshot, on: string[]) => {
    let s = snap;
    for (let round = 0; round < 3 && sim.safety.some((id) => !s.state.safety.has(id)); round++) {
      for (const c of buttons) {
        const pressed = h.step([...on, c.id], none, s);
        if (sim.safety.some((id) => !s.state.safety.has(id) && pressed.state.safety.has(id))) s = h.step(on, none, pressed);
      }
    }
    return s;
  };
  const idle = reset(h.start, []);
  // 止める操作: 非常停止・安全センサーと、動作させると安全機器が切れるスイッチ（ドアスイッチなど）
  const stops = sim.controls.filter((c) => c.kind === 'toggle' && (c.guard || sim.safety.some((id) => idle.state.safety.has(id) && !h.step([c.id], none, idle).state.safety.has(id))));
  if (!stops.length) return;
  const inputsOn = (s: SimSnapshot) =>
    s.inputs
      .filter((x) => x.on)
      .map((x) => x.name)
      .join(',');
  const plcs = [...m.devices.values()].filter((d) => d.def.category === 'plc').map((d) => d.device.id);
  const run = h.step(outputs, none, idle);
  for (const g of stops) {
    const idleStop = h.step([g.id], none, idle);
    const runStop = h.step([...outputs, g.id], none, run);
    // PLC の電源が非常停止で切れるなら、出力も切れる
    if (sim.plcs.length && sim.plcs.every((id) => runStop.plcOff.includes(id))) continue;
    // 出力を入れていないときでも、止めたことが入力で分かる
    if (inputsOn(idle) !== inputsOn(idleStop)) continue;
    const answerback = inputsOn(run) !== inputsOn(runStop);
    // 止めている間も動いたままの負荷と、出力を入れたまま解除・リセットしたときに再び動く負荷
    const staying = [...h.movingOn(runStop)];
    const released = reset(h.step(outputs, none, runStop), outputs);
    const again = h.started(runStop, released);
    const estop = ['emergency', 'pull'].includes(m.devices.get(g.device)?.def.schematic?.actuator ?? '');
    const who = `${estop ? '非常停止 ' : ''}${g.label}`;
    const driven = [...new Set(run.loads.filter((l) => l.on && !idle.loads.find((x) => x.name === l.name)?.on && l.load !== 'lamp' && l.load !== 'buzzer').map((l) => l.name))];
    const facts = [
      staying.length ? `${who} を動作させている間も、PLC の出力が ON のままなら ${staying.join('・')} に電圧がかかったままです（出力の電源が、非常停止で切れません）` : '',
      again.length ? `出力を ON にしたまま解除・リセットすると、${again.join('・')} が再び動きます` : '',
    ].filter(Boolean);
    const relays = sim.safety;
    const how = relays.length ? `${relays.join('・')} の補助接点か、安全出力で切る接触器の補助接点` : `${g.label} の空いている接点`;
    push({
      // 出力を入れている間だけ分かる（アンサーバックだけ）なら注意。動く負荷が止まらない・再び動くなら警告
      severity: !answerback && (staying.length || again.length) ? 'warning' : 'info',
      rule: 'estop-not-to-plc',
      message:
        `${who} の状態が、PLC の入力に入っていません${answerback ? '（出力を入れている間のアンサーバックでは分かりますが、出力を切っている間に止めたことは、PLC に分かりません）' : ''}。` +
        `PLC は止まったことが分からないので、出力（${driven.slice(0, 4).join('・')}${driven.length > 4 ? ' など' : ''}）を入れたままにすることがあります。` +
        `${facts.length ? `${facts.join('。')}。` : '解除・リセットしたときに再び動くことがあります。'}` +
        `${how}を PLC の入力につなぎ、プログラムで、止まっている間は出力を切ります${staying.length ? '。止めている間に電圧を切る負荷は、出力の電源（コモン）を、安全出力で切る接触器・リレーの二次側から取ります（保持したい負荷なら、このままでかまいません）' : ''}`,
      devices: [...plcs, g.device, ...relays],
      wires: [],
      key: 'estop-not-to-plc',
    });
    return;
  }
}
