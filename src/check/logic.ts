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
import { coilSurgeSuppressed, hasInductiveCoil } from '../devices/surge';
import { key, netIsWired, terminalName, type DeviceInfo, type Model, type Push, type SwitchLink } from './model';

export interface LogicLiteral {
  /** 同じ条件をまとめる ID */
  id: string;
  /** 表示（例: PB1(b)、MC1(a)、OUT1.R200(出力)） */
  text: string;
  /** 条件を作る機器 */
  device: string;
  /** 反対の条件の ID（a 接点と b 接点。同じ項に両方あれば成り立たない） */
  opposite?: string;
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

/** 接点・出力 1 つを、条件の 1 語にする */
function literalOf(m: Model, s: SwitchLink): LogicLiteral {
  const l = s.link;
  if (l.switch === 'output') return { id: `out:${s.a}`, text: `${terminalName(m, s.a).split(/[\s(（]/)[0]}(出力)`, device: s.device };
  if (l.positions?.length) return { id: `pos:${s.device}:${l.positions.join('/')}`, text: `${s.device}(位置 ${l.positions.join('・')})`, device: s.device };
  if (l.safetyContact) return { id: `ext:${s.device}:${l.from}-${l.to}`, text: `${s.device}(外部の b 接点 ${l.from}-${l.to})`, device: s.device };
  const unit = l.actor ? `${s.device}[${l.actor}]` : s.device;
  const timed = l.timed ? '限時 ' : '';
  const kind = l.switch === 'NC' ? 'b' : 'a';
  const base = `${unit}:${l.timed ?? ''}`;
  return { id: `${base}:${kind}`, text: `${unit}(${timed}${kind})`, device: s.device, opposite: `${base}:${kind === 'a' ? 'b' : 'a'}` };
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
    parts.push(`（${alts.join(' または ')}）`);
  }
  return parts.join(' かつ ').replaceAll('かつ （', 'かつ（');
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

  const edges = new Map<string, Edge[]>();
  for (const s of m.switchLinks) {
    const a = root(s.a);
    const b = root(s.b);
    if (a === b) continue;
    const lit = literalOf(m, s);
    edges.set(a, [...(edges.get(a) ?? []), { to: b, lit }]);
    edges.set(b, [...(edges.get(b) ?? []), { to: a, lit }]);
  }

  /** 端子から電源までの経路（接点の並びは、電源に近い順）。多すぎるときは undefined */
  const pathsFrom = (start: string): Path[] | undefined => {
    const out: Path[] = [];
    let steps = 0;
    let over = false;
    const visit = (node: string, lits: LogicLiteral[], seen: Set<string>) => {
      if (over) return;
      const pole = poles.get(node);
      if (pole) {
        const extra = ossd.get(node);
        out.push({ pole, lits: extra ? [extra, ...lits] : lits });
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
  };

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
    if (paths.some((p) => !p.length)) return void result.push({ ...base, kind: 'never', terms: [], text: 'どの接点を閉じても、電源に届きません' });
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
    if (!terms.length) return void result.push({ ...base, kind: 'never', terms: [], text: 'どの接点を閉じても、電圧がかかりません（両端が同じ極につながります）' });
    if (terms.length > MAX_TERMS) return void result.push({ ...base, kind: 'complex', terms: [], text: '経路が多く、まとめられません' });
    if (terms.some((t) => !t.length)) return void result.push({ ...base, kind: 'always', terms: [], text: '常時（接点を通らずに、電源につながっています）' });
    result.push({ ...base, kind: 'when', terms, text: logicText(terms) });
  };

  for (const info of m.devices.values()) {
    const { device, def, r } = info;
    const id = device.id;
    const has = (t: string) => m.terminals.has(key(id, t));
    // 記号の要素のない受電端子: 電磁接触器・リレー・電磁弁ならコイル、ほかは電源の入力（電源装置・PLC・センサーなど）
    const fallback: LoadKind = def.category === 'contactor' || def.category === 'valve' ? 'coil' : 'other';
    // サージキラーは負荷として読み返さない（コイルと同じ条件になるだけ）
    if (def.surgeAbsorber) continue;
    const elements = (def.schematic?.elements ?? []).filter((e) => e.terminals.length >= 2 && e.terminals.every(has));
    const internal = typeof def.internalLoads === 'function' ? def.internalLoads(r.params) : (def.internalLoads ?? []);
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

/** 負荷の名前（機器名と、機器の中の負荷） */
export const loadName = (l: LoadLogic) => (l.part ? `${l.device}（${l.part}）` : l.device);

/**
 * 接点の端子につないだのに、その接点に関係なく電圧がかかる負荷（表示灯を、接点の電源側の端子につないだ、など）。
 * 渡り配線で端子を借りているだけのこともあるので、注意にとどめる。
 */
export function checkLoadLogic(m: Model, push: Push) {
  const isMainPole = (s: SwitchLink) => {
    const role = m.terminals.get(s.a)?.terminal.role;
    return s.link.switch === 'NO' && (role === 'line' || role === 'load');
  };
  // 主接点のある電磁接触器のコイルが常時励磁されるものは coil-always-on で知らせる
  const contactors = new Set(m.switchLinks.filter(isMainPole).map((s) => s.device));
  const root = (k: string) => m.fixed.find(k);
  // サージキラーの両端のまとまり
  const absorbers = [...m.devices.values()]
    .filter((d) => d.def.surgeAbsorber)
    .map((d) => new Set(d.r.terminals.map((t) => root(key(d.device.id, t.id)))));
  const logic = loadLogic(m);
  const noted = new Set<string>();
  for (const l of logic) {
    // 接点・出力で切る DC のコイルに、並列のサージキラーがない
    if (l.load !== 'coil' || l.kind !== 'when' || l.system !== 'DC' || noted.has(l.device)) continue;
    const info = m.devices.get(l.device)!;
    if (coilSurgeSuppressed(info.def) || !hasInductiveCoil(info.def, info.r.links)) continue;
    const ends = l.terminals.map(root);
    if (absorbers.some((a) => ends.every((g) => a.has(g)))) continue;
    noted.add(l.device);
    push({
      severity: 'info',
      rule: 'surge-missing',
      message: `${l.device}: DC のコイルを接点・出力で切りますが、コイルと並列のサージキラーがありません（ダイオード形のサージキラー generic.surge-killer.diode を、+ をコイルの + 側、− を − 側にして並列につなぎます${info.def.coilSurgeSuppressed === false ? '' : '。サージ吸収素子を内蔵した機種なら不要です。機種の仕様を確かめてください'}）`,
      devices: [l.device],
      wires: [],
      key: `surge-missing:${l.device}`,
    });
  }
  for (const l of logic) {
    if (!l.actuator || (l.kind !== 'always' && l.kind !== 'when')) continue;
    if (l.kind === 'always' && contactors.has(l.device)) continue;
    const used = new Set(l.terms.flat().map((x) => x.id));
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
}
