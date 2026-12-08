/**
 * 図面データ（JSON交換フォーマット）の型と読み書き。
 *
 * 生成AIが読み書きしやすいよう、機器は id（= 機器名。例: 'ELB1'）で参照し、
 * 電線は from/to に { device, terminal } を持つ単純な構造にしている。
 */
import { DEFAULT_TUBE, isTubeType } from '../data/tubes';
import { DEFAULT_WIRE } from '../data/wires';
import type { ParamValues, Termination, TerminalSide } from '../devices/types';
import { parseSchematic, serializeSchematic, type Schematic } from '../schematic/model';

export const DIAGRAM_FORMAT = 'conneko-diagram';
export const DIAGRAM_VERSION = 1;

/** コネクタどうしをつなぐケーブルの wireType（色・太さは使わない） */
export const CABLE_WIRE_TYPE = 'CABLE';

/** エアのチューブか（wireType がチューブの種類） */
export const isTube = (w: Pick<DiagramWire, 'wireType'>) => isTubeType(w.wireType);

export interface DiagramDevice {
  /** 機器名（図面内で一意。例: 'ELB1'） */
  id: string;
  /** 機器種別（DeviceDefinition.type） */
  type: string;
  /** キャンバス上の位置（左上） */
  x: number;
  y: number;
  params?: ParamValues;
  /** 増設ユニットの連結・ベースユニットへの装着（装着先の機器名と位置。位置は 1 から） */
  mount?: Mount;
  /** 配置するシートのID（省略時は最初のシート） */
  sheet?: string;
  /** 端子・ピンごとのコメント（PLC の入出力のコメントなど。キーは端子IDまたはピンID） */
  comments?: Record<string, string>;
  /** 機器のコメント（何をするものか。例: 'ワーク検出（コンベア入口）'） */
  note?: string;
}

/** 図面のシート（回路の意味ごとに分けるタブ） */
export interface Sheet {
  id: string;
  name: string;
}

export interface Mount {
  device: string;
  slot: number;
}

export interface TerminalRef {
  device: string;
  terminal: string;
}

export interface DiagramWire {
  id: string;
  from: TerminalRef;
  to: TerminalRef;
  /** 線番 */
  wireNo?: string;
  /** 電線色ID（src/data/wires.ts の WIRE_COLORS） */
  color: string;
  /** 太さ（公称断面積 mm²） */
  sizeSq: number;
  /** 電線の種類ID（src/data/wires.ts の WIRE_TYPES）。エアのチューブはチューブの種類ID（src/data/tubes.ts の TUBE_TYPES。'TU' など） */
  wireType: string;
  /** エアのチューブの外径[mm]（チューブのときだけ。color はチューブの色ID、sizeSq は使わない） */
  tubeOD?: number;
  /**
   * 変換ケーブルの種類（src/data/cables.ts の ID。ケーブルのときだけ）。両端のピンの対応が製品で違うケーブルで選ぶ。
   * 省略時は、コネクタの defaultCable、なければ同じ番号のピンどうしがつながる
   */
  cable?: string;
  /** 電線の端末処理（from 側・to 側。src/data/terminations.ts の ID）。端子の wire.methods と合わなければ警告する */
  fromTermination?: Termination;
  toTermination?: Termination;
  /** 配線の曲がり位置の調整量[px]。自動配置からのずれ */
  bend?: number;
  /**
   * 手で編集した経路（両端のスタブの先どうしの間の頂点。キャンバス上の座標）。
   * 指定すると自動の経路の代わりに、これを直交につないだ折れ線で描く
   */
  route?: { x: number; y: number }[];
  /** 端子から電線を出す向き（from 側・to 側）。省略時は自動（端子の向き。相手がリンクなら左右はリンクの側） */
  fromSide?: TerminalSide;
  toSide?: TerminalSide;
}

/** 図面全体の設定 */
/**
 * 運転の工程（同時に使う機器の組）。「電流の余裕」で、遮断器ごとに工程ごとの電流の合計を求めて定格と比べる。
 * 書いていない機器は動いているとみなす（あとから足した機器も安全側に数える）ので、止まっている機器を off に書く
 */
export interface OperationStep {
  name: string;
  /** 工程の時間[s]（グラフの横幅） */
  seconds: number;
  /** この工程で止まっている機器 ID */
  off?: string[];
}

/** 「動きの期待」で書ける状態（on: 電圧がかかる、off: かからない、star・delta: 6 本出しの電動機の結線、forward・reverse: 三相の電動機の回る向き） */
export const EXPECT_STATES = ['on', 'off', 'star', 'delta', 'forward', 'reverse'] as const;
export type ExpectState = (typeof EXPECT_STATES)[number];

/** 動きの期待の 1 行（操作と、そのあとの状態） */
export interface ExpectStep {
  /**
   * 操作（「動かして確かめる」・コマンドの sim と同じ書き方。順に行う）。
   * `PB2`（押して離す。タイマーは時間がたつ）、`+EMG1` / `-EMG1`（動作させたまま / 戻す）、`COS1=2`（位置を選ぶ）。
   * 空なら、何も操作しない（その時点の状態を確かめる）
   */
  do: string[];
  /** そのあとの状態（コイル・表示灯・電磁弁・電動機・PLC の入力の名前 → 状態） */
  see: Record<string, ExpectState>;
}

/** 動きの期待（設計の意図を図面に書いておく。配線チェックが、そのとおりに動くかを確かめる）。行は、前の行の続きから動かす */
export interface ExpectCase {
  name: string;
  steps: ExpectStep[];
}

export interface DiagramSettings {
  /** 安全機能に要求するパフォーマンスレベル（ISO 13849-1）。指定すると、それを下回る安全機器を警告する */
  requiredPL?: 'a' | 'b' | 'c' | 'd' | 'e';
  /** 図面名・作成者・版（印刷の図面枠に入れる） */
  title?: string;
  author?: string;
  revision?: string;
  /** 部品表のチューブの巻の長さ[m]（SMC の TU は 20m 巻と 100m 巻）。省略時は 20 */
  tubeRoll?: 20 | 100;
  /** 運転の工程（同時に使う機器の組）。省略時はすべての機器を同時に使うとみなす */
  operation?: OperationStep[];
  /** 動きの期待（操作と、そのあとに電圧がかかっている・いないはずのもの）。配線チェックが確かめる */
  expect?: ExpectCase[];
}

export interface Diagram {
  devices: DiagramDevice[];
  wires: DiagramWire[];
  settings?: DiagramSettings;
  /** シート。省略時は 1 枚（DEFAULT_SHEET） */
  sheets?: Sheet[];
  /** 展開図の配置（src/schematic/model.ts）。展開図を作っていなければ省略 */
  schematic?: Schematic;
}

export const DEFAULT_SHEET: Sheet = { id: 'S1', name: 'シート1' };

/** 図面のシート一覧（未指定なら既定の 1 枚） */
export function sheetsOf(d: Diagram): Sheet[] {
  return d.sheets?.length ? d.sheets : [DEFAULT_SHEET];
}

/** 機器のシートID（未指定・存在しないシートなら最初のシート） */
export function sheetOf(d: Diagram, device: DiagramDevice): string {
  const sheets = sheetsOf(d);
  return device.sheet && sheets.some((s) => s.id === device.sheet) ? device.sheet : sheets[0].id;
}

export interface DiagramFile extends Diagram {
  format: typeof DIAGRAM_FORMAT;
  version: number;
  /** 図面の説明（任意） */
  title?: string;
}

export function emptyDiagram(): Diagram {
  return { devices: [], wires: [] };
}

export function toDiagramFile(diagram: Diagram, title?: string): DiagramFile {
  return {
    format: DIAGRAM_FORMAT,
    version: DIAGRAM_VERSION,
    ...(title ? { title } : {}),
    ...(diagram.settings && Object.keys(diagram.settings).length ? { settings: diagram.settings } : {}),
    ...(diagram.sheets?.length ? { sheets: diagram.sheets } : {}),
    devices: diagram.devices.map((d) => ({
      id: d.id,
      type: d.type,
      x: Math.round(d.x),
      y: Math.round(d.y),
      ...(d.params && Object.keys(d.params).length ? { params: d.params } : {}),
      ...(d.mount ? { mount: d.mount } : {}),
      ...(d.sheet && diagram.sheets?.length ? { sheet: d.sheet } : {}),
      ...(d.comments && Object.keys(d.comments).length ? { comments: d.comments } : {}),
      ...(d.note ? { note: d.note } : {}),
    })),
    wires: diagram.wires.map((w) => ({
      id: w.id,
      from: w.from,
      to: w.to,
      ...(w.wireNo ? { wireNo: w.wireNo } : {}),
      color: w.color,
      sizeSq: w.sizeSq,
      wireType: w.wireType,
      ...(w.tubeOD ? { tubeOD: w.tubeOD } : {}),
      ...(w.cable ? { cable: w.cable } : {}),
      ...(w.fromTermination ? { fromTermination: w.fromTermination } : {}),
      ...(w.toTermination ? { toTermination: w.toTermination } : {}),
      ...(w.bend ? { bend: Math.round(w.bend) } : {}),
      ...(w.route ? { route: w.route.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })) } : {}),
      ...(w.fromSide ? { fromSide: w.fromSide } : {}),
      ...(w.toSide ? { toSide: w.toSide } : {}),
    })),
    ...(diagram.schematic?.sheets.length ? { schematic: serializeSchematic(diagram.schematic) } : {}),
  };
}

export class DiagramParseError extends Error {}

const isTermination = (v: unknown): v is Termination => v === 'ferrule' || v === 'ring' || v === 'fork' || v === 'bare';
const isSide = (v: unknown): v is TerminalSide => v === 'top' || v === 'bottom' || v === 'left' || v === 'right';

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseRef(v: unknown, where: string): TerminalRef {
  if (isObj(v) && typeof v.device === 'string' && typeof v.terminal === 'string') {
    return { device: v.device, terminal: v.terminal };
  }
  // AI が "ELB1.L1" のような文字列で書いてきた場合も受け付ける
  if (typeof v === 'string' && v.includes('.')) {
    const i = v.indexOf('.');
    return { device: v.slice(0, i), terminal: v.slice(i + 1) };
  }
  throw new DiagramParseError(`${where} は { "device": "...", "terminal": "..." } の形式で指定してください`);
}

/**
 * JSON文字列（または解析済みオブジェクト）を図面データとして読み込む。
 * 電線の id や属性が省略されている場合は補完する（AI が出力したデータを想定）。
 */
export function parseDiagram(input: string | unknown): Diagram {
  let raw: unknown = input;
  if (typeof input === 'string') {
    // コードブロックで囲まれた AI の出力もそのまま貼れるようにする
    const text = input.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new DiagramParseError(`JSONとして読み込めません: ${(e as Error).message}`);
    }
  }
  if (!isObj(raw)) throw new DiagramParseError('図面データはオブジェクトである必要があります');
  if (raw.format !== undefined && raw.format !== DIAGRAM_FORMAT) {
    throw new DiagramParseError(`format が "${DIAGRAM_FORMAT}" ではありません`);
  }
  if (!Array.isArray(raw.devices)) throw new DiagramParseError('devices が配列ではありません');
  const wiresRaw = raw.wires ?? [];
  if (!Array.isArray(wiresRaw)) throw new DiagramParseError('wires が配列ではありません');

  const devices: DiagramDevice[] = raw.devices.map((d, i) => {
    if (!isObj(d) || typeof d.id !== 'string' || typeof d.type !== 'string') {
      throw new DiagramParseError(`devices[${i}] に id と type が必要です`);
    }
    return {
      id: d.id,
      type: d.type,
      x: typeof d.x === 'number' ? d.x : i * 200,
      y: typeof d.y === 'number' ? d.y : 0,
      ...(isObj(d.params) ? { params: d.params as ParamValues } : {}),
      ...(parseMount(d.mount) ?? {}),
      ...(typeof d.sheet === 'string' && d.sheet ? { sheet: d.sheet } : {}),
      ...(typeof d.note === 'string' && d.note.trim() ? { note: d.note } : {}),
      ...(isObj(d.comments) ? { comments: Object.fromEntries(Object.entries(d.comments).filter(([, v]) => typeof v === 'string')) as Record<string, string> } : {}),
    };
  });
  const ids = new Set<string>();
  for (const d of devices) {
    if (ids.has(d.id)) throw new DiagramParseError(`機器名 "${d.id}" が重複しています`);
    ids.add(d.id);
  }

  const usedWireIds = new Set<string>();
  const wires: DiagramWire[] = wiresRaw.map((w, i) => {
    if (!isObj(w)) throw new DiagramParseError(`wires[${i}] がオブジェクトではありません`);
    let id = typeof w.id === 'string' && w.id ? w.id : '';
    if (!id || usedWireIds.has(id)) id = nextWireId(usedWireIds);
    usedWireIds.add(id);
    return {
      id,
      from: parseRef(w.from, `wires[${i}].from`),
      to: parseRef(w.to, `wires[${i}].to`),
      ...(typeof w.wireNo === 'string' && w.wireNo ? { wireNo: w.wireNo } : {}),
      color: typeof w.color === 'string' ? w.color : DEFAULT_WIRE.color,
      sizeSq: typeof w.sizeSq === 'number' ? w.sizeSq : DEFAULT_WIRE.sizeSq,
      // 外径だけ書いたチューブは、ポリウレタンチューブとする
      wireType: typeof w.wireType === 'string' ? w.wireType : typeof w.tubeOD === 'number' ? DEFAULT_TUBE.wireType : DEFAULT_WIRE.wireType,
      ...(typeof w.tubeOD === 'number' && w.tubeOD > 0 ? { tubeOD: w.tubeOD } : {}),
      ...(typeof w.cable === 'string' && w.cable ? { cable: w.cable } : {}),
      ...(isTermination(w.fromTermination) ? { fromTermination: w.fromTermination } : {}),
      ...(isTermination(w.toTermination) ? { toTermination: w.toTermination } : {}),
      ...(typeof w.bend === 'number' ? { bend: w.bend } : {}),
      ...(isSide(w.fromSide) ? { fromSide: w.fromSide } : {}),
      ...(isSide(w.toSide) ? { toSide: w.toSide } : {}),
      ...(Array.isArray(w.route)
        ? { route: w.route.filter((p): p is { x: number; y: number } => isObj(p) && typeof p.x === 'number' && typeof p.y === 'number').map((p) => ({ x: p.x, y: p.y })) }
        : {}),
    };
  });
  const settings: DiagramSettings = {};
  if (isObj(raw.settings) && typeof raw.settings.requiredPL === 'string' && /^[a-e]$/.test(raw.settings.requiredPL)) {
    settings.requiredPL = raw.settings.requiredPL as DiagramSettings['requiredPL'];
  }
  if (isObj(raw.settings)) {
    for (const k of ['title', 'author', 'revision'] as const) {
      const v = raw.settings[k];
      if (typeof v === 'string' && v.trim()) settings[k] = v;
    }
    if (raw.settings.tubeRoll === 20 || raw.settings.tubeRoll === 100) settings.tubeRoll = raw.settings.tubeRoll;
    const operation = parseOperation(raw.settings.operation);
    if (operation.length) settings.operation = operation;
    const expect = parseExpect(raw.settings.expect);
    if (expect.length) settings.expect = expect;
  }
  // シートは { "id", "name" } の配列。name だけ・文字列だけでも受け付ける
  const sheets: Sheet[] = [];
  if (Array.isArray(raw.sheets)) {
    raw.sheets.forEach((v, i) => {
      const id = isObj(v) && typeof v.id === 'string' && v.id ? v.id : typeof v === 'string' ? v : `S${i + 1}`;
      const name = isObj(v) && typeof v.name === 'string' && v.name ? v.name : typeof v === 'string' ? v : `シート${i + 1}`;
      if (!sheets.some((s) => s.id === id)) sheets.push({ id, name });
    });
  }
  const schematic = parseSchematic(raw.schematic);
  return {
    devices,
    wires,
    ...(Object.keys(settings).length ? { settings } : {}),
    ...(sheets.length ? { sheets } : {}),
    ...(schematic ? { schematic } : {}),
  };
}

/** 工程は { "name", "seconds", "off": [機器 ID] } の配列。秒は 0 より大きい数（ないときは 10） */
function parseOperation(v: unknown): OperationStep[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x, i) => {
    if (!isObj(x)) return [];
    const off = Array.isArray(x.off) ? [...new Set(x.off.filter((d): d is string => typeof d === 'string' && !!d))] : [];
    return [
      {
        name: typeof x.name === 'string' && x.name.trim() ? x.name : `工程${i + 1}`,
        seconds: typeof x.seconds === 'number' && x.seconds > 0 ? x.seconds : 10,
        ...(off.length ? { off } : {}),
      },
    ];
  });
}

/** 機器名を変えたときに、工程の止まっている機器の ID を付け替える */
export function renameOperationDevice(settings: DiagramSettings, from: string, to: string): DiagramSettings {
  if (!settings.operation?.some((s) => s.off?.includes(from))) return settings;
  return { ...settings, operation: settings.operation.map((s) => (s.off?.includes(from) ? { ...s, off: s.off.map((d) => (d === from ? to : d)) } : s)) };
}

/** 状態の値（"on"・"off"・"star"・"delta"・"forward"・"reverse"。true / false は on / off として読む）。読めなければ undefined */
export function expectStateOf(v: unknown): ExpectState | undefined {
  if (v === true) return 'on';
  if (v === false) return 'off';
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return (EXPECT_STATES as readonly string[]).includes(s) ? (s as ExpectState) : undefined;
}

/**
 * 動きの期待は { "name", "steps": [{ "do": ["PB2"], "see": { "MC1": "on" } }] } の配列。
 * do は、空白で区切った 1 つの文字列でも受け付ける。読めない状態の値は読み飛ばす（読み込みの検査が、場所つきで知らせる）
 */
function parseExpect(v: unknown): ExpectCase[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x, i) => {
    if (!isObj(x) || !Array.isArray(x.steps)) return [];
    const steps = x.steps.flatMap((s): ExpectStep[] => {
      if (!isObj(s)) return [];
      const ops = typeof s.do === 'string' ? s.do.split(/\s+/) : Array.isArray(s.do) ? s.do : [];
      const see: Record<string, ExpectState> = {};
      if (isObj(s.see)) {
        for (const [name, value] of Object.entries(s.see)) {
          const state = expectStateOf(value);
          if (name && state) see[name] = state;
        }
      }
      return [{ do: ops.filter((o): o is string => typeof o === 'string' && !!o), see }];
    });
    return steps.length ? [{ name: typeof x.name === 'string' && x.name.trim() ? x.name : `期待${i + 1}`, steps }] : [];
  });
}

/** 機器名を変えたときに、動きの期待に書いた名前（操作と、状態を見るもの）を付け替える */
export function renameExpectDevice(settings: DiagramSettings, from: string, to: string): DiagramSettings {
  if (!settings.expect?.length) return settings;
  // 機器名そのもの、機器名.端子（PLC の入出力）、機器名（部分）、機器名[部分]
  const renamed = (name: string) => (name === from ? to : ['.', '（', '['].some((c) => name.startsWith(from + c)) ? to + name.slice(from.length) : name);
  const op = (o: string) => {
    const m = /^([+-]?)([^=]+)(=.+)?$/.exec(o);
    return m ? `${m[1]}${renamed(m[2])}${m[3] ?? ''}` : o;
  };
  let changed = false;
  const expect = settings.expect.map((c) => ({
    ...c,
    steps: c.steps.map((s) => {
      const ops = s.do.map(op);
      const see = Object.fromEntries(Object.entries(s.see).map(([k, v]) => [renamed(k), v]));
      if (ops.some((o, i) => o !== s.do[i]) || Object.keys(see).some((k) => !(k in s.see))) changed = true;
      return { do: ops, see };
    }),
  }));
  return changed ? { ...settings, expect } : settings;
}

/** mount は { "device": "PLC1", "slot": 1 } のほか "PLC1" や "PLC1#2" の文字列も受け付ける */
function parseMount(v: unknown): { mount: Mount } | undefined {
  if (isObj(v) && typeof v.device === 'string' && v.device) {
    const slot = Number(v.slot);
    return { mount: { device: v.device, slot: Number.isFinite(slot) && slot > 0 ? Math.round(slot) : 1 } };
  }
  if (typeof v === 'string' && v) {
    const [device, slot] = v.split('#');
    return { mount: { device, slot: Number(slot) > 0 ? Math.round(Number(slot)) : 1 } };
  }
  return undefined;
}

/** 未使用の電線ID（W1, W2, …）を返す */
export function nextWireId(used: Iterable<string>): string {
  const set = new Set(used);
  let n = 1;
  while (set.has(`W${n}`)) n++;
  return `W${n}`;
}

/** 接頭辞から未使用の機器名（ELB1, ELB2, …）を返す */
export function nextDeviceId(prefix: string, used: Iterable<string>): string {
  const set = new Set(used);
  let n = 1;
  while (set.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}
