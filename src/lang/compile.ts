/**
 * 配線言語（.cnk）のコンパイル: ソース → 図面データ（Diagram）。
 *
 * 段階:
 * 1. 構文解析（parser.ts）
 * 2. 名前の解決: 機器種別・パラメータ・端子 ID・電線の属性を機器カタログと照らし、誤りをソースの位置つきで出す
 * 3. 図面データの組み立て: 置いていない機器を並べ、リンク（<名前>）を機器にし、シートをまたぐ電線をリンクに置き換える
 *
 * 電気的なチェック（短絡・電圧の不一致・電線の太さなど）は check.ts で、できた図面データに既存の配線チェックをかけて行う。
 * 機器カタログは引数（lookup / defs）で受け取る（アプリの外の CLI からも使えるようにするため）。
 */
import { computeBus, effectiveParams, mountedPositions } from '../model/bus';
import { CABLE_WIRE_TYPE, nextDeviceId, type Diagram, type DiagramDevice, type DiagramSettings, expectStateOf, type DiagramWire, type ExpectCase, type ExpectState, type OperationStep, type Sheet, type TerminalRef } from '../model/diagram';
import { normalizeDiagram } from '../model/normalize';
import { AIR_LINK_TYPE, LINK_TYPE, NET_LINK_TYPE } from '../model/ops';
import { isLanPort, resolveDevice, type ResolvedDevice } from '../devices/resolve';
import { deviceSize, type DeviceDefinition, type ParamValues, type Termination, type TerminalSide } from '../devices/types';
import { DEFAULT_TUBE, TUBE_COLORS, isTubeType } from '../data/tubes';
import { DEFAULT_WIRE, WIRE_COLORS } from '../data/wires';
import type { Attr, ChainStmt, DeviceStmt, Endpoint, ExpectStmt, OperationStmt, Stmt, Text } from './ast';
import type { Span } from './lexer';
import { inheritFromBase } from './merge';
import {
  COLOR_IDS,
  colorMessage,
  duplicateDeviceMessage,
  duplicateWireMessage,
  expectDuplicateMessage,
  expectEmptyMessage,
  expectNameMessage,
  expectStateMessage,
  invalidNameMessage,
  isBadTubeSize,
  isBadWireSize,
  isUnknownCable,
  isValidDeviceName,
  mountHostMessage,
  operationDeviceMessage,
  operationNameMessage,
  operationSecondsMessage,
  portOf,
  requiredPLMessage,
  resolveParam,
  resolveTerminal,
  selfWireMessage,
  suggestOr,
  TERMINATION_IDS,
  terminationMessage,
  tubeRollMessage,
  tubeSizeMessage,
  TYPE_IDS,
  unknownCableMessage,
  unknownTypeMessage,
  wireSizeMessage,
  wireTypeMessage,
  type DefLookup,
  type NameScope,
  type Port,
} from './names';
import { parse } from './parser';
import { suggest } from './suggest';

export type { DefLookup } from './names';

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  /** 誤りの種類（'syntax'、'unknown-terminal'、配線チェックのルール名など） */
  code: string;
  message: string;
  /** ソース上の位置（配線チェックの指摘で、ソースに対応する文がないものは省略） */
  span?: Span;
  /** 'compile': 構文・名前の解決、'check': 電気的なチェック */
  phase: 'compile' | 'check';
  /** 関係するほかの位置（指摘に出てくるほかの電線・機器） */
  related?: { label: string; span: Span }[];
  /** 図面 JSON の中の場所（`wires[3].to` など。JSON を読んだときだけ） */
  path?: string;
  /** 推定の値を含む機器定義が関わる指摘 */
  estimated?: boolean;
}

export interface CompileOptions {
  lookup: DefLookup;
  /** 機器カタログ（候補の提示に使う） */
  defs: DeviceDefinition[];
  /** 配置（機器の位置・電線の曲がり・展開図など、言語に書かない情報）を引き継ぐ元の図面 */
  base?: Diagram;
}

export interface SourceMap {
  /** 機器名 → 宣言の位置（リンクは <名前> を書いた位置） */
  devices: Map<string, Span>;
  /** 電線 ID → 電線を書いた文の位置 */
  wires: Map<string, Span>;
  /** 動きの期待の行（「期待の番号:行の番号」。0 から）→ その行の位置 */
  expects: Map<string, Span>;
}

export interface CompileResult {
  /** できた図面データ（誤りがあっても、解決できた範囲で作る） */
  diagram: Diagram;
  diagnostics: Diagnostic[];
  /** 構文・名前の解決に誤り（error）がない */
  ok: boolean;
  map: SourceMap;
}

/** 電線の属性（解決済み） */
interface WireProps {
  no?: string;
  color?: string;
  size?: number;
  type?: string;
  od?: number;
  cable?: string;
  from?: Termination;
  to?: Termination;
}

const ATTR_KEYS = ['no', 'color', 'size', 'type', 'od', 'cable', 'from', 'to', 'end'];
const NUMBER = /^-?\d+(\.\d+)?$/;

/** 自動で並べるときの間隔[px]（電線とリンクを引く余白を見込む） */
const GAP_X = 170;
const GAP_Y = 220;
const ROW_WIDTH = 1900;

const refKey = (r: TerminalRef) => `${r.device}\u0000${r.terminal}`;

export function compile(source: string, options: CompileOptions): CompileResult {
  const { lookup, defs, base } = options;
  const diagnostics: Diagnostic[] = [];
  const map: SourceMap = { devices: new Map(), wires: new Map(), expects: new Map() };
  const report = (severity: Diagnostic['severity'], code: string, message: string, span: Span) => diagnostics.push({ severity, code, message, span, phase: 'compile' });
  const error = (code: string, message: string, span: Span) => report('error', code, message, span);

  const { program, errors } = parse(source);
  for (const e of errors) error('syntax', e.message, e.span);

  // ---- シートと機器の宣言を集める ----
  const sheets: Sheet[] = [];
  const settings: DiagramSettings = {};
  const devices: DiagramDevice[] = [];
  const byId = new Map<string, DiagramDevice>();
  /** `at` で位置を書いた機器 */
  const placed = new Set<string>();
  /** 配線の文と、その文を囲む電線の既定・シート */
  const chains: { stmt: ChainStmt; props: WireProps; sheet?: string }[] = [];
  const comments: { target: Endpoint; text: Text }[] = [];
  const operations: OperationStmt[] = [];
  const expects: ExpectStmt[] = [];

  const sheetFor = (id: Text | undefined, name: Text | undefined): string => {
    const found = id ? sheets.find((s) => s.id === id.value) : sheets.find((s) => s.name === name!.value);
    if (found) {
      if (id && name && found.name !== name.value) report('warning', 'sheet-renamed', `シート ${found.id} の名前は先に「${found.name}」と書かれています`, name.span);
      return found.id;
    }
    let sid = id?.value;
    if (!sid) {
      let n = sheets.length + 1;
      while (sheets.some((s) => s.id === `S${n}`)) n++;
      sid = `S${n}`;
    }
    sheets.push({ id: sid, name: name?.value ?? sid });
    return sid;
  };

  const declare = (stmt: DeviceStmt, sheet: string | undefined) => {
    const id = stmt.id.value;
    if (!isValidDeviceName(id)) {
      error('invalid-name', invalidNameMessage(id), stmt.id.span);
      return;
    }
    const first = map.devices.get(id);
    if (first) {
      error('duplicate-device', duplicateDeviceMessage(id, `${first.start.line} 行目`), stmt.id.span);
      return;
    }
    const def = lookup(stmt.deviceType.value);
    if (!def) error('unknown-device', unknownTypeMessage(stmt.deviceType.value, defs), stmt.deviceType.span);
    const params: ParamValues = {};
    for (const p of stmt.params) {
      const r = resolveParam(id, def, p.key.value, p.value.value, p.quoted);
      if (r.value !== undefined) params[p.key.value] = r.value;
      if (r.issue) report(r.issue.severity, r.issue.code, r.issue.message, r.issue.at === 'key' ? p.key.span : p.value.span);
    }
    const device: DiagramDevice = {
      id,
      type: stmt.deviceType.value,
      x: stmt.at?.x ?? 0,
      y: stmt.at?.y ?? 0,
      ...(Object.keys(params).length ? { params } : {}),
      ...(stmt.on ? { mount: { device: stmt.on.value, slot: stmt.slot ?? 0 } } : {}),
      ...(sheet ? { sheet } : {}),
      ...(stmt.note?.value.trim() ? { note: stmt.note.value } : {}),
    };
    if (stmt.at) placed.add(id);
    devices.push(device);
    byId.set(id, device);
    map.devices.set(id, stmt.id.span);
    if (stmt.slot !== undefined && !stmt.on) report('warning', 'slot-without-host', `${id}: slot は装着するユニット（on 機器名、または機器のブロックの中）に書きます`, stmt.id.span);
    for (const child of stmt.children) declare(child, sheet);
  };

  const walk = (body: Stmt[], props: WireProps, sheet: string | undefined) => {
    for (const s of body) {
      if (s.type === 'device') {
        declare(s, sheet);
      } else if (s.type === 'chain') {
        chains.push({ stmt: s, props, sheet });
      } else if (s.type === 'wire') {
        walk(s.body, applyAttrs(props, s.attrs), sheet);
      } else if (s.type === 'sheet') {
        if (sheet) error('nested-sheet', 'sheet の中に sheet は書けません', s.span);
        walk(s.body, props, sheetFor(s.id, s.name));
      } else if (s.type === 'comment') {
        comments.push({ target: s.target, text: s.text });
      } else if (s.type === 'operation') {
        operations.push(s);
      } else if (s.type === 'expect') {
        expects.push(s);
      } else if (s.key.value === 'requiredPL') {
        if (/^[a-e]$/.test(s.value.value)) settings.requiredPL = s.value.value as DiagramSettings['requiredPL'];
        else error('invalid-setting', requiredPLMessage, s.value.span);
      } else if (s.key.value === 'tubeRoll') {
        const v = s.value.value.replace(/m$/i, '');
        if (v === '20' || v === '100') settings.tubeRoll = Number(v) as 20 | 100;
        else error('invalid-setting', tubeRollMessage(s.value.value), s.value.span);
      } else {
        settings[s.key.value as 'title' | 'author' | 'revision'] = s.value.value;
      }
    }
  };

  /** 電線の属性を、囲んでいる既定（props）に重ねる */
  function applyAttrs(props: WireProps, attrs: Attr[]): WireProps {
    const out = { ...props };
    const termination = (a: Attr): Termination | undefined => {
      if (TERMINATION_IDS.includes(a.value.value)) return a.value.value as Termination;
      error('invalid-attr', terminationMessage(a.value.value), a.value.span);
      return undefined;
    };
    const size = (a: Attr, text: string): number | undefined => {
      const n = Number(text);
      if (NUMBER.test(text) && n > 0) return n;
      error('invalid-attr', `太さ ${a.value.value} を読めません（3.5sq のように書きます）`, a.value.span);
      return undefined;
    };
    for (const a of attrs) {
      const v = a.value.value;
      if (a.key) {
        switch (a.key.value) {
          case 'no':
            out.no = v;
            break;
          case 'color': {
            const c = COLOR_IDS.get(v);
            if (c) out.color = c;
            else error('invalid-attr', colorMessage(v), a.value.span);
            break;
          }
          case 'size':
            out.size = size(a, v.replace(/sq$/i, '')) ?? out.size;
            break;
          case 'type':
            if (TYPE_IDS.includes(v)) out.type = v;
            else error('invalid-attr', wireTypeMessage(v), a.value.span);
            break;
          case 'od':
            out.od = size(a, v.replace(/mm$/i, '')) ?? out.od;
            break;
          case 'cable':
            out.cable = v;
            if (isUnknownCable(v)) report('warning', 'unknown-cable', unknownCableMessage(v), a.value.span);
            break;
          case 'from':
            out.from = termination(a) ?? out.from;
            break;
          case 'to':
            out.to = termination(a) ?? out.to;
            break;
          case 'end':
            out.from = out.to = termination(a) ?? out.from;
            break;
          default:
            error('invalid-attr', `電線の属性 ${a.key.value}= はありません（${suggestOr(a.key.value, ATTR_KEYS)}）`, a.key.span);
        }
        continue;
      }
      const sq = /^(\d+(?:\.\d+)?)sq$/i.exec(v);
      const mm = /^[φΦ]?(\d+(?:\.\d+)?)mm$/i.exec(v);
      if (sq) out.size = Number(sq[1]);
      else if (mm) out.od = Number(mm[1]);
      else if (COLOR_IDS.has(v)) out.color = COLOR_IDS.get(v);
      else if (TYPE_IDS.includes(v)) out.type = v;
      else if (TERMINATION_IDS.includes(v)) out.from = out.to = v as Termination;
      else {
        const near = suggest(v, [...COLOR_IDS.keys(), ...TYPE_IDS, ...TERMINATION_IDS]);
        error(
          'invalid-attr',
          `電線の属性「${v}」を読めません${near.length ? `（もしかして: ${near.join('、')}）` : ''}。色（black・赤 など）、太さ（3.5sq）、種類（KIV など）、チューブ外径（6mm）、端末処理（ferrule など）、または no=線番 を書けます`,
          a.value.span,
        );
      }
    }
    return out;
  }

  walk(program.body, {}, undefined);
  /** 配線の文ごとの、囲んでいる既定と文の属性を重ねた属性（誤りは 1 回だけ出す） */
  const chainProps = new Map(chains.map((c) => [c.stmt, applyAttrs(c.props, c.stmt.attrs)]));

  // ---- 装着（mount）の解決 ----
  for (const d of devices) {
    if (!d.mount) continue;
    const span = map.devices.get(d.id)!;
    if (!byId.has(d.mount.device)) {
      error('unknown-device', mountHostMessage(d.id, d.mount.device), span);
      delete d.mount;
    } else if (!d.mount.slot) {
      // on だけを書いたユニットは、装着先の空いている最初の位置
      const used = new Set(devices.filter((x) => x !== d && x.mount?.device === d.mount!.device).map((x) => x.mount!.slot));
      let n = 1;
      while (used.has(n)) n++;
      d.mount.slot = n;
    }
  }

  /** ソースに宣言した機器（この後に作るリンクと区別する） */
  const declaredIds = new Set(byId.keys());

  // ---- 位置: at で書いた位置 > 元の図面の位置 > 自動 ----
  const baseDevices = new Map((base?.devices ?? []).map((d) => [d.id, d]));
  const sheetIdOf = (d: DiagramDevice) => (d.sheet && sheets.some((s) => s.id === d.sheet) ? d.sheet : (sheets[0]?.id ?? ''));
  const sizeOf = (d: DiagramDevice) => {
    const def = lookup(d.type);
    return def ? deviceSize(def, d.params) : { width: 120, height: 80 };
  };
  const cursor = new Map<string, { x: number; y: number; rowH: number }>();
  for (const d of devices) {
    const b = baseDevices.get(d.id);
    if (!placed.has(d.id) && b && !d.mount) {
      d.x = b.x;
      d.y = b.y;
      placed.add(d.id);
    }
  }
  for (const d of devices) {
    if (placed.has(d.id) || d.mount) continue;
    const sid = sheetIdOf(d);
    let c = cursor.get(sid);
    if (!c) {
      // 位置の決まっている機器の下から並べ始める
      const fixed = devices.filter((x) => placed.has(x.id) && sheetIdOf(x) === sid);
      const bottom = fixed.length ? Math.max(...fixed.map((x) => x.y + sizeOf(x).height)) + GAP_Y : 0;
      cursor.set(sid, (c = { x: 0, y: bottom, rowH: 0 }));
    }
    // 装着したユニットは親の横に並ぶので、その幅も見込む
    const family = devices.filter((x) => x.mount?.device === d.id);
    const width = sizeOf(d).width + family.reduce((sum, x) => sum + sizeOf(x).width, 0);
    const height = Math.max(sizeOf(d).height, ...family.map((x) => sizeOf(x).height));
    if (c.x > 0 && c.x + width > ROW_WIDTH) {
      c.x = 0;
      c.y += c.rowH + GAP_Y;
      c.rowH = 0;
    }
    d.x = c.x;
    d.y = c.y;
    c.x += width + GAP_X;
    c.rowH = Math.max(c.rowH, height);
  }
  for (const [id, pos] of mountedPositions(devices, lookup)) Object.assign(byId.get(id)!, pos);

  // ---- 端子の解決 ----
  const bus = computeBus(devices, lookup);
  const resolved = new Map<string, ResolvedDevice>();
  for (const d of devices) {
    const def = lookup(d.type);
    if (def) resolved.set(d.id, resolveDevice(def, effectiveParams(d, bus)));
  }
  // 端子を書く所に機器名だけを書いた誤りには、その機器の端子を添える（terminals を開かずに直せるように）
  for (const d of diagnostics) {
    if (d.code !== 'syntax') continue;
    const name = /^端子は「機器名\.端子ID」と書きます（「(.+)」）$/.exec(d.message)?.[1];
    if (!name) continue;
    const ids = resolved.get(name)?.terminals.map((t) => t.id);
    if (ids?.length) d.message += `。${name} の端子: ${ids.slice(0, 8).join('、')}${ids.length > 8 ? ' など' : ''}（例: ${name}.${ids[0]}）`;
    // 機器でない名前（電源の線の名前など）を書いたときは、リンクの書き方を添える
    else if (!resolved.has(name) && /^[^\s<>.]+$/.test(name)) d.message += `。${name} が機器の名前でなく、電源や信号の線の名前なら、リンク <${name}> と書きます（同じ名前のリンクどうしがつながります）`;
  }
  /**
   * 名前を解決する範囲。cables は、端子 ID のとおりに書いたコネクタどうしの接続を先に集めたもの
   * （入出力番号で書いた端子を変換端子台の端子に置き換えるのに使う。ケーブルの文が後ろに書かれていてもよいように、配線の前に集める）
   */
  const scope: NameScope = { byId, resolved, cables: [] };
  for (const { stmt } of chains) {
    const direct = (e: Endpoint): TerminalRef | undefined =>
      e.kind === 'terminal' && resolved.get(e.device.value)?.terminal(e.terminal.value)?.role === 'connector' ? { device: e.device.value, terminal: e.terminal.value } : undefined;
    for (let g = 0; g + 1 < stmt.groups.length; g++) {
      const a = stmt.groups[g].endpoints;
      const b = stmt.groups[g + 1].endpoints;
      if (a.length !== b.length && a.length !== 1 && b.length !== 1) continue;
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const from = direct(a[a.length === 1 ? 0 : i]);
        const to = direct(b[b.length === 1 ? 0 : i]);
        if (from && to) scope.cables.push({ from, to, ...(chainCable(stmt) ? { cable: chainCable(stmt) } : {}) });
      }
    }
  }
  /** 文に書いた変換ケーブルの種類（cable=…） */
  function chainCable(stmt: ChainStmt): string | undefined {
    return chainProps.get(stmt)?.cable;
  }

  /**
   * 端子を探す（別名で書いた端子は正式な端子に置き換える）。機器種別が不明な機器の端子は 'unknown'（重ねて誤りを出さない）。
   * コネクタのピン（`CN1#1`。画面に端子として出ない）は、コメントを付けるとき（forComment）だけ認める。
   * ピンに電線をつなぐと、画面に描けず、選ぶことも消すこともできない電線になる
   */
  const findPort = (e: Extract<Endpoint, { kind: 'terminal' }>, forComment = false): { ref: TerminalRef; port?: Port } | undefined => {
    const r = resolveTerminal(scope, e.device.value, e.terminal.value, { forComment });
    if (r.kind === 'ok') return { ref: r.ref, port: r.port };
    if (r.kind === 'unknown') return { ref: { device: e.device.value, terminal: e.terminal.value } };
    error(r.code, r.message, r.at === 'device' ? e.device.span : e.terminal.span);
    return undefined;
  };

  for (const c of comments) {
    if (c.target.kind !== 'terminal') {
      error('invalid-comment', 'comment はリンクには書けません（機器名.端子ID に書きます）', c.target.span);
      continue;
    }
    const found = findPort(c.target, true);
    if (!found) continue;
    const d = byId.get(found.ref.device)!;
    d.comments = { ...d.comments, [found.ref.terminal]: c.text.value };
  }

  // ---- 運転の工程 ----
  const steps: OperationStep[] = [];
  for (const op of operations) {
    const name = op.name.value.trim();
    if (!name) error('invalid-setting', operationNameMessage, op.name.span);
    let seconds = 10;
    if (op.seconds) {
      const m = /^(\d+(?:\.\d+)?)s?$/i.exec(op.seconds.value);
      if (m && Number(m[1]) > 0) seconds = Number(m[1]);
      else error('invalid-setting', operationSecondsMessage(op.seconds.value), op.seconds.span);
    }
    const off: string[] = [];
    for (const x of op.off) {
      if (!byId.has(x.value)) report('warning', 'unknown-device', operationDeviceMessage(name, x.value, declaredIds), x.span);
      if (!off.includes(x.value)) off.push(x.value);
    }
    steps.push({ name: name || `工程${steps.length + 1}`, seconds, ...(off.length ? { off } : {}) });
  }
  if (steps.length) settings.operation = steps;

  // ---- 動きの期待（名前が図面にあるか・そのとおりに動くかは、配線チェックが確かめる）----
  const cases: ExpectCase[] = [];
  for (const e of expects) {
    const name = e.name.value.trim();
    if (!name) error('invalid-setting', expectNameMessage, e.name.span);
    if (!e.lines.length) error('invalid-setting', expectEmptyMessage(name), e.span);
    const lines = e.lines.map((line, j) => {
      const see: Record<string, ExpectState> = {};
      for (const s of line.sees) {
        const state = expectStateOf(s.state.value);
        if (!state) error('invalid-setting', expectStateMessage(s.target.value, s.state.value), s.state.span);
        else {
          if (s.target.value in see) report('warning', 'invalid-setting', expectDuplicateMessage(s.target.value), s.target.span);
          see[s.target.value] = state;
        }
      }
      map.expects.set(`${cases.length}:${j}`, line.span);
      return { do: line.ops.map((o) => o.value), see };
    });
    if (lines.length) cases.push({ name: name || `期待${cases.length + 1}`, steps: lines });
  }
  if (cases.length) settings.expect = cases;

  // ---- 配線 ----
  const wires: DiagramWire[] = [];
  const pairSeen = new Map<string, Span>();
  let wireCount = 0;
  const linkIds = () => devices.map((d) => d.id);

  /** リンクの機器を、相手の端子の近く（電線が出る向きの先）に置く */
  const placeLink = (type: string, name: string, peer: TerminalRef | undefined, sheet: string | undefined, span: Span): string => {
    const def = lookup(type)!;
    const id = nextDeviceId(def.labelPrefix, linkIds());
    const host = peer && byId.get(peer.device);
    const term = host && resolved.get(host.id)?.terminal(peer!.terminal);
    const side: TerminalSide = term?.side ?? 'right';
    const p = host && term ? { x: host.x + term.x, y: host.y + term.y } : { x: 0, y: 0 };
    const W = def.width;
    const H = def.height;
    let x = side === 'left' ? p.x - 50 - W : side === 'right' ? p.x + 50 : p.x + 26;
    let y = side === 'top' ? p.y - 50 - H : side === 'bottom' ? p.y + 50 : p.y - H / 2;
    const sid = host ? sheetIdOf(host) : (sheet ?? sheets[0]?.id ?? '');
    const rects = devices.filter((o) => sheetIdOf(o) === sid).map((o) => ({ x: o.x, y: o.y, ...sizeOf(o) }));
    const hits = (yy: number) => rects.some((r) => x < r.x + r.width + 8 && x + W + 8 > r.x && yy < r.y + r.height + 6 && yy + H + 6 > r.y);
    const step = (side === 'top' ? -1 : 1) * (H + 18);
    for (let i = 0; i < 60 && hits(y); i++) y += step;
    x = Math.round(x);
    y = Math.round(y);
    const device: DiagramDevice = { id, type, x, y, params: { name, side: 'auto' }, ...(host?.sheet ? { sheet: host.sheet } : !host && sheet ? { sheet } : {}) };
    devices.push(device);
    byId.set(id, device);
    resolved.set(id, resolveDevice(def, device.params));
    map.devices.set(id, span);
    return id;
  };

  for (const { stmt, sheet } of chains) {
    const props = chainProps.get(stmt)!;
    // 端子を解決する（リンクは相手が決まってから機器にする）
    type Node = { e: Endpoint; ref?: TerminalRef; port?: Port; ok: boolean };
    const groups: Node[][] = stmt.groups.map((g) =>
      g.endpoints.map((e): Node => {
        if (e.kind === 'link') return { e, ok: true };
        const found = findPort(e);
        return { e, ok: !!found, ref: found?.ref ?? { device: e.device.value, terminal: e.terminal.value }, ...(found?.port ? { port: found.port } : {}) };
      }),
    );
    const linkDevice = new Map<Endpoint, string>();
    /** リンクの種類は、つなぐ相手で決まる（エアのポート → エアのリンク、LAN の通信ポート → ネットワークリンク） */
    const linkTypeFor = (peer: Node): string => (peer.port?.role === 'air' ? AIR_LINK_TYPE : peer.port && isLanPort(peer.port.connector) ? NET_LINK_TYPE : LINK_TYPE);
    const refOfLink = (n: Node, peer: Node): TerminalRef | undefined => {
      if (n.e.kind !== 'link') return n.ref;
      let id = linkDevice.get(n.e);
      const type = peer.e.kind === 'link' ? LINK_TYPE : linkTypeFor(peer);
      if (!id) {
        if (!lookup(type)) {
          error('unknown-device', `リンクの機器定義（${type}）が機器カタログにありません`, n.e.span);
          return undefined;
        }
        id = placeLink(type, n.e.name.value, peer.e.kind === 'link' ? undefined : peer.ref, sheet, n.e.span);
        linkDevice.set(n.e, id);
      } else if (byId.get(id)!.type !== type && peer.e.kind !== 'link') {
        error('link-kind', `リンク <${n.e.name.value}> に、電線・LAN ケーブル・チューブを混ぜてつないでいます`, n.e.span);
        return undefined;
      }
      const def = lookup(byId.get(id)!.type)!;
      return { device: id, terminal: def.netLabel?.terminal ?? 'T' };
    };

    for (let g = 0; g + 1 < groups.length; g++) {
      const a = groups[g];
      const b = groups[g + 1];
      if (a.length !== b.length && a.length !== 1 && b.length !== 1) {
        error('width-mismatch', `-- の左は ${a.length} 本、右は ${b.length} 本で、本数が合いません（同じ本数どうし、または片方が 1 本のときにつなげます）`, {
          start: stmt.groups[g].span.start,
          end: stmt.groups[g + 1].span.end,
        });
        continue;
      }
      const n = Math.max(a.length, b.length);
      if (stmt.labels.length > 1 && stmt.labels.length !== n) {
        error('width-mismatch', `線番が ${stmt.labels.length} 個、電線が ${n} 本で、数が合いません`, { start: stmt.labels[0].span.start, end: stmt.labels[stmt.labels.length - 1].span.end });
      }
      for (let i = 0; i < n; i++) {
        const na = a[a.length === 1 ? 0 : i];
        const nb = b[b.length === 1 ? 0 : i];
        if (!na.ok || !nb.ok) continue;
        if (na.e.kind === 'link' && nb.e.kind === 'link' && na.e === nb.e) continue;
        const from = refOfLink(na, nb);
        const to = refOfLink(nb, na);
        if (!from || !to) continue;
        const span: Span = { start: na.e.span.start, end: nb.e.span.end };
        if (refKey(from) === refKey(to)) {
          error('self-wire', selfWireMessage(from), span);
          continue;
        }
        const pair = [refKey(from), refKey(to)].sort().join('\u0001');
        const dup = pairSeen.get(pair);
        if (dup && na.e.kind !== 'link' && nb.e.kind !== 'link') {
          report('warning', 'duplicate-wire', duplicateWireMessage(from, to, `${dup.start.line} 行目`), span);
        }
        pairSeen.set(pair, span);

        // 相手の種類: リンクのときは、リンクの機器の端子で見る
        const pa = portOf(scope, from);
        const pb = portOf(scope, to);
        const tube = pa?.role === 'air' && pb?.role === 'air';
        // 線番: 文の線番 > wire ブロックの no= > リンクの名前（リンクにつなぐ電線・ケーブルは、書かなければリンクと同じ線番。チューブには付けない）
        const linkNo = tube ? undefined : na.e.kind === 'link' ? na.e.name.value : nb.e.kind === 'link' ? nb.e.name.value : undefined;
        const no = stmt.labels.length ? stmt.labels[stmt.labels.length === 1 ? 0 : Math.min(i, stmt.labels.length - 1)].value || undefined : (props.no ?? linkNo) || undefined;
        const id = `W${++wireCount}`;
        let wire: DiagramWire;
        if (tube) {
          if (props.od !== undefined && isBadTubeSize(props.od)) report('warning', 'tube-size', tubeSizeMessage(props.od), span);
          wire = {
            id,
            from,
            to,
            ...(no ? { wireNo: no } : {}),
            color: props.color && TUBE_COLORS.some((c) => c.id === props.color) ? props.color : DEFAULT_TUBE.color,
            sizeSq: 0,
            wireType: props.type && isTubeType(props.type) ? props.type : DEFAULT_TUBE.wireType,
            ...(props.od ? { tubeOD: props.od } : {}),
          };
        } else if (pa?.role === 'connector' && pb?.role === 'connector') {
          wire = { id, from, to, ...(no ? { wireNo: no } : {}), color: 'black', sizeSq: 0, wireType: CABLE_WIRE_TYPE, ...(props.cable ? { cable: props.cable } : {}) };
        } else {
          const wireType = props.type && !isTubeType(props.type) && props.type !== CABLE_WIRE_TYPE ? props.type : DEFAULT_WIRE.wireType;
          const sizeSq = props.size ?? DEFAULT_WIRE.sizeSq;
          if (props.size !== undefined && isBadWireSize(wireType, sizeSq)) report('warning', 'wire-size', wireSizeMessage(wireType, sizeSq), span);
          wire = {
            id,
            from,
            to,
            ...(no ? { wireNo: no } : {}),
            color: props.color && WIRE_COLORS.some((c) => c.id === props.color) ? props.color : DEFAULT_WIRE.color,
            sizeSq,
            wireType,
            ...(props.from ? { fromTermination: props.from } : {}),
            ...(props.to ? { toTermination: props.to } : {}),
          };
        }
        wires.push(wire);
        map.wires.set(id, span);
      }
    }
  }

  // ---- 図面データにまとめる ----
  let diagram: Diagram = {
    devices,
    wires,
    ...(Object.keys(settings).length ? { settings } : {}),
    ...(sheets.length ? { sheets } : {}),
  };
  // 共通の正規化（電線の種類を端子の役割にそろえ、シートをまたぐ電線をリンクの組に置き換える。置き換えでできた電線は元の文の位置を引き継ぐ）
  diagram = normalizeDiagram(diagram, lookup, map);
  if (base) diagram = inheritFromBase(diagram, base, map, lookup, declaredIds);

  return { diagram, diagnostics, ok: !diagnostics.some((d) => d.severity === 'error'), map };
}
