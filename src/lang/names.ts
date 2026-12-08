/**
 * 名前の解決（機器種別・パラメータ・端子・電線の属性）の判定と、指摘の文言。
 *
 * 配線言語のコンパイラ（compile.ts）と、図面 JSON の読み込み（src/io/source.ts）の両方がここを使う。
 * 同じ誤りに、どちらの表記でも同じコード・同じ文言の指摘を返すため、判定と文言の組み立てを 1 か所にまとめている。
 *
 * 端子の別名: `機器名.端子` が端子 ID に一致しないとき、次の順に探し、ちょうど 1 つに決まるときだけ受け付ける
 * （図面データには正式な端子 ID を入れる。2 つ以上に当たるときは候補を並べたエラー）。
 * 1. 端子の表示名（label）、または表示名の先頭の語（空白・括弧の前）が一致する端子（ネジ端子のユニットの `R001` など）
 * 2. `/` で区切った端子 ID の一部が一致する端子（`MC1.L1` → `1/L1`）
 * 3. コネクタのピンで、表示名の先頭の語が一致するもの（入出力番号 `R000`、`COM0` など）。
 *    電線をつなぐ先は、そのコネクタにケーブルでつないだ変換端子台の、そのピンと常時導通するネジ端子
 * 4. 親（CPU）の名前で書いた入出力番号（`PLC1.R000`）は、装着したユニットの中から探す
 */
import { cablePin, CABLE_SPECS, getCableSpec } from '../data/cables';
import { TERMINATIONS } from '../data/terminations';
import { TUBE_COLORS, TUBE_ODS, TUBE_TYPES } from '../data/tubes';
import { WIRE_COLORS, WIRE_TYPES } from '../data/wires';
import { buildFamilies } from '../devices/familyRules';
import type { ResolvedDevice } from '../devices/resolve';
import type { ConnectorSpec, DeviceDefinition, TerminalDef } from '../devices/types';
import { cableSpecOf } from '../check/model';
import { compareAddress } from '../model/io';
import { CABLE_WIRE_TYPE, type DiagramDevice, type DiagramWire, type TerminalRef } from '../model/diagram';
import { suggest } from './suggest';

export type DefLookup = (type: string) => DeviceDefinition | undefined;

/** 名前の解決の指摘（位置は呼び出し側が付ける） */
export interface NameIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

/** 定義の params にないが、図面に書けるパラメータ（装着していない I/O ユニットの先頭番号） */
export const EXTRA_PARAMS = ['ioIn', 'ioOut'];
const NUMBER = /^-?\d+(\.\d+)?$/;

/** 色の ID と日本語名 → 色の ID */
export const COLOR_IDS = new Map<string, string>();
for (const c of [...WIRE_COLORS, ...TUBE_COLORS]) {
  COLOR_IDS.set(c.id, c.id);
  if (!COLOR_IDS.has(c.name)) COLOR_IDS.set(c.name, c.id);
}
/** 電線・チューブの種類の ID（ケーブルを含む） */
export const TYPE_IDS = [...WIRE_TYPES.map((t) => t.id), ...TUBE_TYPES.map((t) => t.id), CABLE_WIRE_TYPE];
export const TERMINATION_IDS = TERMINATIONS.map((t) => t.id) as string[];

/** 近い候補、なければ書けるものの一部 */
export function suggestOr(word: string, candidates: string[]): string {
  const near = suggest(word, candidates);
  return near.length ? `もしかして: ${near.join('、')}` : `書けるのは ${candidates.slice(0, 16).join('、')}${candidates.length > 16 ? ' など' : ''}`;
}

// ---------------------------------------------------------------- 機器

/** カタログにない機器種別 */
export function unknownTypeMessage(type: string, defs: DeviceDefinition[]): string {
  const lower = type.toLowerCase();
  const types = defs.map((d) => d.type);
  // 書いた種別の後ろに語が続くもの（keyence.kv-8000 → keyence.kv-8000.cpu）を先に出す
  // その中では、種類の既定の機種（表示灯なら DC24V）を先にする
  const families = buildFamilies(defs);
  const defaults = new Set(families.map((f) => f.defaultType));
  const longer = types.filter((t) => t.startsWith(`${lower}.`) || t.startsWith(`${lower}-`)).sort((a, b) => Number(defaults.has(b)) - Number(defaults.has(a)));
  // 型式そのもの（メーカー名を付けたものも）で書いたとき
  const bare = lower.slice(lower.indexOf('.') + 1);
  const byModel = defs.filter((d) => [lower, bare].includes(d.model.toLowerCase())).map((d) => d.type);
  const near = suggest(type, types);
  // 種類の名前・通称（押しボタン、relay、generic.push など）で書いたときは、その種類の既定の機種を出す
  const byName = longer.length || byModel.length ? [] : typesByFamilyName(lower, families);
  const hints = [...new Set([...longer, ...byModel, ...byName, ...near])].slice(0, 3);
  return `機器種別 "${type}" は機器カタログにありません${hints.length ? `（もしかして: ${hints.join('、')}）` : '（機器種別は「メーカー.型式」の形です。種類の名前や型式で探します: アプリでは「＋ 置く」、配線言語の窓では「名前 = 」の後に名前を打つ、コマンドでは devices <語>）'}`;
}

/** 種類の名前・通称に合うファミリーの、既定の機種（「種別（種類の名前）」の形） */
function typesByFamilyName(lower: string, families: ReturnType<typeof buildFamilies>): string[] {
  // generic.push → push（メーカー名のつもりで付けた接頭辞を外す）
  const word = lower.replace(/^[a-z0-9]+\./, '').replace(/[\s._-]+/g, '');
  if (word.length < 2) return [];
  /** 0: 名前・通称そのもの、1: 通称が書いた語を含む、2: 書いた語が通称を含む、9: 合わない */
  const score = (k: string) => {
    const x = k.toLowerCase().replace(/[\s._-]+/g, '');
    return x === word ? 0 : word.length >= 3 && x.includes(word) ? 1 : x.length >= 3 && word.includes(x) ? 2 : 9;
  };
  return families
    .filter((f) => !f.hidden)
    .map((f) => ({ f, s: Math.min(...[f.name, ...f.keywords].map(score)) }))
    .filter((x) => x.s < 9)
    .sort((a, b) => a.s - b.s)
    .slice(0, 3)
    .map(({ f }) => f)
    .map((f) => `${f.defaultType}（${f.name}）`);
}

/** 宣言していない機器（電線の端・装着先など） */
export function undeclaredDeviceMessage(name: string, ids: Iterable<string>, owners: string[] = []): string {
  const near = suggest(name, ids);
  // 「SW1.BK」のように、ほかの機器の端子 ID の先頭を機器名として書いたとき（シリンダのオートスイッチ CY1.SW1.BK など）
  if (owners.length) return `機器 ${name} が宣言されていません。${owners[0]} の端子のことなら、機器名を前に付けて ${owners[0]} と書きます`;
  return `機器 ${name} が宣言されていません${near.length ? `（もしかして: ${near.join('、')}）` : ''}`;
}

export const mountHostMessage = (id: string, host: string) => `${id}: 装着先の機器 ${host} が宣言されていません`;
export const invalidNameMessage = (id: string) => `機器名「${id}」には空白と . を使えません`;
/** where は「3 行目」など、先に宣言した場所 */
export const duplicateDeviceMessage = (id: string, where: string) => `機器名 ${id} は ${where}で宣言済みです`;
export const isValidDeviceName = (id: string) => !!id && !/[\s.]/.test(id);

/**
 * パラメータ 1 つを解決する。raw は書いた値（言語は文字列、JSON は文字列か数値）、quoted は引用符で囲んだ文字列か。
 * value は図面データに入れる値（入れないときは undefined）。issue の at は指摘する位置（キーか値か）
 */
export function resolveParam(
  id: string,
  def: DeviceDefinition | undefined,
  key: string,
  raw: string | number,
  quoted: boolean,
): { value?: number | string; issue?: NameIssue & { at: 'key' | 'value' } } {
  const text = String(raw);
  const loose = typeof raw === 'number' ? raw : !quoted && NUMBER.test(text) ? Number(text) : text;
  const pd = def?.params?.find((x) => x.key === key);
  if (!def) return { value: loose };
  if (!pd) {
    if (EXTRA_PARAMS.includes(key) || def.netLabel) return { value: loose };
    const keys = (def.params ?? []).map((x) => x.key);
    const near = suggest(key, keys);
    return {
      value: loose,
      issue: {
        severity: 'warning',
        code: 'unknown-param',
        message: `${id}: ${def.type} にパラメータ ${key} はありません（${near.length ? `もしかして: ${near.join('、')}` : keys.length ? `あるのは ${keys.join('、')}` : 'パラメータのない機器です'}）`,
        at: 'key',
      },
    };
  }
  if (pd.input === 'text') return { value: text };
  const opt = pd.options.find((o) => String(o.value) === text) ?? (NUMBER.test(text) ? pd.options.find((o) => o.value === Number(text)) : undefined);
  if (opt) return { value: opt.value };
  return {
    issue: {
      severity: 'error',
      code: 'invalid-param',
      message: `${id}: ${pd.label}（${pd.key}）に ${text} は選べません（選べるのは ${pd.options.map((o) => String(o.value)).join('、')}）`,
      at: 'value',
    },
  };
}

// ---------------------------------------------------------------- 電線

export const selfWireMessage = (r: TerminalRef) => `${r.device}.${r.terminal} を同じ端子につないでいます`;
/** where は「3 行目」など、先に書いた場所 */
export const duplicateWireMessage = (a: TerminalRef, b: TerminalRef, where: string) => `${a.device}.${a.terminal} と ${b.device}.${b.terminal} は ${where}でもつないでいます`;
export const wireSizeMessage = (wireType: string, sizeSq: number) => {
  const spec = WIRE_TYPES.find((t) => t.id === wireType);
  return `${wireType} に ${sizeSq}sq はありません（${spec?.sizes.join('、') ?? ''}）`;
};
/** その種類にない太さか（種類が分からなければ確かめない） */
export const isBadWireSize = (wireType: string, sizeSq: number) => {
  const spec = WIRE_TYPES.find((t) => t.id === wireType);
  return !!spec && !spec.sizes.includes(sizeSq);
};
export const tubeSizeMessage = (od: number) => `チューブの外径 ${od}mm は選べません（${TUBE_ODS.join('、')}）`;
export const isBadTubeSize = (od: number) => !TUBE_ODS.includes(od);
export const unknownCableMessage = (id: string) => `変換ケーブル ${id} はありません（${suggestOr(id, CABLE_SPECS.map((c) => c.id))}）`;
export const isUnknownCable = (id: string) => !getCableSpec(id);
export const colorMessage = (v: string) => `電線色 ${v} はありません（${suggestOr(v, [...COLOR_IDS.keys()])}）`;
export const wireTypeMessage = (v: string) => `電線の種類 ${v} はありません（${suggestOr(v, TYPE_IDS)}）`;
export const terminationMessage = (v: string) => `端末処理 ${v} はありません（${TERMINATION_IDS.join('、')}）`;

// ---------------------------------------------------------------- 図面の設定

export const requiredPLMessage = 'requiredPL は a〜e のいずれかです';
export const tubeRollMessage = (v: string) => `tubeRoll は 20 か 100 です（${v} は選べません）`;
export const operationSecondsMessage = (v: string) => `工程の時間 ${v} を読めません（10s のように、0 より大きい秒数を書きます）`;
export const operationNameMessage = '工程の名前がありません（operation "搬送" 10s のように書きます）';
export const operationDeviceMessage = (step: string, name: string, ids: Iterable<string>) => {
  const near = suggest(name, ids);
  return `工程「${step}」の off: 機器 ${name} が宣言されていません${near.length ? `（もしかして: ${near.join('、')}）` : ''}`;
};

export const expectNameMessage = '動きの期待の名前がありません（expect "運転と停止" { PB2 => MC1 on } のように書きます）';
export const expectStateMessage = (target: string, v: string) => `${target} の状態 ${v} は書けません（on: 電圧がかかる、off: かからない、star・delta: 6 本出しの電動機の結線、forward・reverse: 三相の電動機の正転・逆転）`;
export const expectEmptyMessage = (name: string) => `動きの期待「${name}」に、確かめる行がありません（{ } の中に PB2 => MC1 on のように、操作と、そのあとの状態を書きます）`;
export const expectDuplicateMessage = (target: string) => `${target} の状態が、同じ行に 2 回書かれています（後のほうを読みます）`;

// ---------------------------------------------------------------- 端子

export type Port = Pick<TerminalDef, 'id' | 'role' | 'connector'>;

/** 端子を探す範囲（解決済みの機器と、コネクタどうしのケーブル） */
export interface NameScope {
  byId: Map<string, DiagramDevice>;
  /** 機器名 → 装着で決まる値を加えたパラメータで解決した機器（機器種別が不明な機器は入らない） */
  resolved: Map<string, ResolvedDevice>;
  /** コネクタどうしのケーブル（別名で書いた入出力番号から、変換端子台の端子を探すのに使う） */
  cables: Pick<DiagramWire, 'from' | 'to' | 'cable'>[];
}

export type TerminalResolution =
  /** ref は正式な端子 ID（別名で書いたときは、つなぐ先の端子。機器が変わることがある） */
  | { kind: 'ok'; ref: TerminalRef; port: Port; alias?: string }
  /** 機器種別が不明な機器の端子（重ねて誤りを出さない） */
  | { kind: 'unknown' }
  | { kind: 'error'; code: string; message: string; at: 'device' | 'terminal' };

/** 表示名の先頭の語（空白・括弧の前） */
export const firstWord = (label: string) => label.split(/[\s(（]/)[0] || label;

const pinConnector = (r: ResolvedDevice, pinId: string) => r.terminals.find((x) => x.connector && pinId.startsWith(`${x.id}#`));

/**
 * コネクタのピンと常時導通するネジ端子を、そのコネクタにケーブルでつないだ相手（変換端子台など）から探す。
 * 見つからなければ、直し方つきの誤り
 */
function adapterTerminal(scope: NameScope, device: string, pinId: string, written: string): { ref: TerminalRef; port: Port } | { message: string } {
  const r = scope.resolved.get(device)!;
  const cn = pinConnector(r, pinId);
  const label = r.pin(pinId)?.label;
  const what = `${device}.${written} は ${cn ? `コネクタ ${device}.${cn.id} の` : ''}ピン ${pinId}${label && label !== written ? `（${label}）` : ''}です`;
  if (!cn?.connector) return { message: `${what}。電線は変換端子台の端子につなぎます` };
  const n = Number(pinId.slice(cn.id.length + 1));
  const hint = `\`CBL1: ${device}.${cn.id} -- TB1.CN\` のようにケーブルでつないでから書きます`;
  const at = (x: TerminalRef) => x.device === device && x.terminal === cn.id;
  const cables = scope.cables.filter((w) => at(w.from) || at(w.to));
  for (const w of cables) {
    const mine = at(w.from) ? w.from : w.to;
    const other = at(w.from) ? w.to : w.from;
    const or = scope.resolved.get(other.device);
    const oc = or?.terminal(other.terminal)?.connector;
    if (!or || !oc) continue;
    // ケーブルでつながる相手のピン（変換ケーブルの種類があればその対応で）
    const a: ConnectorSpec = mine === w.from ? cn.connector : oc;
    const b: ConnectorSpec = mine === w.from ? oc : cn.connector;
    const spec = cableSpecOf({ cable: w.cable } as DiagramWire, a, b);
    let j: number | undefined;
    if (mine === w.from) j = cablePin(spec, a.kind, b.kind, n, b.pins);
    else for (let i = 1; i <= a.pins && j === undefined; i++) if (cablePin(spec, a.kind, b.kind, i, b.pins) === n) j = i;
    if (j === undefined) continue;
    const otherPin = `${other.terminal}#${j}`;
    // 相手の機器の中の常時導通の経路で、そのピンとつながるネジ端子
    const group = new Set([otherPin]);
    for (let changed = true; changed; ) {
      changed = false;
      for (const l of or.links) {
        if (l.switch) continue;
        if (group.has(l.from) !== group.has(l.to)) {
          group.add(l.from);
          group.add(l.to);
          changed = true;
        }
      }
    }
    const screw = or.terminals.find((t) => group.has(t.id) && t.role !== 'connector');
    if (screw) return { ref: { device: other.device, terminal: screw.id }, port: screw };
    return { message: `${what}。ケーブルの先の ${other.device}.${otherPin} には電線をつなぐ端子がありません` };
  }
  if (cables.length) return { message: `${what}。${device}.${cn.id} の先に変換端子台がつながっていません（${hint}）` };
  return { message: `${what}。${device}.${cn.id} に変換端子台がつながっていません。${hint}` };
}

/** 入出力番号を、連続した範囲（R200〜R215 など）に分ける。X・Y は 16 進、ほかは 10 進（model/io.ts の compareAddress と同じ） */
function addressRuns(list: string[]): string[] {
  const num = (a: string) => {
    const m = /^([A-Za-z]*)([0-9A-Fa-f]+)$/.exec(a);
    return m ? parseInt(m[2], /^[XYxy]$/.test(m[1]) ? 16 : 10) : NaN;
  };
  const sorted = [...new Set(list)].sort(compareAddress);
  const runs: string[][] = [];
  for (const a of sorted) {
    const last = runs[runs.length - 1];
    if (last && num(a) - num(last[last.length - 1]) === 1) last.push(a);
    else runs.push([a]);
  }
  return runs.map((r) => (r.length === 1 ? r[0] : `${r[0]}〜${r[r.length - 1]}`));
}

/** 機器の入出力番号（R000 など）の範囲。入力と出力に分ける（入出力のない機器は空） */
function ioRanges(r: ResolvedDevice): { dir: 'in' | 'out'; ranges: string }[] {
  const outputs = new Set(r.links.filter((l) => l.switch === 'output').map((l) => l.from));
  const by = { in: [] as string[], out: [] as string[] };
  for (const t of [...r.terminals, ...r.pins]) {
    const dir = t.signal?.dir === 'in' ? 'in' : outputs.has(t.id) || (t.signal?.dir === 'out' && (t.signal.kind === 'analog-v' || t.signal.kind === 'analog-i')) ? 'out' : undefined;
    if (dir && t.label) by[dir].push(firstWord(t.label));
  }
  return (['in', 'out'] as const).filter((dir) => by[dir].length).map((dir) => ({ dir, ranges: addressRuns(by[dir]).join('、') }));
}

/** 無い入出力番号を書いたときに添える、その機器（本体名ならユニットごと）で使える番号の範囲。入出力番号の形でなければ空 */
function ioRangeHint(scope: NameScope, device: string, written: string): string {
  const shape = (s: string) => /^([A-Za-z]+)[0-9A-Fa-f]+$/.exec(s)?.[1].toUpperCase();
  const want = shape(written);
  if (!want) return '';
  const members = [device, ...[...scope.byId.values()].filter((x) => x.mount?.device === device).map((x) => x.id)];
  const rows = members.flatMap((id) => {
    const r = scope.resolved.get(id);
    return r ? ioRanges(r).map((x) => ({ id, ...x })) : [];
  });
  if (!rows.some((x) => /^[A-Za-z]+/.exec(x.ranges)?.[0].toUpperCase() === want)) return '';
  const dirName = (d: 'in' | 'out') => (d === 'in' ? '入力' : '出力');
  if (new Set(rows.map((x) => x.id)).size === 1) {
    return `。${rows[0].id} の入出力番号は ${rows.map((x) => (rows.length > 1 ? `${dirName(x.dir)} ${x.ranges}` : x.ranges)).join('、')} です（装着位置で決まります）`;
  }
  return `。${device} の入出力番号はユニットごとに ${rows.map((x) => `${x.id}（${dirName(x.dir)}）${x.ranges}`).join('、')} です（装着位置で決まります）`;
}

/**
 * 入出力のない本体（PLC の CPU など）の名前で入出力番号を書いたが、ユニットを装着していないときの案内。
 * 入出力ユニットを親の `{ }` の外に宣言すると装着されず、`PLC1.R000` と書けない
 */
function unmountedHint(scope: NameScope, device: string, written: string): string {
  if (!/^[A-Za-z]+[0-9A-Fa-f]+$/.test(written)) return '';
  const r = scope.resolved.get(device);
  if (r?.def.category !== 'plc' || ioRanges(r).length) return '';
  if ([...scope.byId.values()].some((x) => x.mount?.device === device)) return '';
  // その番号を持つ、どこにも装着していないユニット
  const loose = [...scope.byId.values()].find((x) => {
    const xr = x.id !== device && !x.mount ? scope.resolved.get(x.id) : undefined;
    if (xr?.def.category !== 'plc') return false;
    const h = byLabel(xr, x.id, written);
    return h.terminals.length + h.pins.length > 0;
  });
  if (loose) {
    return `。${loose.id} は ${device} に装着されていません。${device} の \`{ }\` の中に宣言すると（${device} = ${r.def.type} { ${loose.id} = ${scope.resolved.get(loose.id)!.def.type} }）${device}.${written} と書けます。このままなら ${loose.id}.${written} と書きます`;
  }
  return `。${device} に入出力ユニットを装着していません。入出力ユニットは ${device} の \`{ }\` の中に宣言します（例: ${device} = ${r.def.type} { IN1 = 入力ユニットの種別 }）`;
}

interface Candidate {
  device: string;
  terminal: string;
  label?: string;
  pin: boolean;
}

/** 1・3 の手順（表示名・表示名の先頭の語）で当たる端子とピン */
function byLabel(r: ResolvedDevice, device: string, name: string): { terminals: Candidate[]; pins: Candidate[] } {
  // 印字の −・＋（全角や数学記号）は、半角の - + でも書ける（PLC1.- は印字「−」の端子）
  const plain = (x: string) => x.replace(/[−－]/g, '-').replace(/＋/g, '+');
  const hit = (label: string | undefined) => !!label && (plain(label) === plain(name) || plain(firstWord(label)) === plain(name));
  return {
    terminals: r.terminals.filter((t) => hit(t.label)).map((t) => ({ device, terminal: t.id, label: t.label, pin: false })),
    pins: r.pins.filter((p) => hit(p.label)).map((p) => ({ device, terminal: p.id, label: p.label, pin: true })),
  };
}

/** 候補の端子がすべて、機器の中で常時つながっているか（端子台の同じ極の両側 1a・1b など） */
function sameConductor(r: ResolvedDevice | undefined, list: Candidate[]): boolean {
  if (!r || list.length < 2 || list.some((c) => c.pin || c.device !== list[0].device)) return false;
  const uf = new Map<string, string>();
  const find = (x: string): string => {
    const p = uf.get(x) ?? x;
    if (p === x) return x;
    const root = find(p);
    uf.set(x, root);
    return root;
  };
  for (const l of r.links) if (!l.switch) uf.set(find(l.from), find(l.to));
  return list.every((c) => find(c.terminal) === find(list[0].terminal));
}

const ambiguous = (device: string, written: string, list: Candidate[], r?: ResolvedDevice): TerminalResolution => ({
  kind: 'error',
  code: 'ambiguous-terminal',
  message: `${device}.${written} に当たる端子が ${list.length} 個あります（${list
    .slice(0, 8)
    .map((c) => `${c.device}.${c.terminal}${c.label && c.label !== c.terminal ? `「${c.label}」` : ''}`)
    .join('、')}${list.length > 8 ? ' など' : ''}）。${
    new Set(list.map((c) => c.device)).size > 1
      ? `装着したユニットの機器名で書きます（${list[0].device}.${written} など）`
      : sameConductor(r, list)
        ? `どれも機器の中でつながった同じ極（端子台の両側など）なので、どれにつないでも同じです。端子 ID で書きます（例: ${list[0].device}.${list[0].terminal}）`
        : '端子 ID で書きます'
  }`,
  at: 'terminal',
});

/**
 * `機器名.端子` を正式な端子に解決する。
 * forComment: コメントを付ける端子（コネクタのピンも書ける。入出力番号で書いたピンは、変換端子台ではなくピンそのもの）
 */
export function resolveTerminal(scope: NameScope, device: string, terminal: string, opts: { forComment?: boolean } = {}): TerminalResolution {
  const d = scope.byId.get(device);
  if (!d) {
    // 書いた「機器名.端子」が、そのままほかの機器の端子 ID になっているとき（CY1 の端子 SW1.BK を SW1.BK と書いた、など）は、その書き方を示す
    const id = `${device}.${terminal}`;
    const owners = [...scope.resolved].filter(([, x]) => !!x.terminal(id)).map(([owner]) => `${owner}.${id}`);
    return { kind: 'error', code: 'unknown-device', message: undeclaredDeviceMessage(device, scope.byId.keys(), owners), at: 'device' };
  }
  const r = scope.resolved.get(device);
  if (!r) return { kind: 'unknown' };
  const t = r.terminal(terminal);
  if (t) return { kind: 'ok', ref: { device, terminal }, port: t };
  const pin = r.pin(terminal);
  if (pin && opts.forComment) return { kind: 'ok', ref: { device, terminal }, port: pin };
  if (pin) {
    const connector = pinConnector(r, terminal);
    return {
      kind: 'error',
      code: 'pin-wire',
      message: `${device}.${terminal} はコネクタのピンで、電線を直接つなげません${connector ? `（コネクタ ${device}.${connector.id} をケーブルで変換端子台などへつなぎ、その端子に電線をつなぎます）` : ''}`,
      at: 'terminal',
    };
  }

  // ピンを選んだときの解決（コメントはピンそのもの、電線は変換端子台のネジ端子）
  const viaPin = (c: Candidate): TerminalResolution => {
    const cr = scope.resolved.get(c.device)!;
    if (opts.forComment) return { kind: 'ok', ref: { device: c.device, terminal: c.terminal }, port: cr.pin(c.terminal)!, alias: terminal };
    const a = adapterTerminal(scope, c.device, c.terminal, c.device === device ? terminal : `${terminal}`);
    if ('message' in a) return { kind: 'error', code: 'pin-wire', message: a.message, at: 'terminal' };
    return { kind: 'ok', ...a, alias: terminal };
  };
  const pick = (c: Candidate): TerminalResolution => {
    if (c.pin) return viaPin(c);
    return { kind: 'ok', ref: { device: c.device, terminal: c.terminal }, port: scope.resolved.get(c.device)!.terminal(c.terminal)!, alias: terminal };
  };

  // 1. 表示名・表示名の先頭の語
  const own = byLabel(r, device, terminal);
  if (own.terminals.length === 1) return pick(own.terminals[0]);
  if (own.terminals.length > 1) return ambiguous(device, terminal, own.terminals, r);
  // 2. / で区切った端子 ID の一部
  const parts = r.terminals.filter((x) => x.id.includes('/') && x.id.split('/').includes(terminal)).map((x): Candidate => ({ device, terminal: x.id, label: x.label, pin: false }));
  if (parts.length === 1) return pick(parts[0]);
  if (parts.length > 1) return ambiguous(device, terminal, parts);
  // 3. コネクタのピンの入出力番号
  if (own.pins.length === 1) return pick(own.pins[0]);
  if (own.pins.length > 1) return ambiguous(device, terminal, own.pins);
  // 4. 親の名前で書いた入出力番号（装着したユニットから探す）
  const units = [...scope.byId.values()].filter((x) => x.mount?.device === device && scope.resolved.has(x.id));
  if (units.length) {
    const found = units.flatMap((u) => {
      const h = byLabel(scope.resolved.get(u.id)!, u.id, terminal);
      return h.terminals.length ? h.terminals : h.pins;
    });
    if (found.length === 1) return pick(found[0]);
    if (found.length > 1) return ambiguous(device, terminal, found);
  }

  const ids = r.terminals.map((x) => x.id);
  const near = suggest(terminal, opts.forComment ? [...ids, ...r.pins.map((x) => x.id)] : ids);
  // 端子の少ない機器は、表示名（電線の色・役割）も添える（センサーの BN「茶 +V」など。OUT と書いた人が黒を選べるように）
  const shown = (x: TerminalDef) => (ids.length <= 8 && x.label && x.label !== x.id ? `${x.id}「${x.label}」` : x.id);
  const list = ids.length > 40 ? `${ids.slice(0, 40).join('、')} など ${ids.length} 個` : r.terminals.map(shown).join('、');
  return {
    kind: 'error',
    code: 'unknown-terminal',
    message: `${device}（${r.def.model}）に端子 ${terminal} はありません${near.length ? `（もしかして: ${near.join('、')}）` : ''}。端子: ${list || 'なし'}${ioRangeHint(scope, device, terminal) || unmountedHint(scope, device, terminal)}`,
    at: 'terminal',
  };
}

/** 端子の役割を見る（端子かピン。機器種別・端子が不明なら undefined） */
export function portOf(scope: Pick<NameScope, 'resolved'>, r: TerminalRef): Port | undefined {
  const x = scope.resolved.get(r.device);
  return x?.terminal(r.terminal) ?? x?.pin(r.terminal);
}
