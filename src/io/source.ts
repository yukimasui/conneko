/**
 * 図面の 2 つの表記（配線言語 .cnk と、保存用の図面 JSON）を、同じ経路で読んで検査する。
 *
 * - 配線言語: コンパイル（構文・名前の解決）→ 共通の正規化 → 配線チェック（src/lang/check.ts の checkSource）
 * - 図面 JSON: 構造の解析 → 名前の解決（コンパイラと同じ判定・同じ文言。src/lang/names.ts）→ 共通の正規化
 *   （src/model/normalize.ts）→ 配線チェック
 *
 * どちらも、構文・名前の解決にエラーがあれば電気的なチェックは行わない（checked: false）。
 * 指摘は書いた場所（行・桁。JSON は `wires[3].to` のような場所も）つきで返す。
 */
import { checkDiagram, type CheckIssue } from '../check/checkDiagram';
import { wireName } from '../check/wireName';
import { resolveDevice, type ResolvedDevice } from '../devices/resolve';
import { checkSource, issuesToDiagnostics, sortCompileDiagnostics, type PlaceOf } from '../lang/check';
import type { CompileOptions, Diagnostic } from '../lang/compile';
import type { Span } from '../lang/lexer';
import {
  COLOR_IDS,
  colorMessage,
  duplicateDeviceMessage,
  duplicateWireMessage,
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
  TERMINATION_IDS,
  terminationMessage,
  tubeRollMessage,
  tubeSizeMessage,
  TYPE_IDS,
  unknownCableMessage,
  unknownTypeMessage,
  wireSizeMessage,
  wireTypeMessage,
  type NameScope,
} from '../lang/names';
import { suggest } from '../lang/suggest';
import { computeBus, effectiveParams } from '../model/bus';
import { CABLE_WIRE_TYPE, DIAGRAM_FORMAT, emptyDiagram, expectStateOf, parseDiagram, type Diagram, type TerminalRef } from '../model/diagram';
import { normalizeDiagram, wireKindOf, type PlaceMap } from '../model/normalize';
import { DEFAULT_WIRE } from '../data/wires';
import { isTubeType } from '../data/tubes';
import { childPath, locateJson, type JsonPlace } from './jsonSpans';

export type SourceFormat = 'json' | 'cnk';

export interface ReadOptions extends CompileOptions {
  /** 表記（省略時は detectFormat で決める） */
  format?: SourceFormat;
}

export interface SourceResult {
  format: SourceFormat;
  /** 読んだ図面（正規化済み。名前の解決に誤りがあっても、解決できた範囲で作る） */
  diagram: Diagram;
  diagnostics: Diagnostic[];
  /** 構文・名前の解決に誤り（error）がない */
  ok: boolean;
  /** 配線チェックの指摘（checked でなければ空） */
  issues: CheckIssue[];
  /** 電気的なチェックを行ったか */
  checked: boolean;
  /** 指摘の位置の元にしたテキスト（コードブロックの印を空行にしたもの。formatDiagnostic に渡す） */
  source: string;
}

/** 先頭が `{`、または ```json のコードブロックなら JSON、それ以外は配線言語 */
export function detectFormat(text: string): SourceFormat {
  const t = text.replace(/^﻿/, '').trimStart();
  if (t.startsWith('{')) return 'json';
  const fence = /^```[ \t]*([^\s`]*)[^\n]*\n?([\s\S]*)$/.exec(t);
  if (fence) {
    const lang = fence[1].toLowerCase();
    if (lang === 'json') return 'json';
    if (!lang && fence[2].trimStart().startsWith('{')) return 'json';
  }
  return 'cnk';
}

/** コードブロックの印（```cnk など）の行を空行にする（行番号を変えない） */
export function stripFence(text: string): string {
  const lines = text.replace(/^﻿/, '').split('\n');
  const first = lines.findIndex((l) => l.trim() !== '');
  if (first < 0 || !lines[first].trim().startsWith('```')) return lines.join('\n');
  lines[first] = '';
  for (let i = lines.length - 1; i > first; i--) {
    if (lines[i].trim() === '') continue;
    if (lines[i].trim() === '```') lines[i] = '';
    break;
  }
  return lines.join('\n');
}

/** 配線言語か図面 JSON を読み、名前の解決・正規化・配線チェックをして、位置つきの指摘を返す */
export function readSource(text: string, options: ReadOptions): SourceResult {
  const format = options.format ?? detectFormat(text);
  const source = stripFence(text);
  if (format === 'cnk') {
    const r = checkSource(source, options);
    return { format, diagram: r.diagram, diagnostics: r.diagnostics, ok: r.ok, issues: r.issues, checked: r.checked, source };
  }
  return { ...readJson(source, options), format, source };
}

// ---------------------------------------------------------------- JSON

const TOP_KEYS = ['format', 'version', 'title', 'settings', 'sheets', 'devices', 'wires', 'schematic'];
const DEVICE_KEYS = ['id', 'type', 'x', 'y', 'params', 'mount', 'sheet', 'comments', 'note'];
const WIRE_KEYS = ['id', 'from', 'to', 'wireNo', 'color', 'sizeSq', 'wireType', 'tubeOD', 'cable', 'fromTermination', 'toTermination', 'bend', 'route', 'fromSide', 'toSide'];
const REF_KEYS = ['device', 'terminal'];
const MOUNT_KEYS = ['device', 'slot'];
const SETTINGS_KEYS = ['requiredPL', 'title', 'author', 'revision', 'tubeRoll', 'operation', 'expect'];
const EXPECT_KEYS = ['name', 'steps'];
const EXPECT_STEP_KEYS = ['do', 'see'];
const OPERATION_KEYS = ['name', 'seconds', 'off'];
const SHEET_KEYS = ['id', 'name'];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isRef = (v: unknown) => (isObj(v) && typeof v.device === 'string' && typeof v.terminal === 'string') || (typeof v === 'string' && v.indexOf('.') > 0);
const refKey = (r: TerminalRef) => `${r.device}\u0000${r.terminal}`;

type Core = Omit<SourceResult, 'format' | 'source'>;

function readJson(text: string, options: CompileOptions): Core {
  const { lookup, defs } = options;
  const diagnostics: Diagnostic[] = [];
  const located = locateJson(text);
  const place = (path: string, part: 'key' | 'value' = 'value'): { span?: Span; path: string } => {
    const p: JsonPlace | undefined = located.places.get(path);
    const span = p ? (part === 'key' ? (p.key ?? p.value) : p.value) : undefined;
    return { ...(span ? { span } : {}), path };
  };
  const report = (severity: Diagnostic['severity'], code: string, message: string, path: string, part: 'key' | 'value' = 'value') =>
    diagnostics.push({ severity, code, message, phase: 'compile', ...place(path, part) });
  const failed = (): Core => ({ diagram: emptyDiagram(), diagnostics: sortCompileDiagnostics(diagnostics), ok: false, issues: [], checked: false });
  /** 先に書いた場所（「3 行目」、位置が分からなければ場所） */
  const where = (path: string) => {
    const s = place(path).span;
    return s ? `${s.start.line} 行目` : `${path} `;
  };

  if (located.error) {
    diagnostics.push({ severity: 'error', code: 'syntax', message: `JSON の構文の誤り: ${located.error.message}`, span: located.error.span, phase: 'compile' });
    return failed();
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\s*```[^\n]*\n?/, '').replace(/\n?\s*```\s*$/, ''));
  } catch (e) {
    diagnostics.push({ severity: 'error', code: 'syntax', message: `JSON として読めません: ${(e as Error).message}`, phase: 'compile' });
    return failed();
  }

  // ---- 構造 ----
  if (!isObj(raw)) {
    report('error', 'syntax', '図面データはオブジェクト（{ "devices": […], "wires": […] }）で書きます', '');
    return failed();
  }
  if (raw.format !== undefined && raw.format !== DIAGRAM_FORMAT) report('error', 'syntax', `format が "${DIAGRAM_FORMAT}" ではありません`, 'format');
  if (!Array.isArray(raw.devices)) report('error', 'syntax', raw.devices === undefined ? 'devices（機器の配列）がありません' : 'devices は配列（[…]）で書きます', raw.devices === undefined ? '' : 'devices');
  if (raw.wires !== undefined && !Array.isArray(raw.wires)) report('error', 'syntax', 'wires は配列（[…]）で書きます', 'wires');
  const rawDevices: unknown[] = Array.isArray(raw.devices) ? raw.devices : [];
  const rawWires: unknown[] = Array.isArray(raw.wires) ? raw.wires : [];
  rawDevices.forEach((d, i) => {
    if (!isObj(d) || typeof d.id !== 'string' || typeof d.type !== 'string') report('error', 'syntax', `devices[${i}] には id と type（文字列）が必要です`, `devices[${i}]`);
  });
  rawWires.forEach((w, i) => {
    if (!isObj(w)) return report('error', 'syntax', `wires[${i}] はオブジェクト（{ "from": …, "to": … }）で書きます`, `wires[${i}]`);
    for (const end of ['from', 'to'] as const) {
      if (!isRef(w[end])) report('error', 'syntax', `wires[${i}].${end} は { "device": "機器名", "terminal": "端子ID" } か "機器名.端子ID" の形で書きます`, `wires[${i}].${end}`);
    }
  });
  // 型の違う値は読み飛ばされて気づきにくいので、書いた場所を示して知らせる
  const typed = (obj: Record<string, unknown>, path: string, keys: string[], type: 'string' | 'number') => {
    for (const k of keys) {
      const v = obj[k];
      if (v !== undefined && typeof v !== type) report('error', 'syntax', `${path}.${k} は${type === 'string' ? '文字列で書きます（"' + k + '": "…" のように、引用符で囲みます）' : '数値で書きます（"' + k + '": 1.25 のように、引用符なしで書きます）'}`, `${path}.${k}`);
    }
  };
  rawDevices.forEach((d, i) => {
    if (!isObj(d)) return;
    const path = `devices[${i}]`;
    typed(d, path, ['x', 'y'], 'number');
    for (const k of ['params', 'comments'] as const) {
      if (d[k] !== undefined && !isObj(d[k])) report('error', 'syntax', `${path}.${k} は { "名前": 値 } の形で書きます`, `${path}.${k}`);
    }
    if (d.mount !== undefined && !(isObj(d.mount) && typeof d.mount.device === 'string')) {
      report('error', 'syntax', `${path}.mount は { "device": "親の機器名", "slot": 1 } の形で書きます`, `${path}.mount`);
    }
  });
  rawWires.forEach((w, i) => {
    if (!isObj(w)) return;
    const path = `wires[${i}]`;
    typed(w, path, ['wireNo', 'color', 'wireType', 'cable', 'fromTermination', 'toTermination'], 'string');
    typed(w, path, ['sizeSq', 'tubeOD'], 'number');
  });
  if (diagnostics.length) return failed();

  // ---- 知らないキー ----
  const unknownKeys = (obj: unknown, path: string, known: string[]) => {
    if (!isObj(obj)) return;
    for (const k of Object.keys(obj)) {
      if (known.includes(k)) continue;
      const near = suggest(k, known);
      report('warning', 'unknown-key', `知らないキー "${k}" は読み飛ばします（${near.length ? `もしかして: ${near.join('、')}` : `書けるのは ${known.join('、')}`}）`, childPath(path, k), 'key');
    }
  };
  unknownKeys(raw, '', TOP_KEYS);
  rawDevices.forEach((d, i) => {
    unknownKeys(d, `devices[${i}]`, DEVICE_KEYS);
    if (isObj(d)) unknownKeys(d.mount, `devices[${i}].mount`, MOUNT_KEYS);
  });
  rawWires.forEach((w, i) => {
    unknownKeys(w, `wires[${i}]`, WIRE_KEYS);
    if (isObj(w)) for (const end of ['from', 'to']) unknownKeys(w[end], `wires[${i}].${end}`, REF_KEYS);
  });
  unknownKeys(raw.settings, 'settings', SETTINGS_KEYS);
  if (isObj(raw.settings) && Array.isArray(raw.settings.operation)) raw.settings.operation.forEach((s, j) => unknownKeys(s, `settings.operation[${j}]`, OPERATION_KEYS));
  if (isObj(raw.settings) && Array.isArray(raw.settings.expect)) {
    raw.settings.expect.forEach((c, j) => {
      unknownKeys(c, `settings.expect[${j}]`, EXPECT_KEYS);
      if (isObj(c) && Array.isArray(c.steps)) c.steps.forEach((s, k) => unknownKeys(s, `settings.expect[${j}].steps[${k}]`, EXPECT_STEP_KEYS));
    });
  }
  if (Array.isArray(raw.sheets)) raw.sheets.forEach((s, j) => unknownKeys(s, `sheets[${j}]`, SHEET_KEYS));

  // ---- 機器名（重複・使えない文字の機器は読み込まない） ----
  const firstAt = new Map<string, number>();
  const keep: unknown[] = [];
  /** 読み込んだ機器の、元の配列の添字 */
  const devIndex: number[] = [];
  rawDevices.forEach((d, i) => {
    const id = (d as { id: string }).id;
    if (!isValidDeviceName(id)) return report('error', 'invalid-name', invalidNameMessage(id), `devices[${i}].id`);
    const first = firstAt.get(id);
    if (first !== undefined) return report('error', 'duplicate-device', duplicateDeviceMessage(id, where(`devices[${first}].id`)), `devices[${i}].id`);
    firstAt.set(id, i);
    keep.push(d);
    devIndex.push(i);
  });

  let diagram: Diagram;
  try {
    diagram = parseDiagram({ ...raw, devices: keep });
  } catch (e) {
    // メッセージにある場所（devices[2] など）があれば、その行・桁を示す
    const message = (e as Error).message;
    const at = /\b((?:devices|wires)\[\d+\])/.exec(message)?.[1];
    report('error', 'syntax', message, at && located.places.has(at) ? at : '');
    return failed();
  }
  const devices = diagram.devices;
  const byId = new Map(devices.map((d) => [d.id, d]));
  const devPath = new Map(devices.map((d, k) => [d.id, `devices[${devIndex[k]}]`]));

  // ---- 機器種別・パラメータ・装着 ----
  devices.forEach((d, k) => {
    const path = `devices[${devIndex[k]}]`;
    const def = lookup(d.type);
    if (!def) report('error', 'unknown-device', unknownTypeMessage(d.type, defs), `${path}.type`);
    const rawParams = (rawDevices[devIndex[k]] as Record<string, unknown>).params;
    if (isObj(rawParams)) {
      const params: Record<string, number | string> = {};
      for (const [key, v] of Object.entries(rawParams)) {
        if (typeof v !== 'number' && typeof v !== 'string') continue;
        const r = resolveParam(d.id, def, key, v, typeof v === 'string');
        if (r.value !== undefined) params[key] = r.value;
        if (r.issue) report(r.issue.severity, r.issue.code, r.issue.message, childPath(`${path}.params`, key), r.issue.at);
      }
      if (Object.keys(params).length) d.params = params;
      else delete d.params;
    }
  });
  for (const d of devices) {
    if (d.mount && !byId.has(d.mount.device)) {
      report('error', 'unknown-device', mountHostMessage(d.id, d.mount.device), `${devPath.get(d.id)}.mount`);
      delete d.mount;
    }
  }

  // ---- 端子 ----
  const bus = computeBus(devices, lookup);
  const resolved = new Map<string, ResolvedDevice>();
  for (const d of devices) {
    const def = lookup(d.type);
    if (def) resolved.set(d.id, resolveDevice(def, effectiveParams(d, bus)));
  }
  const scope: NameScope = { byId, resolved, cables: [] };
  // 端子 ID のとおりに書いたコネクタどうしの接続（入出力番号で書いた端子を変換端子台の端子に置き換えるのに使う）
  for (const w of diagram.wires) {
    const direct = (r: TerminalRef) => resolved.get(r.device)?.terminal(r.terminal)?.role === 'connector';
    if (direct(w.from) && direct(w.to)) scope.cables.push({ from: w.from, to: w.to, ...(w.cable ? { cable: w.cable } : {}) });
  }

  // 端子のコメント（別名で書いたものは正式なピン ID・端子 ID に置き換える）
  for (const d of [...devices]) {
    if (!d.comments) continue;
    const entries = Object.entries(d.comments);
    delete d.comments;
    for (const [key, text] of entries) {
      const r = resolveTerminal(scope, d.id, key, { forComment: true });
      if (r.kind === 'error') {
        report('error', r.code, r.message, childPath(`${devPath.get(d.id)}.comments`, key), 'key');
        continue;
      }
      const ref = r.kind === 'ok' ? r.ref : { device: d.id, terminal: key };
      const target = byId.get(ref.device)!;
      target.comments = { ...target.comments, [ref.terminal]: text };
    }
  }

  // ---- 電線 ----
  const pairSeen = new Map<string, number>();
  const dropped = new Set<number>();
  diagram.wires.forEach((w, i) => {
    const path = `wires[${i}]`;
    const rw = rawWires[i] as Record<string, unknown>;
    let ok = true;
    for (const end of ['from', 'to'] as const) {
      const r = resolveTerminal(scope, w[end].device, w[end].terminal);
      if (r.kind === 'ok') w[end] = r.ref;
      else if (r.kind === 'error') {
        ok = false;
        const sub = `${path}.${end}.${r.at === 'device' ? 'device' : 'terminal'}`;
        report('error', r.code, r.message, located.places.has(sub) ? sub : `${path}.${end}`);
      }
    }
    if (!ok) return;
    if (refKey(w.from) === refKey(w.to)) {
      report('error', 'self-wire', selfWireMessage(w.from), path);
      dropped.add(i);
      return;
    }
    const pair = [refKey(w.from), refKey(w.to)].sort().join('\u0001');
    const dup = pairSeen.get(pair);
    // 同じ 2 つの端子の間の 2 本目（リンクの記号につないだ電線も、同じ記号・同じ端子なら重複）
    if (dup !== undefined) report('warning', 'duplicate-wire', duplicateWireMessage(w.from, w.to, where(`wires[${dup}]`)), path);
    pairSeen.set(pair, i);

    // 属性
    if (typeof rw.color === 'string') {
      const c = COLOR_IDS.get(rw.color);
      if (c) w.color = c;
      else report('error', 'invalid-attr', colorMessage(rw.color), `${path}.color`);
    }
    if (typeof rw.wireType === 'string' && !TYPE_IDS.includes(rw.wireType)) report('error', 'invalid-attr', wireTypeMessage(rw.wireType), `${path}.wireType`);
    for (const key of ['fromTermination', 'toTermination'] as const) {
      const v = rw[key];
      if (typeof v === 'string' && !TERMINATION_IDS.includes(v)) report('error', 'invalid-attr', terminationMessage(v), `${path}.${key}`);
    }
    if (typeof rw.cable === 'string' && rw.cable && isUnknownCable(rw.cable)) report('warning', 'unknown-cable', unknownCableMessage(rw.cable), `${path}.cable`);
    const kind = wireKindOf(portOf(scope, w.from), portOf(scope, w.to));
    if (kind === 'wire' && typeof rw.sizeSq === 'number') {
      const wireType = w.wireType && w.wireType !== CABLE_WIRE_TYPE && !isTubeType(w.wireType) ? w.wireType : DEFAULT_WIRE.wireType;
      if (isBadWireSize(wireType, rw.sizeSq)) report('warning', 'wire-size', wireSizeMessage(wireType, rw.sizeSq), `${path}.sizeSq`);
    }
    if (kind === 'tube' && typeof rw.tubeOD === 'number' && isBadTubeSize(rw.tubeOD)) report('warning', 'tube-size', tubeSizeMessage(rw.tubeOD), `${path}.tubeOD`);
  });

  // ---- 図面の設定 ----
  const rs = raw.settings;
  if (isObj(rs)) {
    if (rs.requiredPL !== undefined && !(typeof rs.requiredPL === 'string' && /^[a-e]$/.test(rs.requiredPL))) report('error', 'invalid-setting', requiredPLMessage, 'settings.requiredPL');
    if (rs.tubeRoll !== undefined && rs.tubeRoll !== 20 && rs.tubeRoll !== 100) report('error', 'invalid-setting', tubeRollMessage(String(rs.tubeRoll)), 'settings.tubeRoll');
    if (rs.operation !== undefined && !Array.isArray(rs.operation)) report('error', 'invalid-setting', 'operation は工程の配列（[{ "name": …, "seconds": …, "off": […] }]）で書きます', 'settings.operation');
    if (Array.isArray(rs.operation)) {
      rs.operation.forEach((s, j) => {
        const path = `settings.operation[${j}]`;
        if (!isObj(s)) return report('error', 'invalid-setting', 'operation の工程は { "name": …, "seconds": …, "off": […] } の形で書きます', path);
        if (typeof s.name !== 'string' || !s.name.trim()) report('error', 'invalid-setting', operationNameMessage, located.places.has(`${path}.name`) ? `${path}.name` : path);
        if (s.seconds !== undefined && !(typeof s.seconds === 'number' && s.seconds > 0)) report('error', 'invalid-setting', operationSecondsMessage(String(s.seconds)), `${path}.seconds`);
        if (Array.isArray(s.off)) {
          s.off.forEach((x, k) => {
            if (typeof x === 'string' && x && !byId.has(x)) report('warning', 'unknown-device', operationDeviceMessage(String(s.name ?? ''), x, byId.keys()), `${path}.off[${k}]`);
          });
        }
      });
    }
  }

  // ---- 動きの期待（形だけを確かめる。名前が図面にあるか・そのとおりに動くかは、配線チェックが確かめる）----
  const expects = new Map<string, PlaceOf>();
  if (isObj(rs)) {
    const SHAPE = '[{ "name": "運転と停止", "steps": [{ "do": ["PB2"], "see": { "MC1": "on" } }] }]';
    if (rs.expect !== undefined && !Array.isArray(rs.expect)) report('error', 'invalid-setting', `expect は動きの期待の配列（${SHAPE}）で書きます`, 'settings.expect');
    // 読み込む期待の番号（parseDiagram と同じく、steps のないものは数えない）
    let n = 0;
    (Array.isArray(rs.expect) ? rs.expect : []).forEach((c, j) => {
      const path = `settings.expect[${j}]`;
      if (!isObj(c) || !Array.isArray(c.steps)) return report('error', 'invalid-setting', `expect の 1 つは { "name": …, "steps": [{ "do": […], "see": { … } }] } の形で書きます`, path);
      const name = typeof c.name === 'string' ? c.name.trim() : '';
      if (!name) report('error', 'invalid-setting', expectNameMessage, located.places.has(`${path}.name`) ? `${path}.name` : path);
      if (!c.steps.length) report('error', 'invalid-setting', expectEmptyMessage(name), `${path}.steps`);
      let kept = 0;
      c.steps.forEach((s, k) => {
        const sp = `${path}.steps[${k}]`;
        if (!isObj(s)) return report('error', 'invalid-setting', 'steps の 1 つは { "do": ["PB2"], "see": { "MC1": "on" } } の形で書きます（do は操作、see は、そのあとの状態）', sp);
        if (s.do !== undefined && typeof s.do !== 'string' && !(Array.isArray(s.do) && s.do.every((o) => typeof o === 'string'))) report('error', 'invalid-setting', 'do は、操作の配列（["PB2", "+EMG1", "COS1=2"]）で書きます', `${sp}.do`);
        if (s.see !== undefined && !isObj(s.see)) report('error', 'invalid-setting', 'see は { "名前": "on" } の形で書きます（状態は on・off・star・delta）', `${sp}.see`);
        if (isObj(s.see)) {
          for (const [target, v] of Object.entries(s.see)) {
            if (!expectStateOf(v)) report('error', 'invalid-setting', expectStateMessage(target, typeof v === 'string' ? v : JSON.stringify(v)), childPath(`${sp}.see`, target));
          }
        }
        expects.set(`${n}:${kept++}`, place(sp));
      });
      if (kept) n++;
    });
  }

  // 指摘を戻す先（機器は id の値、電線は要素全体）
  const places: PlaceMap<PlaceOf> = { devices: new Map(), wires: new Map() };
  for (const d of devices) {
    const path = devPath.get(d.id)!;
    places.devices.set(d.id, { ...place(`${path}.id`), path });
  }
  diagram.wires.forEach((w, i) => places.wires.set(w.id, { ...place(`wires[${i}]`), name: wireName(w) }));
  if (dropped.size) diagram = { ...diagram, wires: diagram.wires.filter((_, i) => !dropped.has(i)) };

  // ---- 共通の正規化（電線の種類を端子の役割から決め、シートをまたぐ電線をリンクの組に置き換える）----
  diagram = normalizeDiagram(diagram, lookup, places);

  const sorted = sortCompileDiagnostics(diagnostics);
  const ok = !sorted.some((d) => d.severity === 'error');
  if (!ok) return { diagram, diagnostics: sorted, ok, issues: [], checked: false };
  const issues = checkDiagram(diagram, lookup);
  return { diagram, diagnostics: [...sorted, ...issuesToDiagnostics(issues, { ...places, expects })], ok, issues, checked: true };
}
