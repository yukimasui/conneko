/**
 * 生成AIに貼り付けるためのプロンプト（依頼・書き方・機器と端子・いまの図面）を作る。
 *
 * - 配線言語（notation: 'cnk'、既定）: 短い言語ガイド（src/lang/guide.ts）を付け、いまの図面を配線言語で渡して、配線言語で返してもらう。
 *   軽量なモデルでも 1 回読めば書けるように、機器の説明は同じ種類の機器をまとめ、コネクタのピンなど配線言語で書かないものは省く。
 * - 図面 JSON（notation: 'json'）: 図面データ（JSON）で渡して、JSON で返してもらう。
 *
 * 機器カタログは引数で受ける（registry.ts は Vite の import.meta.glob を使うので、コマンドラインから読めない）。
 */
import type { CheckIssue } from '../check/checkDiagram';
import { TUBE_COLORS, TUBE_ODS, TUBE_TYPES } from '../data/tubes';
import { allowableCurrent, CIRCUIT_COLOR_RULES, WIRE_COLORS, WIRE_TYPES } from '../data/wires';
import { buildFamilies } from '../devices/familyRules';
import { functionsOf, ioName, resolveDevice, type ResolvedAccept, type ResolvedAirPort } from '../devices/resolve';
import { deviceModel, paramsWithDefaults, resolveNum, type AirPortKind, type DeviceDefinition, type InternalLink, type ParamValues, type PinDef, type TerminalDef } from '../devices/types';
import { checkSource } from '../lang/check';
import { LANGUAGE_GUIDE } from '../lang/guide';
import { firstWord } from '../lang/names';
import { printDiagram } from '../lang/print';
import { computeBus, effectiveParams } from '../model/bus';
import { sheetOf, sheetsOf, toDiagramFile, type Diagram, type DiagramDevice } from '../model/diagram';

export interface PromptOptions {
  /** 機器種別 → 機器定義 */
  lookup: (type: string) => DeviceDefinition | undefined;
  /** 機器カタログ（全機器） */
  defs: DeviceDefinition[];
  /** 図面の表記。既定は配線言語 */
  notation?: 'cnk' | 'json';
  /** 利用者の依頼文（省略時は未配線の機器を配線する既定の文） */
  task?: string;
  /** よく使う機器種別の一覧を付ける（機器を足してもらうとき。配線言語のみ。既定 false） */
  catalog?: boolean;
}

/** 依頼文の既定 */
export const DEFAULT_TASK = '配置済みで、まだ配線されていない機器を、電気的に正しくなるように配線してください。';

const ROLE_TEXT: Record<TerminalDef['role'], string> = {
  line: '一次側（電源側）',
  load: '二次側（負荷側）',
  pass: '中継',
  supply: '電源出力',
  input: '電源入力',
  ground: '接地',
  signal: '信号',
  connector: 'コネクタ',
  air: 'エアのポート',
};

const SIGNAL_TEXT: Record<string, string> = {
  npn: 'NPN出力',
  pnp: 'PNP出力',
  contact: '無電圧接点出力',
  '2wire': '2線式センサー',
  dc: 'DC入力',
  dry: '無電圧接点入力',
  'analog-v': 'アナログ電圧',
  'analog-i': 'アナログ電流',
  'line-driver': 'ラインドライバ',
};

const FUNCTION_TEXT: Record<string, string> = {
  'safety-input': '安全入力',
  'test-output': 'テスト出力',
  ossd: '安全出力(OSSD)',
  'safety-contact': '安全接点出力',
  'aux-output': '補助出力',
  edm: 'EDM(外部機器監視)',
  reset: 'リセット入力',
  'reset-auto': '自動リセット端子',
  start: 'スタート入力',
  muting: 'ミューティング入力',
  'unlock-solenoid': '解錠ソレノイド',
  'lock-solenoid': '施錠ソレノイド',
};

const SWITCH_TEXT: Record<NonNullable<InternalLink['switch']>, string> = {
  NO: 'a接点',
  NC: 'b接点',
  output: '出力ON で導通',
};

function acceptsText(accepts: ResolvedAccept[]): string {
  return accepts
    .map((a) => `${a.system}${a.minVoltage}〜${a.maxVoltage}V${a.conductors ? ` 接続可能な導体=${a.conductors.join('/')}` : ''}`)
    .join(' または ');
}

/** 端子・ピンの性質（役割・電源・信号・安全機能） */
function traits(t: TerminalDef | PinDef, accepts: ResolvedAccept[]): string[] {
  const parts = [t.signal ? `${SIGNAL_TEXT[t.signal.kind]}${t.signal.common ? `（コモン ${t.signal.common}）` : ''}` : ROLE_TEXT[t.role]];
  if (t.supply) {
    const kind = t.supply.kind === 'ossd' ? '安全出力 ' : t.supply.kind === 'test' ? 'テスト出力 ' : '';
    parts.push(`${kind}${t.supply.system} ${typeof t.supply.voltage === 'number' ? t.supply.voltage + 'V' : ''} 導体=${t.supply.conductor}`);
  }
  if (accepts.length) parts.push(acceptsText(accepts));
  const fns = functionsOf(t);
  if (fns.length) parts.push(`${fns.map((f) => FUNCTION_TEXT[f] ?? f).join('・')}${t.channel ? ` CH${t.channel}` : ''}`);
  return parts;
}

const AIR_KIND_TEXT: Record<AirPortKind, string> = {
  supply: 'エア源の出口',
  in: '一次側（エアを受ける）',
  out: '二次側（エアを送る）',
  work: '作業ポート',
  exhaust: '排気',
  pilot: 'パイロット',
  vacuum: '真空',
};

function airText(a: ResolvedAirPort): string {
  const parts = [`エアのポート（${AIR_KIND_TEXT[a.kind]}）`];
  if (a.tubeOD) parts.push(`適合チューブ φ${a.tubeOD}`);
  if (a.thread) parts.push(`ねじ ${a.thread}`);
  if (a.pressure !== undefined) parts.push(`供給圧力 ${a.pressure}MPa`);
  if (a.minPressure !== undefined || a.maxPressure !== undefined) parts.push(`使用圧力 ${a.minPressure ?? '?'}〜${a.maxPressure ?? '?'}MPa`);
  return parts.join(' ');
}

/** 端子 1 つの説明（id は端子 ID と印字、rest は役割・電源・信号など） */
function terminalParts(t: TerminalDef, accepts: ResolvedAccept[], air?: ResolvedAirPort): { id: string; rest: string } {
  const id = `${t.id}${t.label && t.label !== t.id ? `（印字 ${t.label}）` : ''}`;
  const parts: string[] = [];
  if (t.note) parts.push(t.note);
  parts.push(...(t.role === 'connector' ? [ROLE_TEXT.connector] : air ? [airText(air)] : traits(t, accepts)));
  if (t.connector) {
    const c = t.connector;
    parts.push(`${c.kind}${c.pins ? ` ${c.pins}ピン` : ''}${c.mates?.length ? `（${c.mates.join('/')} にも変換ケーブルでつなげる）` : ''}${c.protocols?.length ? ` 通信=${c.protocols.join('/')}` : ''}`);
  }
  if (t.optional) parts.push('未使用可');
  return { id, rest: parts.join(' / ') };
}

/** 端子 ID を並べる。数字だけの端子 ID が 3 つ以上続くところは `1〜34` のように縮める */
function joinIds(ids: string[]): string {
  const out: string[] = [];
  for (let i = 0; i < ids.length; ) {
    let j = i;
    while (j + 1 < ids.length && /^\d+$/.test(ids[j]) && /^\d+$/.test(ids[j + 1]) && Number(ids[j + 1]) === Number(ids[j]) + 1) j++;
    if (j - i >= 2) out.push(`${ids[i]}〜${ids[j]}`);
    else out.push(...ids.slice(i, j + 1));
    i = j + 1;
  }
  return out.join('、');
}

/** 端子の説明の行。cnk のときは、説明が同じ端子を 1 行にまとめる（一次側の 1・3・5 など） */
function terminalLines(terminals: TerminalDef[], r: ReturnType<typeof resolveDevice>, cnk: boolean): string[] {
  const parts = terminals.map((t) => terminalParts(t, r.accepts.get(t.id) ?? [], r.air.get(t.id)));
  if (!cnk) return parts.map((p) => `    - ${[p.id, p.rest].filter(Boolean).join(' / ')}`);
  const groups = new Map<string, string[]>();
  for (const p of parts) groups.set(p.rest, [...(groups.get(p.rest) ?? []), p.id]);
  return [...groups].map(([rest, ids]) => `    - ${[joinIds(ids), rest].filter(Boolean).join(' / ')}`);
}

function linkText(l: InternalLink, actorLabel?: (id: string) => string): string {
  const arrow = l.directed || l.switch === 'output' ? '→' : '↔';
  // 機器のコイルではなく、中の別の負荷（サーマルリレーなど）で動く接点は、何で動くかを書く
  const actor = l.actor && actorLabel ? `${actorLabel(l.actor)}で動く` : '';
  const tags = [l.switch && SWITCH_TEXT[l.switch], actor, l.directOpening && '直接開路', l.safetyContact && '機器の外で開く安全接点', l.linked === 'mirror' && 'ミラー接点', l.linked === 'force-guided' && '強制ガイド'].filter(Boolean);
  return `${l.from}${arrow}${l.to}${tags.length ? `(${tags.join('・')})` : ''}`;
}

/** 配線言語向けの説明は、最初の 1 文だけにして短くする */
function shortDescription(text: string): string {
  const first = text.split('。')[0];
  return first.length > 90 ? `${first.slice(0, 88)}…` : first;
}

/**
 * 機器の説明（端子・内部の導通・入出力番号など）。cnk のときは、同じ種類・同じパラメータの機器（ids）を 1 つにまとめ、
 * 配線言語に出てくるもの（用途・コメント・装着位置）と、電線をつなげないもの（コネクタのピン）は省く。
 */
function deviceSection(ids: string[], d: DiagramDevice, def: DeviceDefinition, params: ParamValues | undefined, sheetName: string, cnk: boolean): string {
  const name = ids.join('・');
  if (def.netLabel) {
    return `- ${name}: ${def.name}「${String(params?.[def.netLabel.param] ?? '')}」（${cnk ? '種別' : 'type'}: ${def.type}${cnk ? '' : `、シート: ${sheetName}`}、端子 ${def.netLabel.terminal}）`;
  }
  const lines = [`- ${name}: ${def.name} ${deviceModel(def, params)}（${cnk ? '種別' : 'type'}: ${def.type}${cnk ? '' : `、シート: ${sheetName}`}）`];
  if (!cnk && d.note) lines.push(`  用途: ${d.note}`);
  if (def.description) lines.push(`  説明: ${cnk ? shortDescription(def.description) : def.description}`);
  const prot = resolveNum(def.protectionCurrent, def, params);
  if (prot !== undefined) lines.push(`  保護電流: ${prot}A`);
  const load = resolveNum(def.loadCurrent, def, params);
  if (load !== undefined) lines.push(`  負荷電流: ${load}A`);
  if (def.safety) {
    const s = def.safety;
    lines.push(`  安全性能: ${[s.pl && `PL ${s.pl}`, s.category && `カテゴリ ${s.category}`, s.sil && `SIL ${s.sil}`, s.esType && `タイプ ${s.esType}`].filter(Boolean).join(' / ')}`);
  }
  if (def.bus) {
    const host = def.bus.host;
    if (host) lines.push(`  増設ユニットを装着できる（バス ${[def.bus.kind, ...(host.accepts ?? [])].filter((v, i, a) => a.indexOf(v) === i).join('/')}${host.slots ? `、${host.slots} 台まで` : ''}）${cnk ? '。装着するユニットは、この機器の { } の中に宣言する' : ''}`);
    else if (cnk) lines.push('  装着するユニット（親の機器の { } の中に宣言する）');
    else lines.push(`  ${d.mount ? `${d.mount.device} の位置 ${d.mount.slot} に装着` : `バス ${def.bus.kind} の親に装着できる（mount で指定）`}`);
  }
  const r = resolveDevice(def, params);
  if (def.bus?.io) {
    const io = def.bus.io;
    const head = (dir: 'in' | 'out', n: number, count?: number) => (count ? `${dir === 'in' ? '入力' : '出力'} ${ioName(io.format, dir, n)}〜${ioName(io.format, dir, n + count - 1)}` : '');
    const reserve = io.reserve ? `占有 ${ioName(io.format, 'in', Number(r.params.ioIn ?? 0) + (io.inputs ?? 0))}〜${ioName(io.format, 'in', Number(r.params.ioIn ?? 0) + (io.inputs ?? 0) + io.reserve - 1)}（入出力ではない）` : '';
    const text = [head('in', Number(r.params.ioIn ?? 0), io.inputs), head('out', Number(r.params.ioOut ?? 0), io.outputs), reserve].filter(Boolean).join('、');
    lines.push(cnk ? `  入出力番号（${ids[0]}.${ioName(io.format, io.inputs ? 'in' : 'out', Number(io.inputs ? r.params.ioIn ?? 0 : r.params.ioOut ?? 0))} のように書く。電線は、ケーブルでつないだ変換端子台の端子につながる）: ${text}` : `  入出力番号: ${text}`);
  }
  if (cnk) {
    // 入出力点のほかに電線をつなぐピン（コモン・電源）。配線言語では名前（COM0 など）で書く
    const commons = r.pins.filter((p) => p.id.includes('#') && (p.role === 'input' || p.role === 'supply') && p.label);
    if (commons.length) {
      const text = commons.map((p) => {
        const label = p.label!.replace(/\s*[(（]No\.\d+[)）]/, '');
        const name = firstWord(label);
        const rest = label.slice(name.length).trim().replace(/^[(（]|[)）]$/g, '');
        return rest ? `${name}（${rest}）` : name;
      });
      lines.push(`  コモン・電源（${ids[0]}.${firstWord(commons[0].label!)} のように名前で書く。入出力番号と同じく、変換端子台の端子につながる）: ${[...new Set(text)].join('、')}`);
    }
  }
  lines.push('  端子:');
  lines.push(...terminalLines(r.terminals, r, cnk));
  if (r.airLinks.length) {
    const tag = (l: (typeof r.airLinks)[number]) =>
      [l.valve === 'on' ? '通電した位置' : l.valve === 'off' ? '通電していない位置' : l.valve === 'always' ? 'どの位置でも' : '', l.regulate !== undefined ? `${l.regulate}MPa に減圧` : '']
        .filter(Boolean)
        .join('・');
    lines.push(`  エアの通り道: ${r.airLinks.map((l) => `${l.from}${l.directed ? '→' : '↔'}${l.to}${tag(l) ? `(${tag(l)})` : ''}`).join(', ')}`);
  }
  // 画面に出さないエアのポート（マニホールドの中でつながるもの）と、マニホールドの通路
  const hiddenAir = r.pins.filter((p) => p.role === 'air');
  if (hiddenAir.length) lines.push(`  マニホールドの中でつながるポート（チューブはつながない）: ${hiddenAir.map((p) => `${p.id}(${p.label ?? p.id})`).join(', ')}`);
  const gallery = Object.entries(def.bus?.host?.airGallery ?? {});
  if (gallery.length) lines.push(`  装着した電磁弁のポートを中でつなぐ: ${gallery.map(([u, h]) => `${u}→${h}`).join(', ')}`);
  for (const t of cnk ? [] : r.terminals.filter((x) => x.connector)) {
    const pins = r.pins.filter((p) => p.id.startsWith(`${t.id}#`));
    if (!pins.length) continue;
    const text = pins.map((p) => {
      const kind = p.signal ? SIGNAL_TEXT[p.signal.kind] : p.role === 'signal' ? '' : ROLE_TEXT[p.role];
      return `${p.id.split('#')[1]}=${p.label ?? p.role}${kind && !(p.label ?? '').includes(kind) ? `(${kind})` : ''}`;
    });
    lines.push(`  コネクタ ${t.id} のピン: ${text.join(', ')}`);
  }
  const comments = cnk ? [] : Object.entries(d.comments ?? {});
  if (comments.length) lines.push(`  コメント: ${comments.map(([k, v]) => `${k}=${v}`).join(', ')}`);
  // ネジ端子と同じ番号のピンをつなぐだけの経路（変換端子台）はまとめて書く
  const isPinToScrew = (l: InternalLink) => !l.switch && ((l.from.includes('#') && l.from.split('#')[1] === l.to) || (l.to.includes('#') && l.to.split('#')[1] === l.from));
  if (r.links.some(isPinToScrew)) lines.push('  コネクタのピン n はネジ端子 n と導通しています');
  // 出力はコモンごとにまとめる
  const outputs = new Map<string, string[]>();
  for (const l of r.links) if (l.switch === 'output') outputs.set(l.to, [...(outputs.get(l.to) ?? []), l.from]);
  // 配線言語では、出力はピンの ID ではなく入出力番号で書く
  const pinName = (id: string) => (cnk ? (r.pin(id)?.label ?? id).split(/[\s(（]/)[0] || id : id);
  for (const [com, points] of outputs) lines.push(`  出力（ON で ${pinName(com)} と導通）: ${points.map(pinName).join(', ')}`);
  // 配線言語では、コネクタのピンどうしの導通（コネクタ内のコモンなど）は書かない
  const links = r.links.filter((l) => !isPinToScrew(l) && l.switch !== 'output' && !(cnk && (l.from.includes('#') || l.to.includes('#'))));
  if (links.length) {
    const loads = typeof def.internalLoads === 'function' ? def.internalLoads(r.params) : (def.internalLoads ?? []);
    const shown = links.slice(0, 24).map((l) => linkText(l, (id) => loads.find((x) => x.id === id)?.label ?? id));
    lines.push(`  内部の導通: ${shown.join(', ')}${links.length > shown.length ? ` ほか ${links.length - shown.length} 件` : ''}`);
  }
  for (const c of r.commonLimits) {
    const v = resolveNum(c.current, def, params);
    if (v !== undefined) lines.push(`  コモン ${c.common} の上限: ${v}A`);
  }
  for (const g of r.safetyChannels) {
    const chs = g.channels.map((c, i) => `CH${i + 1}=${c.source ? `${c.source}→` : ''}${c.input ?? c.output}`).join(', ');
    const mode = g.mode ? `（${[g.mode].flat().join(' または ')}）` : '';
    lines.push(`  安全${g.kind === 'input' ? '入力' : '出力'} ${g.label ?? g.id}${mode}${g.configurable ? '（使い方は機器の設定で決まる）' : ''}: ${chs}`);
  }
  if (def.distinctGroups?.length) {
    lines.push(`  異なる相で給電する端子: ${def.distinctGroups.map((g) => g.join('/')).join('; ')}`);
  }
  return lines.join('\n');
}


/** 図面の機器を説明する。cnk のときは、説明が同じになる機器（同じ種類・同じ装着位置など）を 1 つにまとめる */
function devicesText(diagram: Diagram, options: PromptOptions, cnk: boolean, source: string): string {
  const { lookup } = options;
  const bus = computeBus(diagram.devices, lookup);
  const sheetName = (d: DiagramDevice) => sheetsOf(diagram).find((s) => s.id === sheetOf(diagram, d))?.name ?? '';
  const PLACEHOLDER = '\u0000';
  const sections = new Map<string, string[]>();
  const lines: string[] = [];
  for (const d of diagram.devices) {
    const def = lookup(d.type);
    if (!def) {
      lines.push(`- ${d.id}: 不明な機器 ${d.type}`);
      continue;
    }
    // リンクは、配線言語では `<名前>` と書く。機器として宣言したもの（LK1 = …）だけを説明する
    if (cnk && def.netLabel && !declaredIn(source, d.id)) continue;
    const params = effectiveParams(d, bus);
    if (!cnk) {
      lines.push(deviceSection([d.id], d, def, params, sheetName(d), false));
      continue;
    }
    const text = deviceSection([PLACEHOLDER], d, def, params, '', true);
    sections.set(text, [...(sections.get(text) ?? []), d.id]);
  }
  // 先頭の 1 か所（見出しの機器名）は全員の名前に、ほか（入出力番号の例など）は先頭の機器の名前にする
  for (const [text, ids] of sections) lines.push(text.replace(PLACEHOLDER, ids.join('・')).split(PLACEHOLDER).join(ids[0]));
  return lines.join('\n') || '- （機器なし）';
}

/** ソースに、その名前の機器の宣言（`名前 = …`）があるか */
function declaredIn(source: string, id: string): boolean {
  return source.split('\n').some((line) => /^\s*(\S+)\s*=/.exec(line)?.[1] === id);
}

/** 機器のファミリーごとに、既定の機種 1 つ（種別・名前・型式・パラメータ・主な端子）を並べる。コネクタのピンは省く */
function catalogText(defs: DeviceDefinition[]): string {
  const MAX_TERMINALS = 14;
  return buildFamilies(defs)
    .filter((f) => !f.hidden || f.category === 'plc')
    .sort((a, b) => a.order - b.order)
    .map((f) => {
      const d = f.members.find((m) => m.type === f.defaultType) ?? f.members[0];
      const r = resolveDevice(d, paramsWithDefaults(d, undefined));
      const ids = r.terminals.map((t) => t.id);
      const params = (d.params ?? []).map((p) => {
        const opts = p.input === 'text' ? [] : p.options.map((o) => String(o.value));
        return `${p.key}=${p.default}${opts.length > 1 && opts.length <= 6 ? `[${opts.join('/')}]` : ''}`;
      });
      const parts = [`${d.type}: ${d.name} ${deviceModel(d, undefined)}`];
      if (params.length) parts.push(`パラメータ ${params.join(', ')}`);
      parts.push(ids.length ? `端子 ${ids.slice(0, MAX_TERMINALS).join(' ')}${ids.length > MAX_TERMINALS ? ` ほか ${ids.length - MAX_TERMINALS} 個` : ''}` : '端子なし');
      return `- ${parts.join(' / ')}${f.members.length > 1 ? `（同じ種類の機種 ${f.members.length} 個）` : ''}`;
    })
    .join('\n');
}

const WIRE_COLORS_TEXT = WIRE_COLORS.map((c) => `${c.id}(${c.name})`).join(', ');
const WIRE_TYPES_TEXT = WIRE_TYPES.map((t) => `${t.id}(${t.sizes.join('/')}sq)`).join(', ');
const COLOR_RULES_TEXT = CIRCUIT_COLOR_RULES.map((r) => `${r.name}=${r.colors.join('/')}`).join(', ');
const TUBE_TEXT = `チューブ種類ID: ${TUBE_TYPES.map((t) => `${t.id}(${t.name}、最高 ${t.maxPressure}MPa)`).join(', ')}、外径: ${TUBE_ODS.join('/')}mm、チューブ色ID: ${TUBE_COLORS.map((c) => `${c.id}(${c.name})`).join(', ')}`;

/** 盤内配線でよく使う太さの許容電流（電線の太さを選ぶ目安） */
const ALLOWABLE_TEXT = [0.5, 0.75, 1.25, 2, 3.5, 5.5, 8, 14, 22, 38, 60]
  .map((sq) => [sq, allowableCurrent('KIV', sq)] as const)
  .filter(([, a]) => a !== undefined)
  .map(([sq, a]) => `${sq}sq ${a}A`)
  .join('、');

/** 配線言語で意味のある、電気的な配線の決まり（生成AI に渡す文面と、コマンド `cnk rules` で同じものを出す） */
export const WIRING_RULES = `# 配線の決まり
- 電源出力から保護機器（ブレーカー・サーキットプロテクタ）を通して負荷へ給電する。
- 三相の負荷には R/S/T の 3 相を、それぞれ別の端子に接続する。直流は +/- の極性に注意する。
- 接地端子（PE・FG・E）は電源の PE へ接続する。PLC の CPU・タッチパネル・DC 電源の FG / PE も忘れずにつなぐ。
- 機器の電源端子（PLC の CPU の 24V+・24V-、タッチパネル、センサーの茶・青など）は、使う機器ならすべてつなぐ。
- 電線の太さは、上流の保護機器の定格電流以上の許容電流をもつものを選ぶ。許容電流の目安（KIV）: ${ALLOWABLE_TEXT}
- 電動機の回路は、分岐ごとにブレーカーを置く（定格は、始動電流で切れず、二次側の電線の許容電流を超えないもの。電動機の定格電流の 2〜3 倍が目安で、小さな電動機は 10〜15A でよい。例: 3.6A の電動機に 10A。過負荷はサーマルリレーが受け持つ）。分岐のブレーカーの二次側は、そのブレーカーの定格に合う太さでよい（10A なら 2sq）。サーマルリレーのヒーター呼び（整定電流）は、電動機の定格電流が整定の範囲に入るものを選ぶ（合わないと警告 \`overload-setting\`）。サーマルリレーは、すぐ上の電磁接触器に合う形式にする（三菱 S-T10・S-T12・S-T20 には TH-T18、S-T21・S-T25 には TH-T25。\`devices\` の一覧の「直結できる電磁接触器」「合うサーマルリレー」に出る。合わないと注意 \`overload-pairing\`）。
- 電磁接触器のコイルは、運転の接点を通して励磁する。押しボタンなら「停止（b 接点）→ 運転（a 接点）と自分の補助 a 接点の並列（自己保持）→ サーマルリレーの b 接点（95-96）→ コイル」の直列。PLC で動かすなら「PLC の出力で動かすリレーの a 接点 → サーマルリレーの b 接点 → コイル」。コイルを保護機器の二次側に直結しない（警告 \`coil-always-on\`）。サーマルリレーの 95-96 は、必ずその電動機の電磁接触器のコイルの回路に直列に入れる（入れないと警告 \`overload-contact-unused\`）。停止ボタンの b 接点は、運転の a 接点と自己保持の並列より電源側に直列に入れる（自己保持の a 接点を、停止ボタンの手前から取らない。取ると、自己保持したあと止められない。警告 \`stop-bypassed\`）。停止ボタンの b 接点の先（コイル側）へ、ボタンを通らない電線をつながない（つなぐと押しても切れない。警告 \`nc-contact-bypass\`）。運転中の表示灯は、コイルと並列（接触器の A1・A2）につなぐ。
- 非常停止: セーフティリレーの安全出力で切る接触器（2 台を直列）の二次側から、電動機の主回路を取る（手前から取ると警告 \`estop-bypass\`）。操作回路の電源も、その接触器の二次側から取る（自己保持が切れ、非常停止を解除しただけでは再び動かない。切れない電源から取って自己保持が残ると警告 \`estop-restart\`）。PLC で動かす負荷は、非常停止の接点を PLC の入力にも入れ、非常停止の間は出力を切る。セーフティリレーと DC 電源は、切られない側から受電する。安全出力で切る接触器の先に電動機を直接つながず、運転用の電磁接触器（運転ボタンと自己保持、または PLC の出力で動かす）を通す（直接つなぐと、リセットしただけで回る。警告 \`estop-reset-start\`）。
- DC のコイル（リレー・電磁弁）を PLC のトランジスタ出力や接点で切るときは、コイルと並列にサージキラー（ダイオード。K を + 側）を付ける（付けないと注意 \`surge-missing\`。サージ吸収素子を内蔵した機種は不要。ブレーキ・直流操作の電磁接触器は、ダイオードだけでは切れるのが遅くなるので、機種の指定する素子を使う）。DC24V 電源の二次側は、負荷の系統ごとにサーキットプロテクタやヒューズで分けるのが一般的。
- 分岐は、電源・遮断器・端子台などのネジ端子から取る。1 つの端子につなぐ電線は 2 本まで（3 本以上は注意 \`crowded-terminal\` が出る）。それより多く分けるときは、渡り配線（\`A.1 -- B.1 -- C.1\` のように、つないだ先の端子から次へ渡す）か、リンク（\`<P24>\`。同じ名前を何か所に書いてもよい）・端子台を使う（DC24V を多くの機器へ配るなら、電源の端子から \`<P24>\`・\`<N24>\` のリンクにするのが手軽。盤の部品として書くなら、コモン端子台 \`toyogiken.pcx-com22\`。奥段 TB2-1〜 が +、手前段 TB1-1〜 が −）。センサーのリード線は中継点にしない。制御回路の電源は、主幹の遮断器の二次側（負荷側）の端子から、サーキットプロテクタを通して取る。
- 電線には色と太さを書く（書かないと KIV 2sq 黒になる）。同じ属性の電線は \`wire … { }\` にまとめると短い。制御回路の色（交流は red、直流は blue）を使うのは、制御回路用の保護機器（サーキットプロテクタ）の二次側から（DC 電源・トランスの一次側へ行く電線は black でもよい）。主幹の遮断器からサーキットプロテクタの一次側までは主回路なので、色は black、太さは主幹の遮断器の定格に合わせる（20A なら 3.5sq）。
- 正逆転・スターデルタなど、同時に入ると短絡する電磁接触器は、相手の補助 b 接点を自分のコイルの回路に直列に入れる（インタロック）。自分の b 接点を入れると、入り切りを繰り返す（警告 \`coil-own-nc\`）。サーマルリレーの接点（95-96）はインタロックにならない。正転・逆転でサーマルリレーが 1 台のときは、b 接点（95-96）を停止ボタンの次（2 つのコイルに共通の部分）に入れて、どちらのコイルも切れるようにする。逆転用の電磁接触器は、二次側で 3 相のうち 2 相（R 相と T 相など）を入れ替えてつなぐ（入れ替えていないと警告 \`reverse-not-swapped\`。回る向きは \`sim\` に「正転」「逆転」と出て、動きの期待には \`M1 forward\`・\`M1 reverse\` と書ける）。
- スターデルタ始動は、6 本出しのモーター（\`generic.motor.3p-6lead\`。巻線は U1–U2・V1–V2・W1–W2）と電磁接触器 3 台（主・スター用・デルタ用）で組む。主の電磁接触器 → サーマルリレー → U1・V1・W1。デルタ用は、分岐のブレーカーの二次側の R・S・T を V2・W2・U2 へつなぐ（V2 は U1 と同じ相、W2 は V1 と同じ相、U2 は W1 と同じ相。スターからデルタへ切り換えるときの突入電流が小さい向き。逆回りの「U2 を V1 と同じ相」でも回るが、突入が大きくなる。注意 \`star-delta-phase\`。巻線の両端が同じ相だと回らない。エラー \`same-phase\`）。スター用は、一次側に U2・V2・W2 をつなぎ、二次側の 3 端子を互いにつなぐ。操作回路は、タイマー（オンディレー）の b 接点でスター用、a 接点でデルタ用のコイルを入れ、スター用とデルタ用は互いの b 接点でインタロックする（スターを通らずデルタで回り始めると警告 \`star-delta-direct\`）。スターデルタ用のタイマー（\`omron.h3cr-g8l.ac200-240\` など。接点の共通が 8）を使うときは、スター用のコイルをスター用の接点 8-5、デルタ用のコイルをデルタ用の接点 8-6 へつなぐ（デルタ用の自己保持は要らない）。この形（デルタ用の一次側を、分岐のブレーカーの二次側から取る）では、主・デルタ用の電磁接触器とサーマルリレーには巻線の電流しか流れないので、電磁接触器の定格とヒーター呼びは定格電流の 1/√3（0.58 倍）で選ぶ（スター用の電磁接触器は 1/3）。デルタ用を主の電磁接触器やサーマルリレーの二次側から分ける形にすると、主の電磁接触器・サーマルリレーには 2 つの巻線へ分かれる前の線電流が流れるので、定格電流そのままで選ぶ（合わないと警告 \`overload-setting\`・\`contact-overload\`）。分岐のブレーカーは、始動電流が直入れの 1/3 になるので、定格電流の 1.5〜2 倍が目安（例: 29A のモーターに 50A、電線は 14sq。主幹は、それ以上の定格にする）。定格で機器を探すには \`devices ブレーカー 50A\`・\`devices 電磁接触器 17A\` のように、語に電流を足す。回路テンプレート \`star-delta-starter\` が、そのまま使える見本。
- 順序起動（1 台目が入ってから 2 台目を入れる）は、2 台目のコイルの回路に、1 台目の補助 a 接点を直列に入れる（b 接点を入れると、1 台目が入っている間は 2 台目が入らない。注意 \`one-sided-nc\`）。運転指令を覚えるリレーで電磁接触器を動かすときは、非常停止・サーマルリレーの b 接点でそのリレーの自己保持も切る（切れないと、戻した・リセットしただけで再び動く。警告 \`estop-restart\`・注意 \`overload-reset-start\`）。
- 線番は、導通している範囲（端子を共有してつながった電線）で 1 つ。分岐した先の電線にも同じ線番を書く（コイルと並列の表示灯へ行く電線は、コイルの電線と同じ線番）。接点・コイル・保護機器を通るたびに線番を変える。
- PLC の入出力の電線は、線番を入出力番号（例: R000）にする。色は、センサーの信号線も含めて直流制御回路の色（blue）。\`comment\` に用途を書く。
- PLC の DC 入力は、コモンを +24V にした場合（プラスコモン）は NPN 出力のセンサーを、0V にした場合（マイナスコモン）は PNP 出力のセンサーをつなぐ。
- 押しボタン・リミットスイッチ・非常停止などの接点を PLC の DC 入力につなぐときは、接点の片側を入力へ、もう片側をコモンと反対の極へつなぐ（プラスコモンなら 0V へ、マイナスコモンなら +24V へ。コモンと同じ極につなぐと入力が ON にならない）。
- PLC の出力は「出力（ON で COM0 と導通）」と書かれたコモンとつながる。コモンにも電線をつなぐ（NPN/シンク出力は 0V へ、PNP/ソース出力は +24V へ）。負荷の反対側は、その逆の極へつなぐ。
- 安全回路: 2 チャンネルの安全入力は両方のチャンネルを、それぞれのテスト出力から非常停止などの b 接点を通して戻す（1 つの接点を 2 チャンネルで共用しない）。安全出力で接触器を駆動したら、接触器のミラー接点（b 接点）を EDM に直列に戻す。OSSD どうしをつながない。
- コネクタ（MIL40・RJ45 など）どうしは、同じ種類（または変換ケーブルでつなげると書かれた種類）のコネクタ間を、電線と同じ \`--\` の文でつなぐ（ケーブルになる。色・太さは書かない）。通信ポートは通信方式が同じものどうしをつなぐ。
- エア回路: エアのポート（「エアのポート」と書かれた端子）どうしを、電線と同じ \`--\` の文でつなぐ（チューブになる）。外径は \`6mm\` のように書く（省くとポートの適合外径）。エアのポートと電気の端子はつながない。
  - エア源 → フィルタ・レギュレータ（一次側 → 二次側）→ 電磁弁の P → 電磁弁の A・B → シリンダのポート の順に配管する。排気ポートには配管しない（サイレンサで大気へ逃がす）。
  - 電磁弁のソレノイド（コイル）とオートスイッチ・圧力スイッチの電線は電気の端子なので、電線でつなぐ。
  - マニホールドに装着した電磁弁の P・EA・EB は、中でつながるので配管しない。エア源からはマニホールドの P へ配管し、各電磁弁の A・B からシリンダへ配管する。
  - ${TUBE_TEXT}
- 電線色ID（日本語名でも書ける）: ${WIRE_COLORS_TEXT}
- 電線種類ID: ${WIRE_TYPES_TEXT}
- 電線色の慣例: ${COLOR_RULES_TEXT}
`;

/** チェック結果を、書いたソースの行番号つきで 1 行ずつ並べる */
function checkText(source: string, options: PromptOptions): string {
  const result = checkSource(source, { lookup: options.lookup, defs: options.defs });
  if (!result.diagnostics.length) return '- なし';
  return result.diagnostics.map((d) => `- ${d.span ? `${d.span.start.line} 行目 ` : ''}[${d.severity}] ${d.code}: ${d.message}`).join('\n');
}

function cnkPrompt(diagram: Diagram, options: PromptOptions): string {
  const source = printDiagram(diagram, { lookup: options.lookup });
  const task = options.task?.trim() || DEFAULT_TASK;
  return `あなたは、電気配線図の作成アプリ「Conneko」の図面を、配線言語（.cnk）で書くアシスタントです。

# 依頼
${task}

# 返し方
- 図面全体を配線言語で、\`\`\`cnk のコードブロック 1 つだけで返す。説明は書かない。
- 配置（機器の位置・電線の曲がり）は書かなくてよい。
- すでに書いてある機器と電線は、依頼に必要なとき以外は変えずに残す。
${options.catalog ? '- 機器が足りなければ、「よく使う機器種別」から種別を選んで足してよい。' : '- 新しい機器は足さず、宣言済みの機器だけで配線する。'}
- 依頼に動きの指定（「運転ボタンで MC1 が入る」「非常停止で止まる」など）があれば、その動きを \`expect\` でも書く（下の「動きの期待」）。アプリが、同じ操作をして、そのとおりに動くかを確かめる。
- すでに書いてある \`expect\` は設計の意図なので、依頼で動きを変えるとき以外は書き換えない（合わないときは、配線のほうを直す）。
- アプリが、書いた内容の誤りを行番号つきで返す。それを貼ってもらえば直せる。

${LANGUAGE_GUIDE.trimEnd()}

${WIRING_RULES}
# 機器と端子
端子 ID は下の一覧のものだけを使う（印字の一部でも書ける）。
${devicesText(diagram, options, true, source)}
${
  options.catalog
    ? `
# よく使う機器種別
機器を足すときは、ここから種別を選ぶ（ほかの機種もある）。ここにない機器・分からない端子は、まず書いて返す。アプリが端子の一覧つきで誤りを返すので、それを貼ってもらえば直せる。
${catalogText(options.defs)}
`
    : ''
}
# いまのチェック結果（下のソースの行番号つき）
${checkText(source, options)}

# いまの図面
\`\`\`cnk
${source.trimEnd()}
\`\`\`
`;
}

function jsonPrompt(diagram: Diagram, issues: CheckIssue[], options: PromptOptions): string {
  const devices = devicesText(diagram, options, false, '');
  const issueText = issues.length ? issues.map((i) => `- [${i.severity}] ${i.message}`).join('\n') : '- なし';
  const task = options.task?.trim();

  return `あなたは電気配線図・エア回路図の作成アプリ「Conneko」の図面データ(JSON)を編集するアシスタントです。
${task ? `${task}\n図面データ全体をJSONで返してください。` : '下の図面データには、配置済みだが配線（エア配管）されていない機器があります。電気的・空圧的に正しくなるように配線とチューブ（wires）を追加し、図面データ全体をJSONで返してください。'}

## ルール
- 既存の devices は変更しないでください（id・type・位置・params・mount・sheet・comments・note をそのまま残す）。リンクは追加して構いません。
- 既存の wires は、明らかな誤りがない限り残してください。
- settings.expect（動きの期待。{"name": …, "steps": [{"do": ["PB2"], "see": {"MC1": "on"}}]} の配列）は設計の意図です。書き換えずに、そのとおりに動くように配線してください（do は操作。PB2 は押して離す、+EMG1 / -EMG1 は動作させたまま / 戻す、COS1=2 は切り換えスイッチの位置。see は、そのあとに電圧がかかる（on）・かからない（off）もの。アプリが確かめて、合わなければ expect-failed を返します）。
- 追加する電線の形式: {"from": {"device": "機器名", "terminal": "端子ID"}, "to": {"device": "機器名", "terminal": "端子ID"}, "wireNo": "線番", "color": "色ID", "sizeSq": 太さ(mm²), "wireType": "電線種類ID"}
  - id は省略できます（アプリが自動採番します）。
  - 端子IDは下の「機器と端子」に書かれているものだけを使ってください（印字ではなく ID）。
- コネクタ（MIL40, RJ45 など）どうしは、同じ種類（または変換ケーブルでつなげると書かれた種類）のコネクタ間をケーブルでつなぎます。コネクタどうしをつなぐ電線は、アプリがケーブルにします（wireType は省いてよく、"CABLE" と書いてもかまいません。color/sizeSq は任意）。ケーブルでつなぐと両端の同じ番号のピンが導通します。通信ポートは通信方式が同じものどうしをつなぎます。
- 図面はシート（sheets）に分かれています。電線は同じシートの機器どうしだけをつなぎます。別のシートの機器へは、両方のシートにリンク（type: "generic.link"、params: {"name": "名前"}）を置き、名前を同じにしてそれぞれ電線でつなぎます（同じ名前のリンクどうしが導通します）。新しく置く機器には sheet にシートの id を書いてください。シートをまたいだ電線を書いた場合は、アプリが自動でリンクに置き換えます。
- LAN ケーブルも同様に、別のシートの機器へはネットワークリンク（type: "generic.network-link"、端子 "LAN"）を置き、同じ名前のネットワークリンクに LAN ケーブルでつなぎます。同じ名前のネットワークリンクにつないだ機器どうしは同じネットワークになります（電線用のリンクとは名前が別の空間です）。
- エア回路: エアのポート（「エアのポート」と書かれた端子）どうしはチューブでつなぎます。チューブは {"from": …, "to": …, "wireType": "チューブ種類ID", "tubeOD": 外径(mm), "color": "チューブ色ID"} の形で wires に書きます（sizeSq は 0）。外径はポートの適合チューブに合わせてください。エアのポートと電気の端子はつなぎません。
  - エア源（供給圧力）→ フィルタ・レギュレータ（一次側 → 二次側）→ 電磁弁の P → 電磁弁の A・B → シリンダのポート の順に配管します。排気ポートには配管しません（サイレンサで大気へ逃がします）。
  - 別のシートへのチューブは、エアのリンク（type: "generic.air-link"、端子 "T"）を両方のシートに置き、同じ名前にしてチューブでつなぎます（電線のリンクとは名前が別の空間です）。
  - 電磁弁のソレノイド（コイル）とオートスイッチ・圧力スイッチの電線は、電気の端子なので電線でつなぎます。
  - マニホールド（電磁弁をまとめるベース）に装着した電磁弁（mount で指定）の P・EA・EB はマニホールドの中で SUP・EXH につながるので配管しません。エア源からはマニホールドの P へ配管し、各電磁弁の A・B からシリンダへ配管します。
  - ${TUBE_TEXT}
- PLC の入出力の電線は、線番を入出力番号（例: R000）にすると分かりやすくなります。コメント（comments）は入出力の用途です。
- 電源出力から保護機器（ブレーカー・サーキットプロテクタ）を通して負荷へ給電してください。
- 三相の負荷には R/S/T の3相を、それぞれ別の端子に接続してください。直流は +/- の極性に注意してください。
- 接地端子は電源の PE へ接続してください。
- 電線の太さは、上流の保護機器の定格電流以上の許容電流をもつものを選んでください。
- PLC の DC 入力は、コモンを +24V にした場合（プラスコモン）は NPN 出力のセンサーを、0V にした場合（マイナスコモン）は PNP 出力のセンサーをつなぎます。押しボタンなどの接点は、片側を入力へ、もう片側をコモンと反対の極へつなぎます。出力は「出力ON で導通」と書かれた経路で出力点とコモンがつながります。
- 電磁接触器のコイルは、運転の接点（押しボタンの a 接点と自己保持、または PLC の出力で動かすリレーの a 接点）と、サーマルリレーの b 接点（95-96）を直列に通して励磁します。コイルを保護機器の二次側に直結しないでください。
- 非常停止のセーフティリレーがある図面では、電動機の主回路と操作回路の電源を、安全出力で切る接触器の二次側から取ってください。
- 安全回路: 2 チャンネルの安全入力は両方のチャンネルを、それぞれのテスト出力から非常停止などの b 接点を通して戻します（1 つの接点を 2 チャンネルで共用しない）。安全出力で接触器を駆動したら、接触器のミラー接点（b 接点）を EDM に直列に戻します。OSSD どうしをつながないでください。
- 電線色ID: ${WIRE_COLORS_TEXT}
- 電線種類ID: ${WIRE_TYPES_TEXT}
- 電線色の慣例: ${COLOR_RULES_TEXT}
- 返答は JSON のみ（説明文なし）で、\`format\` と \`version\` も残してください。

## 機器と端子
${devices}

## 現在のチェック結果
${issueText}

## 現在の図面データ
\`\`\`json
${JSON.stringify(toDiagramFile(diagram), null, 2)}
\`\`\`
`;
}

/** 生成AIに貼り付けるプロンプトを作る（既定は配線言語。notation: 'json' で図面 JSON） */
export function buildPrompt(diagram: Diagram, issues: CheckIssue[], options: PromptOptions): string {
  return (options.notation ?? 'cnk') === 'json' ? jsonPrompt(diagram, issues, options) : cnkPrompt(diagram, options);
}
