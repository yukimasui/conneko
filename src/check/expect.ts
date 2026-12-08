/**
 * 動きの期待（図面の settings.expect。配線言語の `expect "名前" { 操作 => 状態 }`）を確かめる。
 *
 * 配線チェックは、設計の意図が分からないので「動きが意図どおりか」は判定しない。
 * 意図を「この操作をしたら、これに電圧がかかる（かからない）」と図面に書いておけば、
 * 「動かして確かめる」（simulate.ts）で同じ操作を行って、そのとおりになるかを確かめられる。
 *
 * - 1 つの期待は、何も操作していない状態から始め、行を上から順に、前の行の続きとして動かす。
 * - 名前・書き方の誤り（操作できるものにない、など）は expect-invalid、動きが合わなければ expect-failed。
 *   合わなかった行より後は動かさない（前提が崩れているので、1 つの期待につき最初の 1 行だけを知らせる）。
 */
import type { ExpectCase, ExpectState } from '../model/diagram';
import { internalLoadsOf, isMechanicalActor, loadLogic, loadName, phaseTerminalsOf, windingsOf, type LoadLogic } from './logic';
import { key, netIsWired, type DeviceInfo, type Model, type Push } from './model';
import { createSimulator, findControl, MODE_NAMES, operate, parseOperation, splitOperation, startSession, type SimAction, type SimControl, type SimSession, type SimSnapshot, type Simulator } from './simulate';

export interface ExpectStepResult {
  /** 行った操作の文（「PB2 を押して離す → 入る: MC1」）。操作のない行は空 */
  did: string[];
  /** 名前・書き方の誤り */
  invalid: string[];
  /** 図面にあるが、まだ電線をつないでいないので、操作できない・状態を見られないもの（機器名） */
  unwired: string[];
  /** 期待と合わなかった所 */
  failed: string[];
  /** 合わなかった所に関わる機器 */
  devices: string[];
  /** この行のあとに電圧がかかっているもの（動かした行だけ） */
  on: string[];
  /** 動かしたか（名前の誤りがある期待と、合わなかった行より後は、動かさない） */
  ran: boolean;
}

export interface ExpectResult {
  name: string;
  /** すべての行が、書いたとおりになった */
  ok: boolean;
  /** 名前は合っているが、配線がまだなので確かめていない（配線の途中の図面） */
  unwired: boolean;
  steps: ExpectStepResult[];
}

const STATE_TEXT: Record<ExpectState, string> = {
  on: 'on（電圧がかかる）',
  off: 'off（電圧がかからない）',
  star: 'star（スター結線で電圧がかかる）',
  delta: 'delta（デルタ結線で電圧がかかる）',
  forward: 'forward（正転の向きで電圧がかかる）',
  reverse: 'reverse（逆転の向きで電圧がかかる）',
};
const DIRECTION_NAMES = { forward: '正転', reverse: '逆転' } as const;
const INPUT_TEXT: Record<'on' | 'off', string> = { on: 'on（信号が入る）', off: 'off（信号が入らない）' };

/** 状態を見るもの（負荷・PLC の入力・安全機器） */
type Watch =
  | { kind: 'load'; names: string[]; devices: string[]; windings: boolean; threePhase: boolean }
  | { kind: 'input'; name: string; device: string }
  | { kind: 'safety'; id: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** いま電圧がかかっているものの一覧（6 本出しの電動機は、結線も添える） */
export const onLoads = (snap: SimSnapshot) => snap.loads.filter((l) => l.on).map((l) => (l.mode ? `${l.name}（${MODE_NAMES[l.mode]}）` : l.name));

/** 動きの期待を、順に動かして確かめる */
export function runExpect(m: Model, cases: ExpectCase[], logic: LoadLogic[] = loadLogic(m), sim: Simulator = createSimulator(m, logic)): ExpectResult[] {
  if (!cases.length) return [];
  const first = sim.start();
  const sixLead = new Set(logic.filter((l) => l.windings).map((l) => loadName(l)));
  /** 三相の電動機（U・V・W の 3 端子。回る向きを forward・reverse で書ける） */
  const threePhase = new Set(logic.filter((l) => l.load === 'motor' && !l.windings && phaseTerminalsOf(m.devices.get(l.device)?.def ?? {}).length).map((l) => l.device));

  const watchOf = (name: string): Watch | undefined => {
    const byName = first.loads.filter((l) => l.name === name);
    const loose = byName.length ? byName : first.loads.filter((l) => same(l.name, name));
    // 機器名で書いたとき: その機器の負荷（機器の中にいくつかあるときは、どれかに電圧がかかっていれば on）
    const loads = loose.length ? loose : first.loads.filter((l) => same(l.device, name));
    if (loads.length) return { kind: 'load', names: loads.map((l) => l.name), devices: [...new Set(loads.map((l) => l.device))], windings: loads.some((l) => sixLead.has(l.name)), threePhase: loads.some((l) => threePhase.has(l.device)) };
    const input = first.inputs.find((x) => x.name === name) ?? first.inputs.find((x) => same(x.name, name));
    if (input) return { kind: 'input', name: input.name, device: input.device };
    const safety = sim.safety.find((id) => same(id, name));
    return safety ? { kind: 'safety', id: safety } : undefined;
  };
  const watchable = () => [...new Set([...first.loads.map((l) => l.name), ...sim.safety, ...first.inputs.map((x) => x.name)])];

  // --- 配線の途中の図面: 名前は図面にあるが、まだ電線をつないでいないもの ---
  const deviceOf = (name: string) => {
    const base = name.split(/[.（(\[]/)[0];
    return [...m.devices.values()].find((info) => same(info.device.id, base));
  };
  /** 電線をつなげば、状態を見られる機器か（コイル・表示灯・ブザー・電動機・電磁弁、PLC の入力ユニット） */
  const canBeWatched = (info: DeviceInfo) =>
    windingsOf(info.def).length > 0 ||
    internalLoadsOf(info).some((l) => !isMechanicalActor(info, l.terminals)) ||
    !!info.def.schematic?.elements?.length ||
    ['contactor', 'valve', 'motor', 'plc'].includes(info.def.category);
  const hasOpenTerminal = (info: DeviceInfo) => info.r.terminals.some((t) => !netIsWired(m, key(info.device.id, t.id)));
  /** 電線をつないだとしたら操作できるもの（名前の確かめにだけ使う） */
  let whenWired: Simulator | undefined;
  const unwiredOp = (name: string) => !findControl(sim, name) && !!deviceOf(name) && !!findControl((whenWired ??= createSimulator(m, logic, { assumeWired: true })), name);
  const unwiredWatch = (name: string) => {
    const info = deviceOf(name);
    return !!info && canBeWatched(info) && hasOpenTerminal(info);
  };

  /** 期待と合っていなければ、その文 */
  const mismatch = (name: string, w: Watch, want: ExpectState, snap: SimSnapshot): string | undefined => {
    if (w.kind === 'load') {
      const loads = snap.loads.filter((l) => w.names.includes(l.name));
      const on = loads.filter((l) => l.on);
      const mode = on.find((l) => l.mode)?.mode;
      const direction = on.find((l) => l.direction)?.direction;
      const ok = want === 'on' ? on.length > 0 : want === 'off' ? on.length === 0 : want === 'forward' || want === 'reverse' ? direction === want : mode === want;
      if (ok) return undefined;
      const how = mode ? MODE_NAMES[mode] : direction ? DIRECTION_NAMES[direction] : want === 'forward' || want === 'reverse' ? '3 相がそろっていないので、向きは決まりません' : '';
      const now = on.length ? `電圧がかかっています${how ? `（${how}）` : ''}` : '電圧がかかっていません';
      return `${name} は ${STATE_TEXT[want]}のはずですが、${now}`;
    }
    if (w.kind === 'input') {
      const on = !!snap.inputs.find((x) => x.name === w.name)?.on;
      return on === (want === 'on') ? undefined : `${name} は ${INPUT_TEXT[want as 'on' | 'off']}のはずですが、${on ? '信号が入っています' : '信号が入っていません'}`;
    }
    const on = snap.state.safety.has(w.id);
    return on === (want === 'on') ? undefined : `${name} は ${want === 'on' ? 'on（入っている）' : 'off（入っていない）'}のはずですが、${on ? '入っています' : '入っていません'}`;
  };

  return cases.map((c): ExpectResult => {
    // 先に、名前・書き方を確かめる（誤りがあれば、この期待は動かさない）
    const plans = c.steps.map((step) => {
      const invalid: string[] = [];
      const unwired: string[] = [];
      const ops: { control: SimControl; action: SimAction }[] = [];
      for (const op of step.do) {
        const r = parseOperation(sim, op);
        if (!('error' in r)) ops.push(r);
        else if (unwiredOp(splitOperation(op).name)) unwired.push(deviceOf(splitOperation(op).name)!.device.id);
        else invalid.push(r.error);
      }
      const sees: { name: string; watch: Watch; want: ExpectState }[] = [];
      for (const [name, want] of Object.entries(step.see)) {
        const watch = watchOf(name);
        if (!watch && unwiredWatch(name)) {
          unwired.push(deviceOf(name)!.device.id);
        } else if (!watch) {
          const all = watchable();
          invalid.push(`"${name}" は、状態を見られるもの（電線をつないだコイル・表示灯・電磁弁・電動機と、PLC の入力）にありません。この図面で書けるもの: ${all.length ? `${all.slice(0, 30).join('・')}${all.length > 30 ? ' …' : ''}` : 'なし'}`);
        } else if ((want === 'star' || want === 'delta') && !(watch.kind === 'load' && watch.windings)) {
          invalid.push(`${name} は 6 本出しの電動機ではないので、${want} は書けません（on か off を書きます）`);
        } else if ((want === 'forward' || want === 'reverse') && !(watch.kind === 'load' && watch.threePhase)) {
          invalid.push(`${name} は三相の電動機（端子 U・V・W）ではないので、${want} は書けません（on か off を書きます。6 本出しの電動機は star・delta）`);
        } else sees.push({ name, watch, want });
      }
      if (!Object.keys(step.see).length) invalid.push('操作のあとの状態が書かれていません（PB2 => MC1 on のように、=> のあとに「名前 状態」を書きます）');
      return { invalid, unwired: [...new Set(unwired)], ops, sees };
    });
    const valid = plans.every((p) => !p.invalid.length && !p.unwired.length);
    let session: SimSession = startSession(sim);
    let broken = !valid;
    const steps = plans.map((p): ExpectStepResult => {
      if (broken) return { did: [], invalid: p.invalid, unwired: p.unwired, failed: [], devices: [], on: [], ran: false };
      const did: string[] = [];
      const failed: string[] = [];
      const devices: string[] = [];
      for (const { control, action } of p.ops) {
        const r = operate(sim, session, control, action);
        session = r.session;
        did.push(r.text);
      }
      const snap = session.snap;
      for (const s of p.sees) {
        const text = mismatch(s.name, s.watch, s.want, snap);
        if (!text) continue;
        failed.push(text);
        devices.push(...(s.watch.kind === 'load' ? s.watch.devices : s.watch.kind === 'input' ? [s.watch.device] : [s.watch.id]));
      }
      // 落ち着かない・短絡する状態は、どんな意図でも誤り（期待が合っているように見えても知らせる）
      if (!snap.stable) failed.push(`${snap.flutter.join('・')} が入り切りを繰り返して、落ち着きません`);
      if (snap.shorts.length) failed.push(`この状態では短絡します（${snap.shorts.join('、')} がつながっています）`);
      if (failed.length) broken = true;
      return { did, invalid: [], unwired: [], failed, devices: [...new Set(devices)], on: onLoads(snap), ran: true };
    });
    return { name: c.name, ok: steps.every((s) => s.ran && !s.failed.length), unwired: !valid && plans.every((p) => !p.invalid.length), steps };
  });
}

/** 行の呼び方（「2 番目（PB1 → TR1）」。操作のない行は「はじめの状態」など） */
const stepLabel = (c: ExpectCase, j: number) => {
  const ops = c.steps[j].do;
  return `${j + 1} 番目（${ops.length ? `操作 ${ops.join(' ')}` : j === 0 ? '何も操作していない、はじめの状態' : '操作なし'}）`;
};

/** 動きの期待と合わない所を、指摘にする */
export function checkExpect(m: Model, push: Push, cases: ExpectCase[] | undefined, logic: LoadLogic[]) {
  if (!cases?.length) return;
  const results = runExpect(m, cases, logic);
  results.forEach((r, i) => {
    const c = cases[i];
    if (r.unwired) {
      // 配線の途中: 名前は合っているので、行ごとには言わず、期待 1 つにつき 1 つだけ知らせる（最初にそういう名前が出てくる行に付ける）
      const names = [...new Set(r.steps.flatMap((s) => s.unwired))];
      push({
        severity: 'error',
        rule: 'expect-unwired',
        message: `動きの期待「${c.name}」は、まだ確かめられません: ${names.join('・')} に、まだ電線がつながっていません（押しボタン・スイッチは接点の両側、コイル・表示灯・電動機は両方の端子。配線すると、書いたとおりに動くかを確かめます。期待の行は、書き換えなくてかまいません）`,
        devices: names,
        wires: [],
        key: `expect-unwired:${i}`,
        expect: { case: i, step: r.steps.findIndex((s) => s.unwired.length) },
      });
      return;
    }
    r.steps.forEach((s, j) => {
      if (s.invalid.length) {
        push({
          severity: 'error',
          rule: 'expect-invalid',
          message: `動きの期待「${c.name}」の ${stepLabel(c, j)}: ${s.invalid.join('。')}（書き方を直すまで、この期待は確かめていません）`,
          devices: [],
          wires: [],
          key: `expect-invalid:${i}:${j}`,
          expect: { case: i, step: j },
        });
      }
      if (s.failed.length) {
        // そこまでに行った操作（同じ操作を「動かして確かめる」・sim で 1 つずつ見られるように）
        const done = c.steps.slice(0, j + 1).flatMap((x) => x.do);
        const rest = c.steps.length - j - 1;
        push({
          severity: 'error',
          rule: 'expect-failed',
          message:
            `動きの期待「${c.name}」の ${stepLabel(c, j)}: ${s.failed.join('。')}。` +
            `${s.did.length ? `この行の動き: ${s.did.join('、')}。` : ''}このとき電圧がかかっているもの: ${s.on.length ? s.on.join('・') : 'なし'}` +
            `（配線か、期待の書き方のどちらかを直します。${done.length ? `はじめからの操作は ${done.join(' ')}。` : ''}「動かして確かめる」で同じ操作をすると、1 つずつ見られます${rest > 0 ? `。この後の ${rest} 行は、ここが合ってから確かめます` : ''}）`,
          devices: s.devices,
          wires: [],
          key: `expect-failed:${i}:${j}`,
          expect: { case: i, step: j },
        });
      }
    });
  });
}

/** 状態の書き方（電圧がかかっていなければ off。6 本出しの電動機は、結線が分かれば star・delta。正逆転できる電動機は、向きが分かれば forward・reverse） */
const stateOfLoad = (l: { on: boolean; mode?: string }): ExpectState => (!l.on ? 'off' : l.mode === 'star' || l.mode === 'delta' || l.mode === 'forward' || l.mode === 'reverse' ? l.mode : 'on');

/**
 * 画面で行った操作と、その結果を、動きの期待にする（「この動きでよい」と確かめた人が、図面に残す）。
 * 行は操作 1 つにつき 1 つ。状態は、操作のどこかで変わったもの（負荷と PLC の入力）を、行ごとに書く。
 * 何も変わらなかったとき（非常停止を戻しても動かない、など）は、すべての負荷の状態を書く
 */
export function recordExpect(name: string, first: SimSnapshot, history: { op: string; snap: SimSnapshot }[]): ExpectCase {
  const snaps = [first, ...history.map((h) => h.snap)];
  const states = (s: SimSnapshot) => new Map<string, ExpectState>([...s.loads.map((l) => [l.name, stateOfLoad(l)] as const), ...s.inputs.map((x) => [x.name, x.on ? 'on' : 'off'] as const)]);
  const all = snaps.map(states);
  const changed = new Set<string>();
  for (let i = 1; i < all.length; i++) for (const [k, v] of all[i]) if (all[i - 1].get(k) !== v) changed.add(k);
  const watched = changed.size ? [...all[0].keys()].filter((k) => changed.has(k)) : first.loads.map((l) => l.name);
  return {
    name,
    steps: history.map((h, i) => ({ do: [h.op], see: Object.fromEntries(watched.map((k) => [k, all[i + 1].get(k) ?? 'off'])) })),
  };
}

/** 動きの期待の 1 行を、配線言語と同じ形の文字にする（一覧に出す） */
export const stepText = (step: ExpectCase['steps'][number]) => `${[...step.do, '=>'].join(' ')} ${Object.entries(step.see).map(([k, v]) => `${k} ${v}`).join(', ')}`;

/** 確かめた結果のまとめ（例: 「動きの期待 3 件: すべて書いたとおりに動きます」）。期待がなければ undefined */
export function expectSummary(results: ExpectResult[]): string | undefined {
  if (!results.length) return undefined;
  const ok = results.filter((r) => r.ok).length;
  if (ok === results.length) return `動きの期待 ${results.length} 件: すべて書いたとおりに動きます`;
  const names = (list: ExpectResult[]) => list.map((r) => `「${r.name}」`).join('、');
  const unwired = results.filter((r) => r.unwired);
  const bad = results.filter((r) => !r.ok && !r.unwired);
  return [
    `動きの期待 ${results.length} 件のうち、`,
    [bad.length ? `${bad.length} 件が合いません（${names(bad)}）` : '', unwired.length ? `${unwired.length} 件は、配線がまだなので確かめていません（${names(unwired)}）` : ''].filter(Boolean).join('。'),
  ].join('');
}
