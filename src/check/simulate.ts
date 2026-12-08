/**
 * 動かして確かめる（シミュレーション）。押しボタン・非常停止・PLC の出力などを操作したときに、
 * どのコイル・表示灯・電磁弁・電動機に電圧がかかるかを、配線から順に求める。
 *
 * 配線チェックと動きの読み返しは「意図した動きかどうか」を判定できないので、書いた人が実際に操作して確かめられるようにする
 * （運転を押して離しても入ったままか、停止で切れるか、非常停止で止まるか、解除しただけで動かないか）。
 *
 * 求め方: 操作と、いま励磁されているコイルから、接点の開閉を決める → 電源の来ている線を求める（live.ts）→ 励磁されるコイルを求める、
 * を落ち着くまで繰り返す。切れるコイルを先に、入るコイルは 1 つずつ動かす（同時に入れようとした正転・逆転は、先の 1 台だけが入る）。
 *
 * 見ないもの: PLC のプログラム（出力は、人が ON / OFF する）、タイマーの時間（「時間がたつ」を人が進める）、接点の動作の時間差、機械的な連動、
 * セーフティリレーの中の細かい動き（安全入力がすべて入り、フィードバック・リセットのループが閉じたときに入り、安全入力が切れると切れる、とみなす）。
 */
import { functionsOf } from '../devices/resolve';
import type { Conductor } from '../devices/types';
import { liveStates, type LiveState } from './live';
import { internalLoadsOf, isManualSwitch, isMechanicalActor, loadLogic, loadName, phaseTerminalsOf, type LoadKind, type LoadLogic } from './logic';
import { CONDUCTOR_NAMES, key, netIsWired, terminalName, type Model, type Supply, type SwitchLink } from './model';
import { isAdjustableOverload } from './protection';

export interface SimControl {
  /** 操作の ID（機器名、機器名[部分]、out:<端子キー>（出力）、time:<機器名>（限時）） */
  id: string;
  /** 表示名（機器名、出力の名前） */
  label: string;
  device: string;
  /** 機器の名称・コメント */
  note: string;
  /**
   * - momentary: 押しボタン（押している間だけ動作する）
   * - toggle: 入れたままになるもの（非常停止、セレクタ、リミットスイッチ、センサーの検出）
   * - selector: 位置を選ぶスイッチ
   * - output: PLC・センサーの出力（ON / OFF）
   * - trip: サーマルリレーのトリップ
   * - timer: タイマーの限時（「時間がたつ」を進める。操作ではなく、出来事）
   */
  kind: 'momentary' | 'toggle' | 'selector' | 'output' | 'trip' | 'timer';
  /** selector の位置（つまみの並びの順。接点が閉じない位置（3 ノッチの中央など）も含む） */
  positions?: string[];
  /** selector の、はじめの位置 */
  home?: string;
  /** selector の、位置ごとに閉じる接点（電線をつないだものだけ。「1–2」のように端子で書く） */
  closes?: Record<string, string[]>;
  /** a 接点と b 接点の両方に電線をつないである（切り換わりの順で、結果が変わることがある） */
  changeover?: boolean;
  /** 動作させる・戻すときの言い方（機器名に続ける。例: 「を押す」「がトリップする」） */
  onText: string;
  offText: string;
  /** 動作させている間の、短い状態の名前（例: 押している、ON、トリップ） */
  onLabel: string;
  /** 戻しただけで機械が動き出してはいけないもの（非常停止・安全センサー・サーマルリレーのトリップ） */
  guard?: boolean;
}

/** 人が決める操作の状態 */
export interface SimInput {
  /** 動作させている操作（押している・入れている・ON にしている・トリップさせている） */
  on: ReadonlySet<string>;
  /** セレクタの位置（機器名 → 位置。なければ、はじめの位置） */
  positions?: ReadonlyMap<string, string>;
  /** 切り換わりの途中の操作（a 接点も b 接点も開いている。押しボタンは b 接点が開いてから a 接点が閉じ、離すと a 接点が開いてから b 接点が閉じる） */
  mid?: ReadonlySet<string>;
}

/** 回路が覚えている状態 */
export interface SimState {
  /** 励磁されているコイル（機器名、または 機器名[部分]） */
  coils: Set<string>;
  /** 入っている安全機器（セーフティリレーユニットなど） */
  safety: Set<string>;
  /** 限時がたった限時動作（オンディレー）のタイマー */
  elapsed: Set<string>;
  /** 接点がまだ動作したままの限時復帰（オフディレー）のタイマー */
  held: Set<string>;
}

export interface SimLoad {
  /** 機器名（機器の中の負荷は、機器名（部分）） */
  name: string;
  device: string;
  note: string;
  load: LoadKind;
  on: boolean;
  /**
   * 6 本出しの電動機の、いまの結線（電圧がかかっているとき）。star: スター結線、delta: デルタ結線、
   * partial: 3 つの巻線の一部にしか電圧がかかっていない（欠相。スター用の電磁接触器が 2 極しか短絡していない、など）
   */
  mode?: WindingMode;
  /**
   * 三相の電動機（U・V・W の 3 端子）の、いまの回る向き（3 相とも電圧がかかっているとき）。
   * forward: U・V・W に R・S・T の順（相順どおり）で来ている、reverse: 2 相が入れ替わっている。
   * 正逆転できる回路の電動機では、mode にも同じ値が入る（表示に「正転」「逆転」と出す）
   */
  direction?: 'forward' | 'reverse';
}

/** 結線・回る向きの名前 */
export type WindingMode = 'star' | 'delta' | 'partial' | 'forward' | 'reverse';
export const MODE_NAMES: Record<WindingMode, string> = { star: 'スター結線', delta: 'デルタ結線', partial: '欠相: 巻線の一部にしか電圧がかかっていません', forward: '正転', reverse: '逆転' };

export interface SimPoint {
  /** PLC の入力の名前（例: IN1.R000） */
  name: string;
  device: string;
  on: boolean;
}

export interface SimSnapshot {
  state: SimState;
  /** 動かす・表示する負荷（コイル・表示灯・ブザー・電磁弁・電動機）に、電圧がかかっているか */
  loads: SimLoad[];
  /** 電線をつないだ PLC の入力に、信号が入っているか */
  inputs: SimPoint[];
  /** 落ち着いたか（false: 入り切りを繰り返す。flutter に、繰り返しているコイル） */
  stable: boolean;
  flutter: string[];
  /** 落ち着くまでの間に、いったん切れて（入って）、元に戻ったコイル（タイマーが自分の接点で戻って、また数え始める回路など） */
  bounced: string[];
  /** 電源が来ていない PLC（電源の端子のあるユニット）。電源が切れた PLC は、出力も切れる */
  plcOff: string[];
  /** この状態で短絡する電源の導体（例: 'S相 と T相'。同時に入ると短絡する電磁接触器が、両方入っているときなど）。なければ空 */
  shorts: string[];
}

export interface Simulator {
  controls: SimControl[];
  /** 安全機器（セーフティリレーユニットなど。入っているかは SimState.safety） */
  safety: string[];
  /** 電源の端子のある PLC のユニット（電源が来ていないものは SimSnapshot.plcOff） */
  plcs: string[];
  /** 何も操作していない最初の状態 */
  start(input?: SimInput): SimSnapshot;
  /** 操作を変えたあと、落ち着くまで進める */
  step(input: SimInput, prev: SimState): SimSnapshot;
  /** タイマーの時間がたつ（限時動作は、励磁中なら接点が動作する。限時復帰は、励磁が切れていれば接点が戻る） */
  elapse(timer: string, input: SimInput, prev: SimState): SimSnapshot;
}

type Words = Pick<SimControl, 'onText' | 'offText' | 'onLabel' | 'guard'>;
const WORDS = {
  momentary: { onText: 'を押したままにする', offText: 'を離す', onLabel: '押したまま' },
  emergency: { onText: 'を押す', offText: 'を戻す（解除する）', onLabel: '押している', guard: true },
  selector: { onText: 'を切り換える', offText: 'を戻す', onLabel: '切り換え中' },
  limit: { onText: 'が動作する', offText: 'が戻る', onLabel: '動作中' },
  sensor: { onText: 'が検出する', offText: 'が検出をやめる', onLabel: '検出中' },
  ossd: { onText: 'を遮る', offText: 'を遮るのをやめる', onLabel: '遮っている', guard: true },
  output: { onText: 'を ON にする', offText: 'を OFF にする', onLabel: 'ON' },
  trip: { onText: 'がトリップする', offText: 'をリセットする', onLabel: 'トリップ', guard: true },
  other: { onText: 'を動作させる', offText: 'を戻す', onLabel: '動作中' },
  none: { onText: '', offText: '', onLabel: '' },
} satisfies Record<string, Words>;

const emptyState = (): SimState => ({ coils: new Set(), safety: new Set(), elapsed: new Set(), held: new Set() });
const copy = (s: SimState): SimState => ({ coils: new Set(s.coils), safety: new Set(s.safety), elapsed: new Set(s.elapsed), held: new Set(s.held) });
const natural = (a: string, b: string) => a.localeCompare(b, 'ja', { numeric: true });

export function createSimulator(m: Model, logic: LoadLogic[] = loadLogic(m), options: { assumeWired?: boolean } = {}): Simulator {
  const { inputsOf, stateOf } = liveStates(m);
  const root = (k: string) => m.fixed.find(k);
  // assumeWired: 電線をつないでいない接点も数える（「配線すれば操作できるもの」の一覧を作るときだけ。動かすのには使わない）
  const wired = (s: SwitchLink) => !!options.assumeWired || netIsWired(m, s.a) || netIsWired(m, s.b);
  const note = (id: string) => {
    const info = m.devices.get(id);
    return info?.device.note || info?.def.name || '';
  };

  // --- 接点を動かすもの: コイル・安全機器・人が操作するもの ---
  /** コイルの単位（機器名、または 機器名[部分]）→ コイルの端子 */
  const coilUnits = new Map<string, string[]>();
  const safetyUnits = new Set<string>();
  const controls = new Map<string, SimControl>();
  const timers = new Map<string, { on: boolean; off: boolean }>();
  const ossd = new Set([...m.supplies.values()].filter((s) => s.kind === 'ossd').map((s) => s.device));

  // PLC の出力は、負荷の条件に出てくるものだけを、操作できるものに並べる（つないだだけの予備の出力点は出さない）
  const usedOutputs = new Set(logic.flatMap((l) => l.terms.flat().map((x) => x.id)));
  const anyComplex = logic.some((l) => l.kind === 'complex');

  const unitOf = (s: SwitchLink) => (s.link.actor ? `${s.device}[${s.link.actor}]` : s.device);
  for (const s of m.switchLinks) {
    const l = s.link;
    const info = m.devices.get(s.device);
    if (!info || !wired(s) || l.safetyContact) continue;
    if (l.switch === 'output') {
      const id = `out:${s.a}`;
      const sensor = info.def.category !== 'plc';
      // センサーの出力は、PLC の入力へ行くだけでも並べる
      if (controls.has(id) || !(sensor || usedOutputs.has(id) || anyComplex)) continue;
      // センサーは機器名で呼ぶ。出力がいくつかある機器（シリンダのオートスイッチなど）は、端子の名前も付ける
      const single = m.switchLinks.filter((x) => x.device === s.device && x.link.switch === 'output' && wired(x)).length === 1;
      const label = sensor && single ? s.device : terminalName(m, s.a).split(/[\s(（]/)[0];
      controls.set(id, { id, label, device: s.device, note: info.device.comments?.[m.terminals.get(s.a)?.terminal.id ?? ''] || note(s.device), kind: 'output', ...(sensor ? { ...WORDS.sensor, onText: 'が検出する（出力 ON）', offText: 'が検出をやめる（出力 OFF）' } : WORDS.output) });
      continue;
    }
    if (l.positions?.length) {
      if (controls.has(s.device)) continue;
      // つまみの位置は、機器の定義（接点が閉じない位置も含む）から。なければ、接点（電線をつないでいないものも含む）に出てくる位置
      const all = info.def.schematic?.positions ?? [...new Set(info.r.links.flatMap((x) => x.positions ?? []))];
      // 位置ごとに閉じる接点（「位置 1 は、どの端子の間が閉じるのか」を、操作の文で言えるように）
      const closes: Record<string, string[]> = {};
      const terminalId = (k: string) => m.terminals.get(k)?.terminal.id ?? k;
      for (const x of m.switchLinks) {
        if (x.device !== s.device || !x.link.positions?.length || !wired(x) || x.link.safetyContact) continue;
        for (const pos of x.link.positions) (closes[pos] ??= []).push(`${terminalId(x.a)}–${terminalId(x.b)}`);
      }
      controls.set(s.device, { id: s.device, label: s.device, device: s.device, note: note(s.device), kind: 'selector' as const, positions: all, home: info.def.schematic?.home ?? all[0], closes, ...WORDS.none });
      continue;
    }
    const unit = unitOf(s);
    if (l.timed) {
      const t = timers.get(s.device) ?? { on: false, off: false };
      if (l.timed === 'off-delay') t.off = true;
      else t.on = true;
      timers.set(s.device, t);
    }
    if (coilUnits.has(unit) || safetyUnits.has(unit) || controls.has(unit)) continue;
    if (l.actor) {
      const part = internalLoadsOf(info).find((x) => x.id === l.actor);
      const terminals = part?.terminals ?? [];
      if (part && !isMechanicalActor(info, terminals)) coilUnits.set(unit, terminals.map((t) => key(s.device, t)));
      else controls.set(unit, { id: unit, label: `${s.device}（${(part?.label ?? l.actor).split(/[（(]/)[0]}）`, device: s.device, note: note(s.device), kind: 'trip', ...WORDS.trip });
      continue;
    }
    const manual = isManualSwitch(m, info);
    const category = info.def.category;
    if (category === 'safety' && !manual) safetyUnits.add(unit);
    else if (info.def.detects) controls.set(unit, { id: unit, label: s.device, device: s.device, note: note(s.device), kind: 'toggle', ...WORDS.sensor, onText: `が検出する（${info.def.detects}）` });
    else if (category !== 'sensor' && !manual && inputsOf(s.device).length >= 2) coilUnits.set(unit, inputsOf(s.device));
    else {
      const actuator = info.def.schematic?.actuator;
      const kind: SimControl['kind'] = isAdjustableOverload(info.def) || actuator === 'thermal' ? 'trip' : actuator === 'pushbutton' || (!actuator && category === 'control') ? 'momentary' : 'toggle';
      const words =
        kind === 'trip' ? WORDS.trip : kind === 'momentary' ? WORDS.momentary : actuator === 'emergency' || actuator === 'pull' ? WORDS.emergency : actuator === 'selector' ? WORDS.selector : actuator === 'limit' ? WORDS.limit : category === 'sensor' ? WORDS.sensor : WORDS.other;
      controls.set(unit, { id: unit, label: s.device, device: s.device, note: note(s.device), kind, ...words });
    }
  }
  // a 接点と b 接点の両方をつないだ押しボタン・スイッチ
  for (const c of controls.values()) {
    if (c.kind !== 'momentary' && c.kind !== 'toggle') continue;
    const own = m.switchLinks.filter((s) => unitOf(s) === c.id && wired(s) && !s.link.safetyContact);
    if (own.some((s) => s.link.switch === 'NO') && own.some((s) => s.link.switch === 'NC')) c.changeover = true;
  }
  // 安全センサー（OSSD 出力）: 遮ると、出力が止まる
  for (const id of ossd) if (!controls.has(id) && !safetyUnits.has(id)) controls.set(id, { id, label: id, device: id, note: note(id), kind: 'toggle', ...WORDS.ossd });
  for (const [id, t] of timers) if (coilUnits.has(id) && (t.on || t.off)) controls.set(`time:${id}`, { id: `time:${id}`, label: id, device: id, note: note(id), kind: 'timer', ...WORDS.none });

  const order: Record<SimControl['kind'], number> = { momentary: 0, toggle: 1, selector: 2, trip: 3, timer: 4, output: 5 };
  const controlList = [...controls.values()].sort((a, b) => order[a.kind] - order[b.kind] || natural(a.label, b.label));

  // --- 安全機器の端子 ---
  const safetyTerminals = new Map(
    [...safetyUnits].map((id) => {
      const r = m.devices.get(id)!.r;
      const keys = (fns: string[]) => r.terminals.filter((t) => functionsOf(t).some((f) => fns.includes(f)) && netIsWired(m, key(id, t.id))).map((t) => key(id, t.id));
      return [id, { inputs: keys(['safety-input']), loop: keys(['edm', 'reset']) }] as const;
    }),
  );

  // --- PLC の入力 ---
  const points = [...m.devices.values()]
    .filter((d) => d.def.category === 'plc')
    .flatMap((d) => [...d.r.terminals, ...d.r.pins].filter((t) => t.signal?.dir === 'in' && !functionsOf(t).length).map((t) => key(d.device.id, t.id)))
    .filter((k) => netIsWired(m, k));

  const rows = logic.filter((l) => l.actuator);
  /** 電源の端子のある PLC のユニット */
  const plcPowered = [...m.devices.values()].filter((d) => d.def.category === 'plc' && inputsOf(d.device.id).length >= 2).map((d) => d.device.id);

  /** いまの操作と状態で、接点が閉じているか */
  const closed = (s: SwitchLink, input: SimInput, st: SimState): boolean => {
    const l = s.link;
    if (l.switch === 'output') return input.on.has(`out:${s.a}`);
    if (l.positions?.length) return l.positions.includes(input.positions?.get(s.device) ?? controls.get(s.device)?.home ?? '');
    if (l.safetyContact) return true;
    const unit = unitOf(s);
    let active: boolean;
    if (safetyUnits.has(unit)) active = st.safety.has(unit);
    else if (coilUnits.has(unit)) {
      active = st.coils.has(unit);
      if (l.timed === 'on-delay') active = active && st.elapsed.has(s.device);
      // 計時している間だけ動作する接点（スターデルタ用タイマーのスター用）: 時間がたつと戻る
      if (l.timed === 'interval') active = active && !st.elapsed.has(s.device);
      if (l.timed === 'off-delay') active = active || st.held.has(s.device);
    } else {
      // 切り換わりの途中は、a 接点も b 接点も開いている
      if (input.mid?.has(unit)) return false;
      active = input.on.has(unit);
    }
    return l.switch === 'NC' ? !active : active;
  };

  const liveOf = (input: SimInput, st: SimState) => {
    const off = new Set([...ossd].filter((id) => input.on.has(id)));
    return stateOf((s) => closed(s, input, st), off);
  };
  const group = (live: LiveState, k: string) => live.uf.find(root(k));
  const lit = (live: LiveState, k: string) => live.live.has(group(live, k));
  /** 端子に、別々の電位の電源が来ている */
  const energized = (live: LiveState, terminals: string[]) => new Set(terminals.map((k) => group(live, k)).filter((g) => live.live.has(g))).size >= 2;

  /**
   * 6 本出しの電動機の巻線に電圧がかかっている: 巻線の両端に別々の電位の電源が来ている（デルタ結線）か、
   * 2 つの巻線の片側どうしがつながっていて、反対側に別々の電位の電源が来ている（スター結線）。
   * すべての巻線がそうなっていれば delta・star、一部の巻線だけなら partial（欠相）
   */
  const windingsOn = (live: LiveState, pairs: [string, string][]): WindingMode | undefined => {
    const apart = (a: string, b: string) => lit(live, a) && lit(live, b) && group(live, a) !== group(live, b);
    const delta = pairs.filter(([a, b]) => apart(a, b)).length;
    if (delta === pairs.length) return 'delta';
    const inStar = new Set<number>();
    for (let i = 0; i < pairs.length; i++) {
      for (let j = i + 1; j < pairs.length; j++) {
        for (const [x, y] of [pairs[i], [pairs[i][1], pairs[i][0]]]) {
          for (const [c, d] of [pairs[j], [pairs[j][1], pairs[j][0]]]) if (apart(x, d) && group(live, y) === group(live, c)) (inStar.add(i), inStar.add(j));
        }
      }
    }
    if (!delta && inStar.size === pairs.length) return 'star';
    return delta || inStar.size ? 'partial' : undefined;
  };

  /**
   * 三相の電動機（U・V・W の 3 端子）の回る向き。U・V・W に来ている電源の相が R・S・T の順（S・T・R、T・R・S も同じ）なら正転、
   * 2 相が入れ替わっていれば逆転。3 相がそろっていなければ、向きは決まらない
   */
  const PHASES: Conductor[] = ['R', 'S', 'T'];
  const phaseOf = (live: LiveState, k: string) => {
    const g = group(live, k);
    const found = new Set(powerSupplies.filter((x) => group(live, x.terminal) === g && PHASES.includes(x.conductor)).map((x) => x.conductor));
    return found.size === 1 ? PHASES.indexOf([...found][0]) : -1;
  };
  const directionOf = (live: LiveState, uvw: string[]): 'forward' | 'reverse' | undefined => {
    const [u, v, w] = uvw.map((k) => phaseOf(live, k));
    if (u < 0 || v < 0 || w < 0 || new Set([u, v, w]).size < 3) return undefined;
    return (v - u + 3) % 3 === 1 ? 'forward' : 'reverse';
  };
  /** 三相の電動機の行 → U・V・W の端子 */
  const uvwOf = new Map<LoadLogic, string[]>();
  for (const l of rows) {
    if (l.load !== 'motor' || l.windings) continue;
    const def = m.devices.get(l.device)?.def;
    const uvw = def ? phaseTerminalsOf(def) : [];
    if (uvw.length) uvwOf.set(l, uvw.map((t) => key(l.device, t)));
  }
  /**
   * 正逆転できる回路の電動機: 接点をすべて閉じると、U・V・W のどれかどうしがつながる（正転用と逆転用の電磁接触器が、相を入れ替えてつないである）。
   * この電動機だけ、表示に「正転」「逆転」を添える（向きを切り換えない電動機には、出さない）
   */
  const allClosed = uvwOf.size ? stateOf(() => true, new Set()) : undefined;
  const reversible = new Set([...uvwOf].filter(([, uvw]) => allClosed && new Set(uvw.map((k) => group(allClosed, k))).size < 3).map(([l]) => l.device));

  const safetyOn = (live: LiveState, id: string, was: boolean) => {
    const power = inputsOf(id);
    if (power.length >= 2 && !energized(live, power)) return false;
    const t = safetyTerminals.get(id)!;
    if (!t.inputs.length || !t.inputs.every((k) => lit(live, k))) return false;
    if (was) return true;
    // フィードバック・リセットの端子: 電源が来ているか、相手の端子と（閉じた接点を通って）つながっている
    return t.loop.every((k) => lit(live, k) || t.loop.some((x) => x !== k && group(live, x) === group(live, k)));
  };

  /** 同じ電源の、違う導体（R 相と S 相、+ と - など）が、閉じた接点を通ってつながっている */
  const powerSupplies = [...m.supplies.values()].filter((x) => x.kind === 'power' && x.conductor !== 'PE');
  const shortsOf = (live: LiveState): string[] => {
    const byGroup = new Map<string, Supply[]>();
    for (const x of powerSupplies) {
      const g = group(live, x.terminal);
      byGroup.set(g, [...(byGroup.get(g) ?? []), x]);
    }
    const out = new Set<string>();
    for (const list of byGroup.values()) {
      const same = list.filter((x) => x.device === list[0].device);
      const names = [...new Set(same.map((x) => CONDUCTOR_NAMES[x.conductor]))];
      if (names.length >= 2) out.add(names.join(' と '));
    }
    return [...out];
  };

  const settle = (input: SimInput, prev: SimState): SimSnapshot => {
    const st = copy(prev);
    const limit = 3 * (coilUnits.size + safetyUnits.size) + 12;
    const recent: string[] = [];
    const wasOn = new Set([...prev.coils, ...prev.safety]);
    let stable = false;
    let live = liveOf(input, st);
    for (let i = 0; i < limit; i++) {
      const wantSafety = new Set([...safetyUnits].filter((id) => safetyOn(live, id, st.safety.has(id))));
      const wantCoils = new Set([...coilUnits].filter(([, terminals]) => energized(live, terminals)).map(([u]) => u));
      const drops = [...[...st.safety].filter((u) => !wantSafety.has(u)).map((u) => ['safety', u] as const), ...[...st.coils].filter((u) => !wantCoils.has(u)).map((u) => ['coils', u] as const)];
      const picks = [...[...wantSafety].filter((u) => !st.safety.has(u)).map((u) => ['safety', u] as const), ...[...wantCoils].filter((u) => !st.coils.has(u)).map((u) => ['coils', u] as const)];
      if (!drops.length && !picks.length) {
        stable = true;
        break;
      }
      // 切れるものを先に、入るものは 1 つずつ
      if (drops.length) for (const [k, u] of drops) (st[k].delete(u), recent.push(u));
      else (st[picks[0][0]].add(picks[0][1]), recent.push(picks[0][1]));
      // 限時動作は、励磁が切れると戻る。限時復帰は、励磁されると接点が動作する
      for (const [id, t] of timers) {
        if (!st.coils.has(id)) st.elapsed.delete(id);
        else if (t.off) st.held.add(id);
      }
      live = liveOf(input, st);
    }
    return {
      state: st,
      loads: rows.map((l) => {
        const uvw = uvwOf.get(l);
        const direction = uvw ? directionOf(live, uvw) : undefined;
        const mode = l.windings ? windingsOn(live, l.windings) : direction && reversible.has(l.device) ? direction : undefined;
        return { name: loadName(l), device: l.device, note: note(l.device), load: l.load, on: l.windings ? !!mode : energized(live, l.terminals), ...(mode ? { mode } : {}), ...(direction ? { direction } : {}) };
      }),
      inputs: points.map((k) => ({ name: terminalName(m, k).split(/[\s(（]/)[0], device: k.split(':')[0], on: lit(live, k) })),
      stable,
      flutter: stable ? [] : [...new Set(recent.slice(-8))],
      bounced: stable ? [...new Set(recent)].filter((u) => wasOn.has(u) === (st.coils.has(u) || st.safety.has(u))) : [],
      plcOff: plcPowered.filter((id) => inputsOf(id).filter((k) => lit(live, k)).length < 2),
      shorts: shortsOf(live),
    };
  };

  return {
    controls: controlList,
    safety: [...safetyUnits].sort(natural),
    plcs: plcPowered,
    start: (input = { on: new Set() }) => settle(input, emptyState()),
    step: settle,
    elapse: (timer, input, prev) => {
      const st = copy(prev);
      const id = timer.replace(/^time:/, '');
      const t = timers.get(id);
      if (t?.on && st.coils.has(id)) st.elapsed.add(id);
      if (t?.off && !st.coils.has(id)) st.held.delete(id);
      return settle(input, st);
    },
  };
}

/** 操作の続き（いまの操作の状態と、回路の状態） */
export interface SimSession {
  on: Set<string>;
  positions: Map<string, string>;
  snap: SimSnapshot;
}

/**
 * - tap: 押しボタンは「押して離す」。ほかは、入・切の切り替え
 * - on / off: 動作させたままにする / 戻す
 * - elapse: タイマーの時間がたつ
 * - position: セレクタの位置を選ぶ
 */
export type SimAction = 'tap' | 'on' | 'off' | 'elapse' | { position: string };

export function startSession(sim: Simulator): SimSession {
  const on = new Set<string>();
  const positions = new Map<string, string>();
  return { on, positions, snap: sim.start({ on, positions }) };
}

/**
 * 名前から、操作できるものを探す（表示名・操作の ID → 機器名 → 出力の番号 → タイマーの機器名 の順。大文字・小文字は区別しない）。
 * 1 つに決まらなければ undefined
 */
export function findControl(sim: Simulator, name: string): SimControl | undefined {
  const lower = name.toLowerCase();
  const hit = (f: (c: SimControl) => boolean) => {
    const found = sim.controls.filter(f);
    return found.length === 1 ? found[0] : undefined;
  };
  return (
    hit((c) => c.label.toLowerCase() === lower || c.id.toLowerCase() === lower) ??
    hit((c) => c.kind !== 'timer' && c.device.toLowerCase() === lower) ??
    hit((c) => c.kind === 'output' && c.label.split('.').pop()!.toLowerCase() === lower) ??
    hit((c) => c.device.toLowerCase() === lower)
  );
}

/** 操作を書くときの名前（サーマルリレーのトリップは機器名、ほかは表示名） */
export const controlName = (c: SimControl) => (c.kind === 'trip' ? c.device : c.label);

/** 操作の書き方の、符号・名前・位置（`+EMG1` → +・EMG1、`COS1=2` → COS1・2） */
export function splitOperation(op: string): { sign: '+' | '-' | ''; name: string; position?: string } {
  const eq = /^([^=]+)=(.+)$/.exec(op);
  if (eq) return { sign: '', name: eq[1], position: eq[2] };
  const sign = op.startsWith('+') ? '+' : op.startsWith('-') ? '-' : '';
  return { sign, name: op.slice(sign.length) };
}

/**
 * 操作の書き方（コマンドの sim と、図面に書く「動きの期待」で同じ）を読む。
 * - `PB2`: 押しボタンは押して離す。タイマーは時間がたつ。ほかは入・切の切り替え
 * - `+EMG1` / `-EMG1`: 動作させたままにする / 戻す
 * - `COS1=2`: 切り換えスイッチの位置を選ぶ
 * 読めなければ、理由（error）を返す
 */
export function parseOperation(sim: Simulator, op: string): { control: SimControl; action: SimAction } | { error: string } {
  const { sign, name, position } = splitOperation(op);
  const c = findControl(sim, name);
  if (!c) {
    const names = [...new Set(sim.controls.map(controlName))];
    return { error: `操作できるもの "${name}" が見つかりません。この図面で操作できるもの: ${names.length ? `${names.slice(0, 30).join('・')}${names.length > 30 ? ' …' : ''}` : 'なし'}（コイルで動くリレー・電磁接触器は、直接は操作できません）` };
  }
  if (c.kind === 'selector') {
    if (position === undefined || !c.positions!.includes(position)) return { error: `${c.label} は、位置を選びます（${c.positions!.map((x) => `${c.label}=${x}`).join('、')}）` };
    return { control: c, action: { position } };
  }
  if (position !== undefined) return { error: `${c.label} は切り換えスイッチではないので、位置（=${position}）は書けません（${c.kind === 'timer' ? `${c.label} と書くと、時間がたったことにします` : `${controlName(c)}、+${controlName(c)}、-${controlName(c)} のどれかを書きます`}）` };
  return { control: c, action: c.kind === 'timer' ? 'elapse' : sign === '+' ? 'on' : sign === '-' ? 'off' : 'tap' };
}

/** 操作を、書き方に戻す（画面で行った操作を「動きの期待」として保存するとき） */
export function operationText(c: SimControl, action: SimAction): string {
  if (typeof action === 'object') return `${c.label}=${action.position}`;
  if (c.kind === 'timer' || action === 'tap' || action === 'elapse') return controlName(c);
  return `${action === 'on' ? '+' : '-'}${controlName(c)}`;
}

/** 2 つの状態の間で、電圧がかかるようになった・かからなくなった負荷 */
export function changeText(before: SimSnapshot, after: SimSnapshot): string {
  const was = new Set(before.loads.filter((l) => l.on).map((l) => l.name));
  const is = new Set(after.loads.filter((l) => l.on).map((l) => l.name));
  // 6 本出しの電動機は、入るときに結線（スター・デルタ）を添え、入ったまま結線が変わったら「切り換わる」と言う
  const up = after.loads.filter((l) => l.on && !was.has(l.name)).map((l) => (l.mode ? `${l.name}（${MODE_NAMES[l.mode]}）` : l.name));
  const down = before.loads.filter((l) => l.on && !is.has(l.name)).map((l) => l.name);
  const modeWas = new Map(before.loads.filter((l) => l.on && l.mode).map((l) => [l.name, l.mode!]));
  const turned = after.loads.filter((l) => l.on && l.mode && modeWas.has(l.name) && modeWas.get(l.name) !== l.mode).map((l) => `${l.name}（${MODE_NAMES[modeWas.get(l.name)!]} → ${MODE_NAMES[l.mode!]}）`);
  if (!up.length && !down.length && !turned.length) return '変わらない';
  return [up.length ? `入る: ${up.join('・')}` : '', down.length ? `切れる: ${down.join('・')}` : '', turned.length ? `切り換わる: ${turned.join('・')}` : ''].filter(Boolean).join(' / ');
}

/** 操作を 1 つ行う。戻り値の text は、何をして、何が変わったか */
export function operate(sim: Simulator, session: SimSession, c: SimControl, action: SimAction): { session: SimSession; text: string } {
  const on = new Set(session.on);
  const positions = new Map(session.positions);
  const input = () => ({ on: new Set(on), positions: new Map(positions) });
  const before = session.snap;
  if (c.kind === 'selector') {
    const now = positions.get(c.device) ?? c.home ?? c.positions![0];
    const pos = typeof action === 'object' ? action.position : c.positions![(c.positions!.indexOf(now) + 1) % c.positions!.length];
    // つまみは、間の位置を通って動く（3 ノッチの 1 → 2 は、中央の 0 を通る）
    const via = selectorPath(c, now, pos);
    let snap = before;
    for (const p of via) {
      positions.set(c.device, p);
      snap = sim.step(input(), snap.state);
    }
    const through = via.slice(0, -1);
    // その位置で閉じる接点（端子）を添える: 「位置 1 を選ぶと、どの接点が閉じるのか」が、配線を直すときの手がかりになる
    const closed = c.closes?.[pos]?.length ? `接点 ${c.closes[pos].join('・')} が閉じる` : '';
    const notes = [closed, through.length ? `${through.join('・')} を通る` : ''].filter(Boolean).join('。');
    return { session: { on, positions, snap }, text: `${c.label} を ${pos} にする${notes ? `（${notes}）` : ''} → ${via.length ? changeText(before, snap) : 'いまもこの位置です（変わらない）'}` };
  }
  if (c.kind === 'timer') {
    const snap = sim.elapse(c.id, input(), before.state);
    // タイマーが切り換わった結果、自分のコイルが切れて戻り、また数え始める（設定時間ごとに繰り返す。フリッカー回路、または誤り）
    const again = snap.bounced.includes(c.device);
    const others = snap.bounced.filter((u) => u !== c.device).map((u) => u.split('[')[0]);
    const repeat = again ? `（${c.device} が切り換わると、${others.length ? `${[...new Set(others)].join('・')} がいったん切り換わって ` : ''}${c.device} のコイルが切れて戻り、また時間を数え始めます。時間がたつたびに、これを繰り返します）` : '';
    return { session: { on, positions, snap }, text: `${c.label} の時間がたつ → ${changeText(before, snap)}${repeat}` };
  }
  if (c.kind === 'momentary' && action === 'tap') {
    on.add(c.id);
    const pressed = sim.step(input(), before.state);
    const race1 = raceNote(sim, c, input(), before, pressed);
    on.delete(c.id);
    const snap = sim.step(input(), pressed.state);
    const race2 = race1 ? '' : raceNote(sim, c, input(), pressed, snap);
    const after = changeText(pressed, snap);
    // 押している間に入ったもののうち、離しても入ったままのもの（一部だけが切れるときに、残るものを言う。「切れる: RY1」だけでは、自己保持がないように読める）
    const was = new Set(before.loads.filter((l) => l.on).map((l) => l.name));
    const still = new Set(snap.loads.filter((l) => l.on).map((l) => l.name));
    const kept = pressed.loads.filter((l) => l.on && !was.has(l.name) && still.has(l.name)).map((l) => l.name);
    const dropped = pressed.loads.some((l) => l.on && !still.has(l.name));
    const keep = dropped && kept.length ? `（${kept.join('・')} は入ったまま）` : '';
    return {
      session: { on, positions, snap },
      text: `${c.label} を押して離す → 押している間 ${changeText(before, pressed)}${pressed.stable ? '' : `（${pressed.flutter.join('・')} が入り切りを繰り返す）`}、離したあと ${after === '変わらない' ? 'そのまま' : after}${keep}${race1 || race2}`,
    };
  }
  const to = action === 'on' ? true : action === 'off' ? false : !on.has(c.id);
  if (to) on.add(c.id);
  else on.delete(c.id);
  const snap = sim.step(input(), before.state);
  let change = changeText(before, snap) + raceNote(sim, c, input(), before, snap);
  // 非常停止・安全センサー・サーマルリレーを戻したとき: 戻しただけで機械が動き出さないかを言う
  if (!to && c.guard) {
    const how = c.kind === 'trip' ? 'リセットした' : '戻した';
    const was = new Set(before.loads.filter((l) => l.on).map((l) => l.name));
    const started = snap.loads.filter((l) => l.on && !was.has(l.name) && l.load !== 'lamp' && l.load !== 'buzzer').map((l) => l.name);
    const outputs = sim.controls.filter((x) => x.kind === 'output' && on.has(x.id) && x.onLabel === 'ON').map((x) => x.label);
    if (started.length)
      change += outputs.length
        ? `（${how}だけで動き出します: ${started.join('・')}。PLC の出力 ${outputs.join('・')} を ON にしたままのときです。PLC のプログラムで、止めている間は出力を切ります）`
        : `（${how}だけで動き出します: ${started.join('・')}。運転の操作をやり直すまで動かない回路にします）`;
    else if (change === '変わらない') change = `変わらない（${how}だけでは動き出しません）`;
  }
  return { session: { on, positions, snap }, text: `${c.label} ${to ? c.onText : c.offText} → ${change}` };
}

/** つまみを from から to へ回すときに通る位置（from は含めず、to を含める。同じ位置なら空） */
export function selectorPath(c: SimControl, from: string, to: string): string[] {
  const all = c.positions ?? [];
  const i = all.indexOf(from);
  const j = all.indexOf(to);
  if (i < 0 || j < 0) return from === to ? [] : [to];
  return i <= j ? all.slice(i + 1, j + 1) : all.slice(j, i).reverse();
}

/**
 * a 接点と b 接点の両方をつないだ押しボタン・スイッチ: 接点は同時には切り換わらない（開くほうが先。両方開いている間がある）。
 * その間にリレー・電磁接触器が落ちるかどうかで結果が変わる回路なら、そのことを言う。
 * 表示する結果は「同時に切り換わった（その間には落ちない）」ほう。
 */
function raceNote(sim: Simulator, c: SimControl, input: SimInput, before: SimSnapshot, after: SimSnapshot): string {
  if (!c.changeover || !after.stable) return '';
  const mid = sim.step({ ...input, mid: new Set([c.id]) }, before.state);
  const slow = sim.step(input, mid.state);
  const names = (s: SimSnapshot) => s.loads.filter((l) => l.on).map((l) => l.name);
  const a = new Set(names(after));
  const b = new Set(names(slow));
  const differ = [...new Set([...a, ...b])].filter((n) => a.has(n) !== b.has(n));
  if (!differ.length) return '';
  const on = differ.filter((n) => b.has(n));
  const off = differ.filter((n) => !b.has(n));
  const other = [on.length ? `${on.join('・')} が入り` : '', off.length ? `${off.join('・')} が切れ` : ''].filter(Boolean).join('、');
  return `（※ ${c.label} の a 接点と b 接点は同時には切り換わりません。切り換わる間にリレー・電磁接触器が落ちると、${other}ます。接点の早さで結果が変わる回路です）`;
}

/**
 * 入っていない安全機器（セーフティリレーユニットなど）と、押せば入る押しボタン（リセット）。
 * 最初の状態で何も動かないときに、最初の一手が分かるようにする
 */
export function safetyHints(sim: Simulator, session: SimSession): { device: string; resets: SimControl[]; text: string }[] {
  const out: { device: string; resets: SimControl[]; text: string }[] = [];
  for (const id of sim.safety) {
    if (session.snap.state.safety.has(id)) continue;
    const resets = sim.controls.filter((c) => {
      if (c.kind !== 'momentary' || session.on.has(c.id)) return false;
      return sim.step({ on: new Set([...session.on, c.id]), positions: session.positions }, session.snap.state).state.safety.has(id);
    });
    const names = resets.map((c) => (c.note ? `${c.label}（${c.note}）` : c.label)).join('・');
    if (resets.length) out.push({ device: id, resets, text: `${id} は入っていません。${names}${names.endsWith('）') ? '' : ' '}を押すと入ります` });
  }
  return out;
}
