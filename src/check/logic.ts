/**
 * 動きの読み返し。負荷（コイル・表示灯・ブザー・電磁弁・電動機など）ごとに、
 * 「どの接点・出力が閉じたときに電圧がかかるか」を、接点の組み合わせ（かつ・または）で書き出す。
 *
 * 配線チェックは回路の動き（シーケンス）の正しさを判定できないので、図面から読み取れる条件をそのまま見せて、
 * 意図と合っているかを人（と AI）が確かめられるようにする。
 *
 * 求め方: 負荷の端子から、電線・常時導通の経路（m.fixed）をひとまとまりとし、接点・出力（m.switchLinks）を辺として、
 * 電源のあるまとまりまでの経路をすべて求める。負荷の両端が別々の極に届く経路の組が、電圧のかかる条件になる。
 *
 * 見ないもの: タイマーの時間、PLC のプログラム（出力は「ON のとき」という条件として書く）、機械的な連動、電源装置そのものが入っているか。
 */
import { functionsOf } from '../devices/resolve';
import { coilSurgeSuppressed, hasInductiveCoil } from '../devices/surge';
import type { TerminalFunction } from '../devices/types';
import { key, netIsWired, terminalName, type DeviceInfo, type Model, type Push, type SwitchLink } from './model';
import { isAdjustableOverload } from './protection';

export interface LogicLiteral {
  /** 同じ条件をまとめる ID */
  id: string;
  /** 表示（例: PB1(b)、MC1(a)、OUT1.R200(出力)） */
  text: string;
  /** 条件を作る機器 */
  device: string;
  /** 反対の条件の ID（a 接点と b 接点。同じ項に両方あれば成り立たない） */
  opposite?: string;
  /** a 接点・b 接点（出力・セレクタの位置などは undefined） */
  contact?: 'a' | 'b';
  /** 機器の中の、別々に動く部分で動く接点（電磁開閉器のサーマルの接点など） */
  actor?: string;
  /** 限時接点 */
  timed?: boolean;
  /** 電圧で動くコイルでなく、機械的に動く部分の接点（電磁開閉器のサーマルリレーの接点。コイルの条件は添えない） */
  mechanical?: boolean;
}

export interface LoadLogic {
  /** 負荷の機器 ID */
  device: string;
  /** 機器の中の負荷の名前（リレーターミナルのリレーなど。機器全体なら undefined） */
  part?: string;
  /** 負荷の端子（端子キー） */
  terminals: string[];
  /**
   * - always: 接点を通らずに、電源につながっている
   * - never: どの接点を閉じても、電源に届かない
   * - when: 条件つき（terms）
   * - complex: 経路が多く、まとめられない
   */
  kind: 'always' | 'never' | 'when' | 'complex';
  /** 積の和。どれか 1 つの項の条件がすべて成り立つと、電圧がかかる */
  terms: LogicLiteral[][];
  /** 読み返しの文 */
  text: string;
  /** 動かす・表示するための負荷（コイル・表示灯・ブザー・電磁弁・電動機）。電源装置・PLC・センサーの電源は false */
  actuator: boolean;
  /** 負荷の種類（記号の要素から。コイルは、電磁接触器・リレー・電磁弁のコイル） */
  load: LoadKind;
  /** つながる電源の種類（届く経路がないときは undefined） */
  system?: 'AC' | 'DC';
  /**
   * 6 本出しの電動機の巻線（両端の端子キー）。電圧がかかるのは、巻線の両端が別々の極につながるとき（デルタ結線）か、
   * 2 つの巻線の片側どうしがつながって、反対側が別々の極につながるとき（スター結線）
   */
  windings?: [string, string][];
}

/**
 * 6 本出しの電動機の巻線（端子 ID の組）。記号の要素 motor の端子が 6 つのもの: 巻線 i は terminals[i]–terminals[i + 3]
 * （U1–U2、V1–V2、W1–W2）。巻線のない機器は空
 */
export function windingsOf(def: { schematic?: { elements?: { kind: string; terminals: string[] }[] } }): [string, string][] {
  const e = def.schematic?.elements?.find((x) => x.kind === 'motor' && x.terminals.length === 6);
  return e ? [0, 1, 2].map((i) => [e.terminals[i], e.terminals[i + 3]] as [string, string]) : [];
}

/**
 * 三相の電動機の端子（U・V・W の順）。記号の要素 motor の端子が 3 つのもの。回る向き（正転・逆転）を、ここに来ている相の順で決める。
 * 三相の電動機でない機器は空
 */
export function phaseTerminalsOf(def: { schematic?: { elements?: { kind: string; terminals: string[] }[] } }): string[] {
  return def.schematic?.elements?.find((x) => x.kind === 'motor' && x.terminals.length === 3)?.terminals ?? [];
}

export type LoadKind = 'coil' | 'lamp' | 'motor' | 'buzzer' | 'other';

const MAX_DEPTH = 12;
const MAX_PATHS = 48;
const MAX_STEPS = 20000;
const MAX_TERMS = 64;

interface Edge {
  to: string;
  lit: LogicLiteral;
}
interface Path {
  /** 届いた電源の極（'DC+'、'ACR' など） */
  pole: string;
  lits: LogicLiteral[];
}

/** 機器の中の負荷（internalLoads）。パラメータで変わるものは、その機器の値で求める */
export function internalLoadsOf(info: DeviceInfo | undefined) {
  if (!info) return [];
  const { def, r } = info;
  return typeof def.internalLoads === 'function' ? def.internalLoads(r.params) : (def.internalLoads ?? []);
}

/**
 * 電気の負荷でない動作の単位か（電磁開閉器のサーマルリレーのトリップなど）。
 * 接点の両端をそのまま端子にした internalLoads は、接点を別に動かすための目印で、電圧をかけて動かすコイルではない。
 */
export function isMechanicalActor(info: DeviceInfo, terminals: readonly string[]): boolean {
  return info.r.links.some((l) => !!l.switch && terminals.includes(l.from) && terminals.includes(l.to));
}

/** 条件の語に出す、機器の中の動作の単位の名前（リレーターミナルの K1、電磁開閉器の「サーマルリレー」） */
function actorName(m: Model, device: string, actor: string): string {
  const info = m.devices.get(device);
  const load = internalLoadsOf(info).find((x) => x.id === actor);
  if (info && load && isMechanicalActor(info, load.terminals)) return (load.label ?? actor).split(/[（(]/)[0];
  return actor;
}

/** 接点・出力 1 つを、条件の 1 語にする */
export function literalOf(m: Model, s: SwitchLink): LogicLiteral {
  const l = s.link;
  if (l.switch === 'output') return { id: `out:${s.a}`, text: `${terminalName(m, s.a).split(/[\s(（]/)[0]}(出力)`, device: s.device };
  if (l.positions?.length) return { id: `pos:${s.device}:${l.positions.join('/')}`, text: `${s.device}(位置 ${l.positions.join('・')})`, device: s.device };
  if (l.safetyContact) return { id: `ext:${s.device}:${l.from}-${l.to}`, text: `${s.device}(外部の b 接点 ${l.from}-${l.to})`, device: s.device };
  const unit = l.actor ? `${s.device}[${actorName(m, s.device, l.actor)}]` : s.device;
  const info = m.devices.get(s.device);
  const part = l.actor ? internalLoadsOf(info).find((x) => x.id === l.actor) : undefined;
  const mechanical = !!info && !!part && isMechanicalActor(info, part.terminals);
  const timed = l.timed === 'interval' ? '計時中 ' : l.timed ? '限時 ' : '';
  const kind = l.switch === 'NC' ? 'b' : 'a';
  const base = `${unit}:${l.timed ?? ''}`;
  return { id: `${base}:${kind}`, text: `${unit}(${timed}${kind})`, device: s.device, opposite: `${base}:${kind === 'a' ? 'b' : 'a'}`, contact: kind, ...(l.actor ? { actor: l.actor } : {}), ...(l.timed ? { timed: true } : {}), ...(mechanical ? { mechanical: true } : {}) };
}

/** 項をまとめる: 同じ語の重複・成り立たない項（a と b の両方）・ほかの項を含む項を除く */
function simplify(terms: LogicLiteral[][]): LogicLiteral[][] {
  const cleaned: LogicLiteral[][] = [];
  for (const t of terms) {
    const seen = new Map<string, LogicLiteral>();
    for (const l of t) if (!seen.has(l.id)) seen.set(l.id, l);
    if ([...seen.values()].some((l) => l.opposite && seen.has(l.opposite))) continue;
    cleaned.push([...seen.values()]);
  }
  cleaned.sort((a, b) => a.length - b.length);
  const kept: LogicLiteral[][] = [];
  for (const t of cleaned) {
    const ids = new Set(t.map((l) => l.id));
    if (kept.some((k) => k.every((l) => ids.has(l.id)))) continue;
    kept.push(t);
  }
  return kept;
}

/** 積の和を、共通の条件をくくり出した文にする */
export function logicText(terms: LogicLiteral[][]): string {
  if (!terms.length) return '';
  const common = terms[0].filter((l) => terms.every((t) => t.some((x) => x.id === l.id)));
  const commonIds = new Set(common.map((l) => l.id));
  const rest = terms.map((t) => t.filter((l) => !commonIds.has(l.id)));
  const parts = common.map((l) => l.text);
  if (rest.length > 1 && rest.every((t) => t.length > 0)) {
    const alts = rest.map((t) => (t.length > 1 ? `（${t.map((l) => l.text).join(' かつ ')}）` : t[0].text));
    // 共通の条件がなければ、外側の括弧は付けない（「A または B」だけで読める）
    parts.push(common.length ? `（${alts.join(' または ')}）` : alts.join(' または '));
  }
  // 全角の括弧の前後には空白を入れない（括弧そのものに余白がある）
  return parts.join(' かつ ').replace(/ ?（/g, '（').replace(/） /g, '）');
}

/** 接点・出力を辺、常時導通のまとまり（m.fixed）を点とするグラフ */
function switchEdges(m: Model): Map<string, Edge[]> {
  const edges = new Map<string, Edge[]>();
  for (const s of m.switchLinks) {
    const a = m.fixed.find(s.a);
    const b = m.fixed.find(s.b);
    if (a === b) continue;
    const lit = literalOf(m, s);
    edges.set(a, [...(edges.get(a) ?? []), { to: b, lit }]);
    edges.set(b, [...(edges.get(b) ?? []), { to: a, lit }]);
  }
  return edges;
}

/**
 * start から、hit が値を返すまとまりまでの経路をすべて求める（接点の並びは、届いた先に近い順）。多すぎるときは undefined。
 * start 自身は届いた先として数えない（呼ぶ側で先に確かめる）。
 */
function searchPaths(edges: Map<string, Edge[]>, start: string, hit: (node: string) => { pole: string; extra?: LogicLiteral } | undefined, includeStart = true): Path[] | undefined {
  const out: Path[] = [];
  let steps = 0;
  let over = false;
  const visit = (node: string, lits: LogicLiteral[], seen: Set<string>) => {
    if (over) return;
    const at = node !== start || includeStart ? hit(node) : undefined;
    if (at) {
      out.push({ pole: at.pole, lits: at.extra ? [at.extra, ...lits] : lits });
      if (out.length > MAX_PATHS) over = true;
      return;
    }
    if (lits.length >= MAX_DEPTH) return;
    for (const e of edges.get(node) ?? []) {
      if (seen.has(e.to)) continue;
      if (++steps > MAX_STEPS) {
        over = true;
        return;
      }
      seen.add(e.to);
      visit(e.to, [e.lit, ...lits], seen);
      seen.delete(e.to);
    }
  };
  visit(start, [], new Set([start]));
  return over ? undefined : out;
}

/** 図面の負荷ごとの、電圧のかかる条件 */
export function loadLogic(m: Model): LoadLogic[] {
  const root = (k: string) => m.fixed.find(k);

  // 電源のあるまとまり → 極。テスト出力（安全入力のパルス）と接地は電源として数えない
  const poles = new Map<string, string>();
  /** OSSD（安全出力）から届くまとまり → 条件の語 */
  const ossd = new Map<string, LogicLiteral>();
  for (const [k, s] of m.supplies) {
    if (s.conductor === 'PE' || s.kind === 'test') continue;
    const g = root(k);
    if (s.kind === 'ossd') {
      if (!poles.has(g)) ossd.set(g, { id: `ossd:${k}`, text: `${terminalName(m, k).split(/[\s(（]/)[0]}(安全出力)`, device: s.device });
      poles.set(g, poles.get(g) ?? `${s.system}+`);
      continue;
    }
    poles.set(g, `${s.system}${s.conductor}`);
    ossd.delete(g);
  }

  const edges = switchEdges(m);
  /** 端子から電源までの経路（接点の並びは、電源に近い順）。多すぎるときは undefined */
  const pathsFrom = (start: string): Path[] | undefined =>
    searchPaths(edges, start, (node) => {
      const pole = poles.get(node);
      return pole ? { pole, extra: ossd.get(node) } : undefined;
    });

  const result: LoadLogic[] = [];
  const add = (info: DeviceInfo, part: string | undefined, terminals: string[], load: LoadKind) => {
    const wired = terminals.filter((k) => netIsWired(m, k));
    if (wired.length < 2) return;
    const base: Pick<LoadLogic, 'device' | 'part' | 'terminals' | 'actuator' | 'load' | 'system'> = { device: info.device.id, part, terminals: wired, actuator: load !== 'other', load };
    const sets = wired.map((k) => pathsFrom(root(k)));
    if (sets.some((p) => !p)) return void result.push({ ...base, kind: 'complex', terms: [], text: '経路が多く、まとめられません' });
    const paths = sets as Path[][];
    const pole = paths.flat()[0]?.pole;
    if (pole) base.system = pole.startsWith('DC') ? 'DC' : 'AC';
    // 電源入力（動かす・表示する負荷でないもの）の「電圧がかからない」は出さない。
    // 未給電は配線チェックの no-power が言う。出力ユニットのコモンなどを、負荷と読み違えないため
    const never = (text: string) => void (base.actuator && result.push({ ...base, kind: 'never', terms: [], text }));
    if (paths.some((p) => !p.length)) return never('どの接点を閉じても、電源に届きません');
    // 端子ごとの経路の組み合わせ。届く極が 2 つ以上ある組だけ（両端が同じ極では電圧がかからない）
    let combos: { poles: Set<string>; lits: LogicLiteral[] }[] = [{ poles: new Set(), lits: [] }];
    for (const [i, p] of paths.entries()) {
      const next: typeof combos = [];
      // 2 本目以降の端子の接点は、負荷から電源へ向かう順に並べる
      for (const c of combos) for (const x of p) next.push({ poles: new Set([...c.poles, x.pole]), lits: [...c.lits, ...(i === 0 ? x.lits : [...x.lits].reverse())] });
      combos = next;
      if (combos.length > MAX_TERMS * 8) return void result.push({ ...base, kind: 'complex', terms: [], text: '経路が多く、まとめられません' });
    }
    const terms = simplify(combos.filter((c) => c.poles.size >= 2).map((c) => c.lits));
    if (!terms.length) return never('どの接点を閉じても、電圧がかかりません（両端が同じ極につながります）');
    if (terms.length > MAX_TERMS) return void result.push({ ...base, kind: 'complex', terms: [], text: '経路が多く、まとめられません' });
    if (terms.some((t) => !t.length)) return void result.push({ ...base, kind: 'always', terms: [], text: '常時（接点を通らずに、電源につながっています）' });
    result.push({ ...base, kind: 'when', terms, text: logicText(terms) });
  };

  // 電源のまとまりを通らない辺（巻線の端どうしが、接点だけを通ってつながる経路を探すのに使う）
  let innerEdges: Map<string, Edge[]> | undefined;
  const inner = () => (innerEdges ??= new Map([...edges].filter(([n]) => !poles.has(n)).map(([n, es]) => [n, es.filter((e) => !poles.has(e.to))])));
  /** 巻線の端 a から端 b まで、接点だけを通る経路（同じ電線の上なら、接点なしの経路 1 つ） */
  const between = (a: string, b: string): Path[] | undefined => {
    const [ra, rb] = [root(a), root(b)];
    if (ra === rb) return [{ pole: '', lits: [] }];
    if (poles.has(ra) || poles.has(rb)) return [];
    return searchPaths(inner(), ra, (node) => (node === rb ? { pole: '' } : undefined), false);
  };
  /**
   * 6 本出しの電動機。巻線に電圧がかかる条件:
   * - 巻線の両端が、別々の極につながる（デルタ結線。電動機を 1 本の巻線だけで見ても同じ）
   * - 2 つの巻線の片側どうしがつながり（スター結線の中性点）、反対側が別々の極につながる
   */
  const addWindings = (info: DeviceInfo, pairs: [string, string][]) => {
    const all = pairs.flat();
    const wired = all.filter((k) => netIsWired(m, k));
    if (wired.length < 2) return;
    const base: Pick<LoadLogic, 'device' | 'part' | 'terminals' | 'actuator' | 'load' | 'system' | 'windings'> = { device: info.device.id, part: undefined, terminals: wired, actuator: true, load: 'motor', windings: pairs };
    const complex = () => void result.push({ ...base, kind: 'complex', terms: [], text: '経路が多く、まとめられません' });
    const toPole = new Map<string, Path[]>();
    for (const k of all) {
      const p = netIsWired(m, k) ? pathsFrom(root(k)) : [];
      if (!p) return complex();
      toPole.set(k, p);
    }
    const pole = [...toPole.values()].flat()[0]?.pole;
    if (pole) base.system = pole.startsWith('DC') ? 'DC' : 'AC';
    const terms: LogicLiteral[][] = [];
    // デルタ: 巻線の両端が別々の極
    for (const [a, b] of pairs) for (const x of toPole.get(a)!) for (const y of toPole.get(b)!) if (x.pole !== y.pole) terms.push([...x.lits, ...[...y.lits].reverse()]);
    // スター: 巻線 i の端 y と巻線 j の端 c がつながり、反対側の端 x・d が別々の極
    for (let i = 0; i < pairs.length; i++) {
      for (let j = i + 1; j < pairs.length; j++) {
        for (const [x, y] of [pairs[i], [pairs[i][1], pairs[i][0]]]) {
          for (const [c, d] of [pairs[j], [pairs[j][1], pairs[j][0]]]) {
            const outer = toPole.get(x)!.flatMap((px) => toPole.get(d)!.filter((pd) => pd.pole !== px.pole).map((pd) => [px, pd] as const));
            if (!outer.length) continue;
            const joins = between(y, c);
            if (!joins) return complex();
            for (const [px, pd] of outer) for (const link of joins) terms.push([...px.lits, ...[...link.lits].reverse(), ...[...pd.lits].reverse()]);
            if (terms.length > MAX_TERMS * 8) return complex();
          }
        }
      }
    }
    const simple = simplify(terms);
    if (!simple.length) {
      const reached = [...toPole.values()].some((p) => p.length);
      return void result.push({ ...base, kind: 'never', terms: [], text: reached ? 'どの接点を閉じても、巻線に電圧がかかりません（巻線の反対側の端子が、別の相にも、ほかの巻線の端子にもつながりません。スター結線・デルタ結線のどちらにもなりません）' : 'どの接点を閉じても、電源に届きません' });
    }
    if (simple.length > MAX_TERMS) return complex();
    if (simple.some((t) => !t.length)) return void result.push({ ...base, kind: 'always', terms: [], text: '常時（接点を通らずに、電源につながっています）' });
    result.push({ ...base, kind: 'when', terms: simple, text: logicText(simple) });
  };

  for (const info of m.devices.values()) {
    const { device, def, r } = info;
    const id = device.id;
    const has = (t: string) => m.terminals.has(key(id, t));
    const windings = windingsOf(def);
    if (windings.length) {
      addWindings(info, windings.map(([a, b]) => [key(id, a), key(id, b)]));
      continue;
    }
    // 記号の要素のない受電端子: 電磁接触器・リレー・電磁弁ならコイル、ほかは電源の入力（電源装置・PLC・センサーなど）
    const fallback: LoadKind = def.category === 'contactor' || def.category === 'valve' ? 'coil' : 'other';
    // サージキラーは負荷として読み返さない（コイルと同じ条件になるだけ）
    if (def.surgeAbsorber) continue;
    const elements = (def.schematic?.elements ?? []).filter((e) => e.terminals.length >= 2 && e.terminals.every(has));
    // 電磁開閉器のサーマルリレーのトリップは、電圧で動く負荷ではないので除く（コイルは、下の受電端子から読む）
    const internal = internalLoadsOf(info).filter((l) => !isMechanicalActor(info, l.terminals));
    if (internal.length) {
      for (const l of internal) add(info, l.label ?? l.id, l.terminals.map((t) => key(id, t)), 'coil');
      continue;
    }
    if (elements.length) {
      for (const e of elements) add(info, elements.length > 1 ? e.terminals.join('-') : undefined, e.terminals.map((t) => key(id, t)), e.kind);
      // 記号の要素に入っていない受電端子（接触器のコイルに記号がない機器など）は、まとめて 1 つの負荷にする
      const used = new Set(elements.flatMap((e) => e.terminals));
      const others = r.terminals.filter((t) => t.role === 'input' && !used.has(t.id) && (m.terminals.get(key(id, t.id))?.accepts.length ?? 0) > 0);
      if (others.length >= 2) add(info, elements.length ? others.map((t) => t.id).join('-') : undefined, others.map((t) => key(id, t.id)), fallback);
      continue;
    }
    const inputs = r.terminals.filter((t) => t.role === 'input' && (m.terminals.get(key(id, t.id))?.accepts.length ?? 0) > 0);
    if (inputs.length >= 2) add(info, undefined, inputs.map((t) => key(id, t.id)), fallback);
  }
  return result;
}

/** 安全機器の入力・フィードバック（EDM）・リセットの端子が、どの接点が閉じたときに入るか */
export interface InputLogic {
  device: string;
  /** 端子と役割（例: 安全入力 T12（チャンネル 1）、T31–T32（フィードバック・リセット）） */
  label: string;
  kind: 'always' | 'never' | 'when' | 'complex';
  terms: LogicLiteral[][];
  text: string;
}

const INPUT_FUNCTIONS: TerminalFunction[] = ['safety-input', 'edm', 'reset'];
const FUNCTION_NAMES: Partial<Record<TerminalFunction, string>> = { 'safety-input': '安全入力', edm: 'フィードバック（EDM）', reset: 'リセット' };
/** 端子の、入力としての機能（安全入力・フィードバック・リセットのうち最初のもの） */
const inputFunction = (t: { function?: TerminalFunction | TerminalFunction[] }) => INPUT_FUNCTIONS.find((f) => functionsOf(t).includes(f));

/**
 * 安全機器（セーフティリレーユニットなど）の入力の読み返し。
 * 安全入力・フィードバック・リセットの端子から、電源・テスト出力、または同じ機器の相手の端子（T31–T32 のループなど）まで、
 * どの接点を通ってつながるかを書き出す（2 チャンネルが別々の接点を通っているか、フィードバックに接触器の b 接点が入っているかを読んで確かめる）。
 */
export function safetyInputLogic(m: Model): InputLogic[] {
  const root = (k: string) => m.fixed.find(k);
  const edges = switchEdges(m);
  const supplyNets = new Set<string>();
  for (const [k, s] of m.supplies) if (s.conductor !== 'PE') supplyNets.add(root(k));
  const out: InputLogic[] = [];
  for (const { device, r } of m.devices.values()) {
    const id = device.id;
    const inputs = r.terminals.filter((t) => inputFunction(t) && netIsWired(m, key(id, t.id)));
    if (!inputs.length) continue;
    // 同じ機器の、相手になる端子（フィードバック・リセットのループの反対側）
    const peers = new Map<string, string>();
    for (const t of r.terminals) if (functionsOf(t).some((f) => f === 'edm' || f === 'reset')) peers.set(root(key(id, t.id)), t.id);
    const loops = new Set<string>();
    for (const t of inputs) {
      const start = root(key(id, t.id));
      const fn = inputFunction(t)!;
      const name = `${FUNCTION_NAMES[fn]} ${t.id}${t.channel ? `（チャンネル ${t.channel}）` : ''}`;
      if (supplyNets.has(start)) {
        out.push({ device: id, label: name, kind: 'always', terms: [], text: '常時（接点を通らずに、電源・テスト出力につながっています）' });
        continue;
      }
      const reached = new Set<string>();
      const paths = searchPaths(
        edges,
        start,
        (node) => {
          const peer = peers.get(node);
          if (peer && peer !== t.id) return (reached.add(peer), { pole: peer });
          return supplyNets.has(node) ? { pole: '' } : undefined;
        },
        false,
      );
      // 相手の端子とのループは、片側から 1 回だけ出す
      const loop = [...reached].sort()[0];
      const loopFn = loop ? inputFunction(r.terminals.find((x) => x.id === loop) ?? {}) : undefined;
      const label = loop
        ? `${[t.id, loop].sort().join('–')}（${[...new Set([fn, loopFn ?? fn])].sort().map((f) => (FUNCTION_NAMES[f] ?? '').replace('（EDM）', '')).join('・')}のループ）`
        : name;
      if (loop) {
        if (loops.has(label)) continue;
        loops.add(label);
      }
      if (!paths) {
        out.push({ device: id, label, kind: 'complex', terms: [], text: '経路が多く、まとめられません' });
        continue;
      }
      // 端子から先へ向かう順に並べる
      const terms = simplify(paths.map((p) => [...p.lits].reverse()));
      if (!terms.length) out.push({ device: id, label, kind: 'never', terms: [], text: 'どの接点を閉じても、電源・テスト出力に届きません' });
      else if (terms.some((x) => !x.length)) out.push({ device: id, label, kind: 'always', terms: [], text: '常時（接点を通らずに、つながっています）' });
      else out.push({ device: id, label, kind: 'when', terms, text: logicText(terms) });
    }
  }
  return out;
}

/**
 * 条件に出てくるリレー・電磁接触器が、どの条件で動くか（1 段だけたどる）。
 * 「PL2: CR1(a)」のとき、CR1 のコイルの条件（OUT1.R200(出力)）を添えて、2 行を見比べなくても読めるようにする。
 */
export function viaOf(l: LoadLogic, all: LoadLogic[]): { device: string; text: string }[] {
  if (l.kind !== 'when') return [];
  const out: { device: string; text: string }[] = [];
  // a 接点で出てくる機器だけ（動作していることが条件のもの）。b 接点（インタロックなど）の相手は、行が増えるだけなので添えない
  // サーマルリレーの接点（機械的に動く部分）は、コイルの条件で動くものではないので添えない
  for (const d of new Set(l.terms.flat().filter((x) => x.contact === 'a' && !x.mechanical).map((x) => x.device))) {
    if (d === l.device) continue;
    const coils = all.filter((x) => x.device === d && x.load === 'coil');
    // コイルと並列の表示灯など、自分と同じ条件のものは添えない（同じ式を繰り返すだけになる）
    if (coils.length === 1 && coils[0].kind === 'when' && coils[0].text !== l.text) out.push({ device: d, text: coils[0].text });
  }
  return out;
}

/** 受電端子（コイル・電源入力）の数 */
const inputCount = (m: Model, id: string) => (m.devices.get(id)?.r.terminals ?? []).filter((t) => t.role === 'input' && (m.terminals.get(key(id, t.id))?.accepts.length ?? 0) > 0).length;

/** 人が操作する開閉器（押しボタン・非常停止・セレクタなど。コイルで動くもの・安全リレーなどを除く。照光式のランプは受電端子があってもよい） */
export function isManualSwitch(m: Model, info: DeviceInfo | undefined): boolean {
  if (!info || (info.def.category !== 'control' && info.def.category !== 'safety')) return false;
  const elements = info.def.schematic?.elements ?? [];
  return !inputCount(m, info.device.id) || (elements.length > 0 && elements.every((e) => e.kind === 'lamp'));
}

/**
 * 外のもの（液面・位置・温度など）を検出して接点が動く機器（リミットスイッチ、接点出力のセンサー、フロートなしスイッチなど）。
 * その b 接点は「検出していない間は閉じている」ので、自動運転の回路では運転の接点になる
 */
export function isDetector(info: DeviceInfo | undefined): boolean {
  if (!info) return false;
  return !!info.def.detects || info.def.schematic?.actuator === 'limit' || (info.def.category === 'sensor' && info.r.links.some((l) => l.switch === 'NO' || l.switch === 'NC'));
}

/** 負荷の条件に、たどった先のリレー・接触器の条件を添えたもの */
export type LoadLogicRow = LoadLogic & { via: { device: string; text: string }[] };

/** 動きの読み返しの全体（負荷ごとの条件と、安全機器の入力の条件）。コマンド logic・画面の「動きの確認」・右のパネルが同じものを出す */
export function logicReport(m: Model): { loads: LoadLogicRow[]; inputs: InputLogic[] } {
  const loads = loadLogic(m);
  const rank = (x: InputLogic) => (x.label.startsWith('安全入力') ? 0 : 1);
  const inputs = safetyInputLogic(m);
  return { loads: loads.map((l) => ({ ...l, via: viaOf(l, loads) })), inputs: inputs.map((x, i) => ({ x, i })).sort((a, b) => a.x.device.localeCompare(b.x.device) || rank(a.x) - rank(b.x) || a.i - b.i).map(({ x }) => x) };
}

/** 負荷の名前（機器名と、機器の中の負荷） */
export const loadName = (l: LoadLogic) => (l.part ? `${l.device}（${l.part}）` : l.device);

/**
 * 接点の端子につないだのに、その接点に関係なく電圧がかかる負荷（表示灯を、接点の電源側の端子につないだ、など）。
 * 渡り配線で端子を借りているだけのこともあるので、注意にとどめる。
 */
export function checkLoadLogic(m: Model, push: Push, logic: LoadLogic[] = loadLogic(m)) {
  const isMainPole = (s: SwitchLink) => {
    const role = m.terminals.get(s.a)?.terminal.role;
    return s.link.switch === 'NO' && (role === 'line' || role === 'load');
  };
  // 主接点のある電磁接触器のコイルが常時励磁されるものは coil-always-on で知らせる
  const contactors = new Set(m.switchLinks.filter(isMainPole).map((s) => s.device));
  /** 主接点に電線をつないである（主回路を開閉している）電磁接触器。補助接点だけを使う接触器は、リレーと同じ使い方 */
  const switching = new Set(m.switchLinks.filter((s) => isMainPole(s) && (netIsWired(m, s.a) || netIsWired(m, s.b))).map((s) => s.device));
  const root = (k: string) => m.fixed.find(k);
  // サージキラーの両端のまとまり
  const absorbers = [...m.devices.values()]
    .filter((d) => d.def.surgeAbsorber)
    .map((d) => new Set(d.r.terminals.map((t) => root(key(d.device.id, t.id)))));
  const noted = new Set<string>();
  for (const l of logic) {
    // 接点・出力で切る DC のコイルに、並列のサージキラーがない
    if (l.load !== 'coil' || l.kind !== 'when' || l.system !== 'DC' || noted.has(l.device)) continue;
    const info = m.devices.get(l.device)!;
    if (coilSurgeSuppressed(info.def) || !hasInductiveCoil(info.def, info.r.links)) continue;
    const ends = l.terminals.map(root);
    if (absorbers.some((a) => ends.every((g) => a.has(g)))) continue;
    noted.add(l.device);
    // 切れるまでの時間が問題になる負荷（電磁接触器・ブレーキ）には、ダイオードだけを勧めない（開放が遅れる）
    const slow = info.def.category === 'load' || contactors.has(l.device);
    const how = slow
      ? `${info.def.category === 'load' ? 'ブレーキなど、' : '電磁接触器は、'}ダイオードだけを並列に入れると切れるのが遅くなるので、機種の指定するサージ吸収素子（バリスタ形、ダイオードとツェナーの組み合わせなど）をコイルと並列につなぎます`
      : 'ダイオード形のサージキラー generic.surge-killer.diode を、+ をコイルの + 側、− を − 側にして並列につなぎます';
    push({
      severity: 'info',
      rule: 'surge-missing',
      message: `${loadName(l)}: DC のコイルを接点・出力で切りますが、コイルと並列のサージキラー（サージ吸収素子）がありません（${how}${info.def.coilSurgeSuppressed === false ? '' : '。サージ吸収素子を内蔵した機種なら不要です。機種の仕様を確かめてください'}）`,
      devices: [l.device],
      wires: [],
      key: `surge-missing:${l.device}`,
    });
  }

  // --- 停止ボタンを通らずに励磁される経路・自分の b 接点 ---
  const manual = (id: string) => isManualSwitch(m, m.devices.get(id));
  // 運転などに a 接点を使っている押しボタン（b 接点は、相手の回路のインタロックに使うことがある）
  const usedAsStart = new Set(logic.flatMap((l) => l.terms.flat()).filter((x) => x.contact === 'a' && manual(x.device)).map((x) => x.device));
  const thermal = (x: LogicLiteral) => {
    const def = m.devices.get(x.device)?.def;
    return !!def && isAdjustableOverload(def) && (!!x.actor || !inputCount(m, x.device));
  };
  for (const l of logic) {
    if (l.load !== 'coil' || l.kind !== 'when' || l.part) continue;
    const id = l.device;
    const mine = (x: LogicLiteral, kind: 'a' | 'b') => x.device === id && x.contact === kind && !x.actor && !x.timed;
    const text = (t: LogicLiteral[]) => t.map((x) => x.text).join(' かつ ');
    // 自分の b 接点が、すべての経路に入っている
    if (l.terms.every((t) => t.some((x) => mine(x, 'b')))) {
      push({
        severity: 'warning',
        rule: 'coil-own-nc',
        message: `${id}: 自分の b 接点が、自分のコイルの回路に直列に入っています。励磁されると自分で回路を切るので、入り切りを繰り返します（ばたつき）。インタロックなら、相手の電磁接触器・リレーの b 接点を入れます`,
        devices: [id],
        wires: [],
        key: `coil-own-nc:${id}`,
      });
      continue;
    }
    const holds = l.terms.filter((t) => t.some((x) => mine(x, 'a')));
    const stops = new Map<string, LogicLiteral>();
    for (const x of l.terms.flat()) if (x.contact === 'b' && !x.timed && manual(x.device) && !usedAsStart.has(x.device)) stops.set(x.id, x);
    const issue = (severity: 'warning' | 'info', message: string, devices: string[]) => push({ severity, rule: 'stop-bypassed', message: `${id}: ${message}`, devices: [id, ...devices], wires: [], key: `stop-bypassed:${id}` });
    if (!stops.size) {
      // 止める接点がない自己保持（主接点のある電磁接触器だけ。サーマルリレーの b 接点は、止める操作ではない）
      const bare = holds.find((t) => t.every((x) => mine(x, 'a') || (x.contact === 'b' && thermal(x))));
      if (bare && contactors.has(id)) issue('warning', `自己保持の経路（${text(bare)}）に、止める接点がありません。いったん入ると、電源を切るまで止まりません（停止ボタンの b 接点を、運転の a 接点と自己保持の並列より電源側に、直列に入れます）`, []);
      continue;
    }
    const lacks = (t: LogicLiteral[]) => [...stops.values()].filter((st) => !t.some((x) => x.id === st.id));
    // 切り換えスイッチの位置や、検出で動く接点（フロートスイッチなど）を通る自己保持は、そのスイッチ・検出で切れる（自動運転の経路）
    const otherStop = (t: LogicLiteral[]) => t.some((x) => x.id.startsWith('pos:') || (!!x.contact && !x.actor && !x.timed && !stops.has(x.id) && isDetector(m.devices.get(x.device))));
    const hold = holds.find((t) => lacks(t).length && !otherStop(t));
    if (hold) {
      const st = lacks(hold).map((x) => x.device);
      // 停止ボタンの b 接点と並列に、ほかのリレー・電磁接触器の a 接点が入っている（その機器が入っている間は止めさせない: 逆順停止）
      const missing = lacks(hold);
      const bridge =
        missing.length === 1
          ? hold.find(
              (q) =>
                q.contact === 'a' &&
                q.device !== id &&
                !q.timed &&
                !manual(q.device) &&
                l.terms.some((u) => u.length === hold.length && u.some((y) => y.id === missing[0].id) && !u.some((y) => y.id === q.id) && u.every((y) => y.id === missing[0].id || hold.some((h) => h.id === y.id))),
            )
          : undefined;
      if (bridge) {
        issue(
          'info',
          `${bridge.device} が入っている間は、${st[0]} を押しても切れません（${bridge.text} が、${st[0]} の b 接点と並列に入っています）。${bridge.device} を先に止めてから ${id} を止める順序（逆順停止）にする意図なら、このままでかまいません。そうでなければ、${bridge.device} の a 接点を ${st[0]} と並列にせず、直列に入れるか外します`,
          [...st, bridge.device],
        );
        continue;
      }
      // その b 接点だけで（何も操作しなくても）励磁される経路があるなら、運転ボタンを b 接点につないだのかもしれない
      const idle = l.terms.find((t) => t.every((x) => x.contact === 'b') && lacks(hold).some((x) => t.some((y) => y.id === x.id)));
      if (idle) {
        const who = lacks(hold).filter((x) => idle.some((y) => y.id === x.id)).map((x) => x.device).join('・');
        issue('warning', `${who} の b 接点を通って、何も操作しなくてもコイルが励磁される経路があります（${text(idle)}）。${who} が運転ボタンなら、a 接点につなぎ替えます。停止ボタンなら、運転の a 接点・自己保持と並列にせず、その電源側に直列に入れます`, st);
        continue;
      }
      // 停止ボタンの b 接点と並列に、このコイル自身の a 接点が入っていて、ほかに自分の停止ボタンがある:
      // その停止ボタンは、先に動かす機器のもの（この機器が入っている間は止めさせない: 逆順停止。先に動かす機器の側で注意を出している）
      if (missing.length === 1 && hold.some((x) => stops.has(x.id))) {
        const stop = m.switchLinks.find((s) => literalOf(m, s).id === missing[0].id);
        const across = (s: SwitchLink) => stop && new Set([root(s.a), root(s.b)]).size === 2 && [root(s.a), root(s.b)].every((g) => g === root(stop.a) || g === root(stop.b));
        if (m.switchLinks.some((s) => s.device === id && s.link.switch === 'NO' && !s.link.actor && across(s))) continue;
      }
      issue('warning', `自己保持の経路（${text(hold)}）が、${st.join('・')} の b 接点を通っていません。自己保持したあとは、${st.join('・')} を押しても切れません（${st.join('・')} の b 接点を、運転の a 接点と自己保持の並列より電源側に、直列に入れます）`, st);
      continue;
    }
    // 自己保持でない経路が停止ボタンを通らない: サーマルリレーの a 接点で励磁されるなら回り込み。押しボタンの a 接点だけなら、寸動かもしれないので注意
    const side = l.terms.filter((t) => lacks(t).length && !t.some((x) => mine(x, 'a')));
    const sneak = side.find((t) => t.some((x) => x.contact === 'a' && thermal(x)));
    if (sneak) {
      const th = sneak.find((x) => x.contact === 'a' && thermal(x))!.device;
      const st = lacks(sneak).map((x) => x.device);
      issue('warning', `サーマルリレー ${th} の a 接点（過負荷で閉じる警報用の接点）が閉じると、コイルが励磁される経路があります（${text(sneak)}）。${st.join('・')} を押しても切れません（表示灯・ランプテストの共通線などを通って、コイルへ回り込む経路がないか確かめます）`, [th, ...st]);
      continue;
    }
    // 押しボタンの a 接点のほかは b 接点（サーマルリレー・インタロックなど）だけの経路
    const jog = side.find((t) => t.some((x) => x.contact === 'a' && manual(x.device)) && t.every((x) => (x.contact === 'a' && manual(x.device)) || x.contact === 'b'));
    if (jog) {
      const st = lacks(jog).map((x) => x.device);
      issue('info', `${text(jog)} で、${st.join('・')} の b 接点を通らずにコイルが励磁されます（寸動（インチング）などで意図したものなら、このままでかまいません。そうでなければ、表示灯・ランプテストの共通線などを通って、コイルへ回り込む経路がないか確かめます）`, st);
    }
  }
  for (const l of logic) {
    if (!l.actuator || (l.kind !== 'always' && l.kind !== 'when')) continue;
    if (l.kind === 'always' && contactors.has(l.device)) continue;
    const used = new Set(l.terms.flat().map((x) => x.id));
    // 接点で入り切りされるほかの負荷（コイルなど）と、両方の端子が同じ線でつながっている（並列。コイルと並列の運転表示灯など）なら、
    // 接点の端子は、渡りに借りているだけ（その負荷と一緒に入り切りされる）
    const nets = new Set(l.terminals.map(root));
    const parallel = (o: LoadLogic) => o.device !== l.device && o.kind === 'when' && o.terminals.length === l.terminals.length && o.terminals.every((k) => nets.has(root(k))) && new Set(o.terminals.map(root)).size === nets.size;
    if (l.kind === 'when' && nets.size >= 2 && logic.some(parallel)) continue;
    for (const k of l.terminals) {
      const hit = (m.wiresAt.get(k) ?? [])
        .map((w) => (key(w.from.device, w.from.terminal) === k ? key(w.to.device, w.to.terminal) : key(w.from.device, w.from.terminal)))
        .flatMap((t) => {
          const at = m.switchLinks.filter((s) => s.device !== l.device && (s.link.switch === 'NO' || s.link.switch === 'NC') && !s.link.safetyContact && (s.a === t || s.b === t));
          // その端子の接点のどれかが条件に入っていれば、接点で入り切りされている
          return at.length && !at.some((s) => used.has(literalOf(m, s).id)) ? [{ s: at[0], t }] : [];
        })[0];
      if (!hit) continue;
      const { s, t } = hit;
      const near = m.terminals.get(t)?.terminal.id ?? t;
      const far = near === s.link.from ? s.link.to : s.link.from;
      const now = l.kind === 'always' ? '常時、電圧がかかります' : `いまの条件は「${l.text}」です`;
      push({
        severity: 'info',
        rule: 'contact-not-switching',
        message: `${loadName(l)}: ${s.device} の接点 ${s.link.from}-${s.link.to} の端子 ${near} につないでありますが、この接点を通らずに電源につながるので、${s.device} が動いても動かなくても変わりません（${now}。${s.device} と一緒に入り切りするなら、接点の反対側の端子 ${far} につなぎます。渡り配線で端子を借りているだけなら、このままでかまいません）`,
        devices: [l.device, s.device],
        wires: (m.wiresAt.get(k) ?? []).map((w) => w.id),
        key: `contact-not-switching:${l.device}:${l.part ?? ''}`,
      });
      break;
    }
  }

  // --- 接点の取り違え（自己保持・片側だけの b 接点・表示灯の名前と接点） ---
  // 条件の式から、動きの誤りを推しはかる。意図は図面から分からないので、形がはっきりしているものだけを言う
  const coilRows = new Map(logic.filter((l) => l.load === 'coil' && l.kind === 'when' && !l.part).map((l) => [l.device, l] as const));
  /** リレー・電磁接触器のコイルで動く、限時でない接点 */
  const plain = (x: LogicLiteral) => !!x.contact && !x.actor && !x.timed && coilRows.has(x.device) && !manual(x.device);
  const selfHeld = (id: string) => !!coilRows.get(id)?.terms.some((t) => t.some((x) => x.device === id && x.contact === 'a' && plain(x)));
  /** a のコイルの条件が、b の接点に（ほかのリレーを介しても）よっているか */
  const dependsOn = (a: string, b: string, seen = new Set<string>()): boolean => {
    if (a === b) return true;
    if (seen.has(a)) return false;
    seen.add(a);
    return !!coilRows.get(a)?.terms.flat().some((x) => plain(x) && dependsOn(x.device, b, seen));
  };
  const inAll = (l: LoadLogic, x: LogicLiteral) => l.terms.every((t) => t.some((y) => y.id === x.id));

  for (const [id, l] of coilRows) {
    // 自己保持に、別の（それ自身が自己保持する）機器の a 接点を使っている:
    // 運転ボタンの a 接点だけを別の機器の a 接点に置き換えた経路があり、自分の a 接点がどこにもない
    if (!selfHeld(id)) {
      for (const s of l.terms) {
        const starts = s.filter((x) => x.contact === 'a' && manual(x.device));
        if (starts.length !== 1) continue;
        const rest = new Set(s.filter((x) => x !== starts[0]).map((x) => x.id));
        const q = l.terms
          .map((t) => (t !== s && t.length === s.length ? t.filter((x) => !rest.has(x.id)) : []))
          .map((d) => (d.length === 1 ? d[0] : undefined))
          // 同じ運転ボタンと自己保持の並列から、いくつかのコイルへ分けている回路（スターデルタの主・スター・タイマーなど）は、相手のコイルの条件にも同じ運転ボタンが入る
          .find((x) => !!x && x.contact === 'a' && plain(x) && x.device !== id && selfHeld(x.device) && !dependsOn(x.device, id) && !coilRows.get(x.device)!.terms.flat().some((y) => y.device === starts[0].device));
        if (!q) continue;
        const pb = starts[0].device;
        // 相手が主回路を開閉している電磁接触器（隣の電動機の接触器）のときだけ警告。補助接点だけを使う接触器・リレーは、運転指令に使うことがある
        const power = contactors.has(id) && switching.has(q.device);
        // 主回路の電磁接触器を、リレー（運転指令）の a 接点と押しボタン（寸動）の並列で動かすのは、よくある形
        if (!power && switching.has(id)) continue;
        push({
          severity: power ? 'warning' : 'info',
          rule: 'hold-other-device',
          message: `${id}: 押しボタン ${pb} と並列に入っているのは ${q.device} の a 接点で、${id} 自身の a 接点ではありません。${id} は自己保持せず（${pb} を離すと切れます）、${q.device} が入っている間は、${pb} を押さなくても入ります。${id} の自己保持なら、${id} の補助 a 接点を ${pb} と並列につなぎます${power ? '' : `（${q.device} を運転指令にして ${pb} を寸動に使う、${q.device} が入っている間だけ動かす、などの意図なら、このままでかまいません）`}`,
          devices: [id, q.device, pb],
          wires: [],
          key: `hold-other-device:${id}`,
        });
        break;
      }
    }
    // 電磁接触器のコイルに、別の電磁接触器の b 接点が片側だけ入っている（順序起動の a 接点との取り違え、または相手側の入れ忘れ）。
    // 同時に入ると短絡する組は interlock-missing が言う（checkDiagram で、重なるほうを除く）
    if (!contactors.has(id)) continue;
    for (const q of l.terms[0] ?? []) {
      if (q.contact !== 'b' || !plain(q) || q.device === id || !contactors.has(q.device) || !inAll(l, q)) continue;
      const other = coilRows.get(q.device);
      if (!other || other.terms.every((t) => t.some((y) => y.device === id && y.contact === 'b' && plain(y)))) continue;
      push({
        severity: 'info',
        rule: 'one-sided-nc',
        message: `${id}: ${q.device} の b 接点が直列に入っているので、${q.device} が入っている間は ${id} が入りません（${q.device} のコイルの回路には ${id} の b 接点がなく、片側だけです）。${q.device} が入ってから ${id} を入れる順序起動なら、b 接点でなく a 接点を使います。同時に入れないためのインタロックなら、${q.device} のコイルの回路にも ${id} の b 接点を入れます（${q.device} を優先して ${id} を止める意図なら、このままでかまいません）`,
        devices: [id, q.device],
        wires: [],
        key: `one-sided-nc:${id}:${q.device}`,
      });
    }
    // 順序起動の条件（別の電磁接触器の a 接点）が、運転ボタンの側にだけ入っていて、自己保持の経路に入っていない:
    // 相手が入っていないと起動できないが、いったん入ると、相手が切れても入ったままになる。
    // 主回路をつないだ電磁接触器どうしだけを見る。相手がタイマーで切れる回路（スターデルタのスター用の接触器を起動の条件にする、など）は、起動のときだけの条件なので見ない
    if (!switching.has(id)) continue;
    const holdTerms = l.terms.filter((t) => t.some((x) => x.device === id && x.contact === 'a' && plain(x)));
    const startTerms = l.terms.filter((t) => !holdTerms.includes(t) && t.some((x) => x.contact === 'a' && manual(x.device)));
    if (!holdTerms.length || !startTerms.length) continue;
    for (const q of startTerms[0]) {
      if (q.contact !== 'a' || !plain(q) || q.device === id || !switching.has(q.device)) continue;
      if (!startTerms.every((t) => t.some((y) => y.id === q.id))) continue;
      const hold = holdTerms.find((t) => !t.some((y) => y.id === q.id));
      if (!hold || coilRows.get(q.device)!.terms.flat().some((y) => y.timed)) continue;
      const pb = startTerms[0].find((x) => x.contact === 'a' && manual(x.device))!.device;
      push({
        severity: 'info',
        rule: 'sequence-hold-bypass',
        message: `${id}: ${q.device} の a 接点が、運転ボタン ${pb} の側にだけ入っていて、自己保持の経路（${hold.map((x) => x.text).join(' かつ ')}）には入っていません。${id} は、${q.device} が入っていないと起動できませんが、いったん入ると、${q.device} が切れても（停止・過負荷）入ったままです。${q.device} が止まったら ${id} も止める回路（順序起動）なら、${q.device} の a 接点を、運転ボタンと自己保持の並列の外に、直列に入れます。起動のときだけの条件なら、このままでかまいません`,
        devices: [id, q.device, pb],
        wires: [],
        key: `sequence-hold-bypass:${id}:${q.device}`,
      });
    }
  }

  // 表示灯の名前（運転・停止）と、通っている接点（a・b）が合っていない
  const RUN = /運転|稼働|稼動|動作中|RUN/i;
  const NOT_RUN = /停止|準備|可|異常|故障|過負荷|トリップ|警報|非常|待機|切|完了|選択|モード|手動|自動|STOP|OFF/i;
  const STOP = /停止|STOP/i;
  const NOT_STOP = /非常|運転|異常|故障|一時|RUN/i;
  for (const l of logic) {
    if (l.load !== 'lamp' || l.kind !== 'when' || !l.terms.length) continue;
    const note = (m.devices.get(l.device)?.device.note ?? '').trim();
    if (!note) continue;
    const run = RUN.test(note) && !NOT_RUN.test(note);
    const stop = STOP.test(note) && !NOT_STOP.test(note);
    if (!run && !stop) continue;
    // PLC・センサーの出力で点ける表示灯は、プログラムで決まるので見ない
    if (l.terms.flat().some((x) => !x.contact)) continue;
    const want = run ? 'a' : 'b';
    if (l.terms.flat().some((x) => x.contact === want && plain(x))) continue;
    const q = l.terms[0].find((x) => x.contact !== want && plain(x) && inAll(l, x));
    if (!q) continue;
    // 停止の表示灯をリレーの a 接点で点けるのは、PLC などで動かすリレーならふつうにあるので、電磁接触器だけを見る
    const power = contactors.has(q.device);
    if (!power && stop) continue;
    push({
      severity: power ? 'warning' : 'info',
      rule: 'lamp-contact-mismatch',
      message: run
        ? `${loadName(l)}: 名前は「${note}」ですが、${q.device} の b 接点を通っているので、${q.device} が動作していない間に点灯し、動作すると消えます。${q.device} が動作している間に点灯させるなら、a 接点につなぎます${power ? '' : '（意図どおりなら、このままでかまいません）'}`
        : `${loadName(l)}: 名前は「${note}」ですが、${q.device} の a 接点を通っているので、${q.device} が動作している間に点灯します。${q.device} が止まっている間に点灯させるなら、b 接点につなぎます`,
      devices: [l.device, q.device],
      wires: [],
      key: `lamp-contact-mismatch:${l.device}:${l.part ?? ''}`,
    });
  }
}
