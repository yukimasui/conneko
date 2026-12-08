/**
 * 配線チェックの下ごしらえ: 機器・端子の解決、電線とケーブルの整理、同電位グループの計算。
 *
 * 同電位グループは 2 種類を持つ。
 * - fixed: 電線・ケーブル・常時導通の内部経路だけでつながった範囲（ネット）
 * - all: fixed に、開閉する経路（接点・出力）をすべて閉じたものを加えた範囲（動作中の電位）
 */
import { cablePin, cableSpecsFor, type CableSpec } from '../data/cables';
import { connectorsMate, resolveDevice, type ResolvedAccept, type ResolvedDevice } from '../devices/resolve';
import { resolveNum, type Conductor, type ConnectorSpec, type DeviceDefinition, type InternalLink, type PowerSystem, type TerminalDef } from '../devices/types';
import { computeBus, effectiveParams, fedUnitLoad, type BusLayout } from '../model/bus';
import type { Diagram, DiagramDevice, DiagramWire } from '../model/diagram';
import { wireName } from './wireName';

export type Severity = 'error' | 'warning' | 'info';

export interface CheckIssue {
  /** 同じ指摘を識別するキー */
  key: string;
  severity: Severity;
  /** ルールの種類 */
  rule: string;
  message: string;
  devices: string[];
  wires: string[];
  /** 推定の値を含む機器定義が関わる指摘 */
  estimated?: boolean;
  /** 電線の属性を変えれば直る指摘の、直し方（wires の電線に当てる。画面の「直す」と、引いた電線の自動の色・太さに使う） */
  fix?: WireFix;
  /** 「動きの期待」（settings.expect）の指摘の、期待と操作の番号（0 から。書いた行に戻すのに使う） */
  expect?: { case: number; step: number };
}

/** 電線の属性の直し方 */
export interface WireFix {
  /** ボタンに出す文（例: 「青にする」） */
  label: string;
  color?: string;
  sizeSq?: number;
}

export type IssueInput = Omit<CheckIssue, 'key'> & { key?: string };
export type Push = (issue: IssueInput) => void;
export type DefLookup = (type: string) => DeviceDefinition | undefined;

export const CONDUCTOR_NAMES: Record<Conductor, string> = {
  R: 'R相',
  S: 'S相',
  T: 'T相',
  L: 'L（電圧側）',
  N: 'N（中性線）',
  '+': '+（プラス）',
  '-': '-（マイナス）',
  PE: '接地(PE)',
};

export const key = (device: string, terminal: string) => `${device}:${terminal}`;

export class UnionFind {
  private parent = new Map<string, string>();
  find(a: string): string {
    let p = this.parent.get(a) ?? a;
    if (p !== a) {
      p = this.find(p);
      this.parent.set(a, p);
    }
    return p;
  }
  union(a: string, b: string) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

export interface DeviceInfo {
  /** params は装着で決まる値を加えたもの */
  device: DiagramDevice;
  def: DeviceDefinition;
  r: ResolvedDevice;
}

export interface TerminalInfo {
  key: string;
  device: DiagramDevice;
  def: DeviceDefinition;
  terminal: TerminalDef;
  accepts: ResolvedAccept[];
}

export interface Supply {
  system: PowerSystem;
  voltage: number;
  conductor: Conductor;
  device: string;
  /** 電源出力の端子キー */
  terminal: string;
  kind: 'power' | 'ossd' | 'test';
  /** 一次側と絶縁された電源出力（片側接地してよい。SupplySpec.isolated） */
  isolated: boolean;
}

/**
 * グループの電源状態。bonded は、絶縁された電源の片側の導体が接地(PE)につながった（片側接地した）グループで、
 * 接地につながっている電源出力（PE を除く）。supply はその先頭（接地端子は地絡とせず、受電端子は bonded のどれかに合えばよい）
 */
export type Potential = { kind: 'none' } | { kind: 'ok'; supply: Supply; bonded?: Supply[] } | { kind: 'conflict' };

/** 開閉する内部経路 */
export interface SwitchLink {
  device: string;
  link: InternalLink;
  a: string;
  b: string;
}

export interface Model {
  diagram: Diagram;
  devices: Map<string, DeviceInfo>;
  terminals: Map<string, TerminalInfo>;
  /** 端子どうしをつなぐ電線（ケーブル・エアのチューブを除く） */
  wires: DiagramWire[];
  /** エアのポートどうしをつなぐチューブ */
  tubes: DiagramWire[];
  /** ポートの端子キー → つないだチューブ */
  tubesAt: Map<string, DiagramWire[]>;
  /** ケーブルで導通するピンの組 */
  cablePairs: [string, string][];
  /** ケーブルでつないだコネクタの端子 */
  cabled: Set<string>;
  wiresAt: Map<string, DiagramWire[]>;
  /** 常時導通の内部経路（端子キーの組。リンクによる導通も含む） */
  fixedLinks: [string, string][];
  /** 同じ名前のリンクによる導通（端子キーの組） */
  labelLinks: [string, string][];
  switchLinks: SwitchLink[];
  fixed: UnionFind;
  all: UnionFind;
  /** fixed のグループ → 端子キー */
  fixedMembers: Map<string, string[]>;
  /** all のグループ → 端子キー */
  allMembers: Map<string, string[]>;
  /** 電源出力のある端子 */
  supplies: Map<string, Supply>;
  /** all の電位 */
  potentialOf(k: string): Potential;
  bus: BusLayout;
}

/**
 * 名前の並びを短く書く。末尾の数字が続くもの（R002・R003・R004）は「R002〜R004」にまとめる。並びは、名前の順
 */
export function runsOf(names: string[]): string[] {
  const sorted = [...names].sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
  const out: string[] = [];
  let run: string[] = [];
  // 3 個以上続いたら「〜」でまとめる（2 個は、そのまま並べる）
  const flush = () => {
    if (run.length >= 3) out.push(`${run[0]}〜${run[run.length - 1]}`);
    else out.push(...run);
    run = [];
  };
  const next = (a: string, b: string) => {
    const ma = /^(.*?)(\d+)$/.exec(a);
    const mb = /^(.*?)(\d+)$/.exec(b);
    return !!ma && !!mb && ma[1] === mb[1] && ma[2].length === mb[2].length && Number(mb[2]) === Number(ma[2]) + 1;
  };
  for (const n of sorted) {
    if (run.length && !next(run[run.length - 1], n)) flush();
    run.push(n);
  }
  flush();
  return out;
}

/** 通信方式の表示名（チェック結果に出す） */
const PROTOCOL_NAMES: Record<string, string> = {
  ethernet: 'Ethernet',
  'ethernet-ip': 'EtherNet/IP',
  ethercat: 'EtherCAT',
  profinet: 'PROFINET',
  'cc-link-ie-field': 'CC-Link IE Field',
  'cc-link-ie-field-basic': 'CC-Link IE Field Basic',
  'mechatrolink-iii': 'MECHATROLINK-III',
  'modbus-tcp': 'Modbus/TCP',
  slmp: 'SLMP',
  'rs-232c': 'RS-232C',
  'rs-485': 'RS-485',
  usb: 'USB',
  devicenet: 'DeviceNet',
  'cc-link': 'CC-Link',
  'cc-link-ie-control': 'CC-Link IE Control',
  'rs-422': 'RS-422',
  'io-link': 'IO-Link',
};
export const protocolNames = (ps: string[]) => ps.map((p) => PROTOCOL_NAMES[p] ?? p).join('・');

/** ケーブルの変換ケーブルの種類（電線の cable、なければどちらかのコネクタの defaultCable。両端の種類に合うものだけ） */
export function cableSpecOf(w: DiagramWire, a: ConnectorSpec, b: ConnectorSpec): CableSpec | undefined {
  const ok = cableSpecsFor(a.kind, b.kind);
  return [w.cable, a.defaultCable, b.defaultCable].map((id) => ok.find((c) => c.id === id)).find(Boolean);
}

export function supplyLabel(s: Supply): string {
  if (s.conductor === 'PE') return CONDUCTOR_NAMES.PE;
  return `${s.system}${s.voltage}V ${CONDUCTOR_NAMES[s.conductor]}`;
}

/** 端子の表示名（機器名.印字） */
export function terminalName(m: Model, k: string): string {
  const info = m.terminals.get(k);
  if (!info) return k;
  return `${info.device.id}.${info.terminal.label ?? info.terminal.id}`;
}

export type Classified =
  | { kind: 'none' }
  | { kind: 'ok'; supply: Supply; parallel: string[]; bonded?: Supply[] }
  | { kind: 'conflict'; rule: string; message: string; devices: string[] };

/** 同じグループにある電源出力の組み合わせから、電位と短絡などの矛盾を判定する */
export function classifySupplies(supplies: Supply[], name: (k: string) => string): Classified {
  if (supplies.length === 0) return { kind: 'none' };
  const devices = [...new Set(supplies.map((s) => s.device))];
  const conflict = (rule: string, message: string): Classified => ({ kind: 'conflict', rule, message, devices });
  const first = supplies[0];
  const hasPE = supplies.some((s) => s.conductor === 'PE');
  const nonPE = supplies.filter((s) => s.conductor !== 'PE');
  const safety = supplies.filter((s) => s.kind !== 'power');
  if (hasPE && nonPE.length) return classifyGrounded(nonPE, conflict);
  if (supplies.some((s) => s.system !== first.system)) return conflict('mixed-system', '混触: 交流(AC)と直流(DC)の電源がつながっています');
  if (supplies.some((s) => s.conductor !== first.conductor)) {
    if (safety.length) {
      const other = supplies.find((s) => s.conductor !== safety[0].conductor)!;
      return conflict('ossd-short', `短絡: ${kindName(safety[0])} ${name(safety[0].terminal)} が ${supplyLabel(other)} とつながっています`);
    }
    const names = [...new Set(supplies.map((s) => CONDUCTOR_NAMES[s.conductor]))].join(' と ');
    return conflict('short-circuit', `短絡: ${names} がつながっています`);
  }
  if (supplies.some((s) => s.voltage !== first.voltage) && !hasPE) {
    return conflict('voltage-conflict', `電圧の異なる電源（${[...new Set(supplies.map((s) => s.voltage + 'V'))].join('/')}）がつながっています`);
  }
  // 同じ極・電圧でも、安全出力・テスト出力は他の出力とつながってはいけない
  const distinctTerminals = new Set(supplies.map((s) => s.terminal));
  if (safety.length && distinctTerminals.size > 1) {
    const others = supplies.filter((s) => s.terminal !== safety[0].terminal);
    const o = others[0];
    if (safety.every((s) => s.kind === 'test') && others.every((s) => s.kind === 'test')) {
      return conflict(
        'safety-channel-cross',
        `テスト出力 ${name(safety[0].terminal)} と ${name(o.terminal)} がつながっています（チャンネル間の短絡。接点を共用していないか確認してください）`,
      );
    }
    const msg =
      o.kind === 'power'
        ? `${kindName(safety[0])} ${name(safety[0].terminal)} が電源（${o.device}）の ${supplyLabel(o)} に直結されています`
        : `${kindName(safety[0])} ${name(safety[0].terminal)} と ${kindName(o)} ${name(o.terminal)} がつながっています`;
    return conflict('ossd-short', `短絡: ${msg}`);
  }
  const powerDevices = [...new Set(supplies.filter((s) => s.conductor !== 'PE').map((s) => s.device))];
  return { kind: 'ok', supply: first, parallel: hasPE ? [] : powerDevices.length > 1 ? powerDevices : [] };
}

/**
 * 接地(PE)と電源出力がつながったグループ。絶縁された電源（isolated）の片側の導体だけなら片側接地（機能接地）として電位を持ち、
 * 絶縁されていない電源（商用電源の R・S・T・L・N など）・安全出力・テスト出力が含まれれば地絡、
 * 同じ電源の別の導体（+ と -、0 と 100 など）が接地を通してつながれば短絡とする
 */
function classifyGrounded(nonPE: Supply[], conflict: (rule: string, message: string) => Classified): Classified {
  const live = nonPE.find((s) => !s.isolated || s.kind !== 'power');
  if (live) return conflict('ground-fault', `地絡: 接地(PE)と ${supplyLabel(live)} がつながっています`);
  const byDevice = new Map<string, Supply[]>();
  for (const s of nonPE) byDevice.set(s.device, [...(byDevice.get(s.device) ?? []), s]);
  for (const [device, list] of byDevice) {
    const kinds = [...new Map(list.map((s) => [`${s.conductor}:${s.voltage}`, s])).values()];
    if (kinds.length > 1) {
      return conflict('short-circuit', `短絡: ${device} の ${kinds.map(supplyLabel).join(' と ')} が接地(PE)を通してつながっています（片側接地は 1 つの導体だけにします）`);
    }
  }
  // 電位の代表は DC の導体を先にする（PLC の入力のコモンの極性などは DC の 0V で判定する）
  return { kind: 'ok', supply: nonPE.find((s) => s.system === 'DC') ?? nonPE[0], parallel: [], bonded: nonPE };
}

function kindName(s: Supply): string {
  return s.kind === 'ossd' ? '安全出力（OSSD）' : s.kind === 'test' ? 'テスト出力' : '電源出力';
}

function groupMembers(uf: UnionFind, keys: Iterable<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const k of keys) {
    const g = uf.find(k);
    const list = out.get(g);
    if (list) list.push(k);
    else out.set(g, [k]);
  }
  return out;
}

/** 図面から検査用のモデルを組み立てる。未知の機器・端子、コネクタの不一致などはここで指摘する */
export function buildModel(diagram: Diagram, lookup: DefLookup, push: Push): Model {
  const bus = computeBus(diagram.devices, lookup);
  const terminals = new Map<string, TerminalInfo>();
  const devices = new Map<string, DeviceInfo>();
  for (const raw of diagram.devices) {
    const def = lookup(raw.type);
    if (!def) {
      push({ severity: 'error', rule: 'unknown-device', message: `${raw.id}: 機器種別 "${raw.type}" が見つかりません`, devices: [raw.id], wires: [] });
      continue;
    }
    const params = effectiveParams(raw, bus);
    const device = { ...raw, ...(params ? { params } : {}) };
    const r = resolveDevice(def, params);
    devices.set(device.id, { device, def, r });
    for (const t of r.terminals) {
      const k = key(device.id, t.id);
      terminals.set(k, { key: k, device, def, terminal: t, accepts: r.accepts.get(t.id) ?? [] });
    }
    // コネクタのピンも端子として扱う（画面上には表示しない）
    for (const p of r.pins) {
      const k = key(device.id, p.id);
      terminals.set(k, { key: k, device, def, terminal: { ...p, x: 0, y: 0, side: 'top' }, accepts: r.accepts.get(p.id) ?? [] });
    }
  }

  const wires: DiagramWire[] = [];
  const tubes: DiagramWire[] = [];
  const cablePairs: [string, string][] = [];
  /** ケーブルでつないだコネクタの組（通信ポートも含む） */
  const cables: { a: string; b: string; wire: string }[] = [];
  for (const w of diagram.wires) {
    const bad = [w.from, w.to].filter((r) => !terminals.has(key(r.device, r.terminal)));
    if (bad.length) {
      push({
        severity: 'error',
        rule: 'unknown-terminal',
        message: `電線 ${wireName(w)}: 接続先 ${bad.map((r) => `${r.device}.${r.terminal}`).join(', ')} が存在しません`,
        devices: bad.map((r) => r.device).filter((d) => devices.has(d)),
        wires: [w.id],
      });
      continue;
    }
    if (w.from.device === w.to.device && w.from.terminal === w.to.terminal) continue;
    // エアのポートどうしはチューブ。エアのポートと電気の端子はつなげない
    const airA = terminals.get(key(w.from.device, w.from.terminal))!.terminal.role === 'air';
    const airB = terminals.get(key(w.to.device, w.to.terminal))!.terminal.role === 'air';
    if (airA && airB) {
      tubes.push(w);
      continue;
    }
    if (airA || airB) {
      const [air, elec] = airA ? [w.from, w.to] : [w.to, w.from];
      push({
        severity: 'error',
        rule: 'air-electric-mismatch',
        message: `電線 ${wireName(w)}: エアのポート ${air.device}.${air.terminal} と電気の端子 ${elec.device}.${elec.terminal} がつながっています`,
        devices: [w.from.device, w.to.device],
        wires: [w.id],
      });
      continue;
    }
    const a = terminals.get(key(w.from.device, w.from.terminal))!.terminal.connector;
    const b = terminals.get(key(w.to.device, w.to.terminal))!.terminal.connector;
    if (a || b) {
      if (a && b && connectorsMate(a, b)) {
        cables.push({ a: key(w.from.device, w.from.terminal), b: key(w.to.device, w.to.terminal), wire: w.id });
        // ケーブル: ふつうは両端の同じ番号のピンどうしが導通する。変換ケーブルの種類（電線の cable、なければコネクタの defaultCable）があれば、その対応で
        const spec = cableSpecOf(w, a, b);
        for (let i = 1; i <= a.pins; i++) {
          const j = cablePin(spec, a.kind, b.kind, i, b.pins);
          if (j !== undefined) cablePairs.push([key(w.from.device, `${w.from.terminal}#${i}`), key(w.to.device, `${w.to.terminal}#${j}`)]);
        }
        if (a.protocols?.length && b.protocols?.length && !a.protocols.some((p) => b.protocols!.includes(p))) {
          push({
            severity: 'warning',
            rule: 'protocol-mismatch',
            message: `ケーブル ${wireName(w)}: ${w.from.device}.${w.from.terminal}（${protocolNames(a.protocols)}）と ${w.to.device}.${w.to.terminal}（${protocolNames(b.protocols)}）に共通の通信方式がありません`,
            devices: [w.from.device, w.to.device],
            wires: [w.id],
          });
        }
      } else {
        push({
          severity: 'error',
          rule: 'connector-mismatch',
          message:
            a && b
              ? `ケーブル ${wireName(w)}: コネクタの種類が違います（${a.kind} と ${b.kind}）`
              : `電線 ${wireName(w)}: コネクタ（${(a ?? b)!.kind}）には同じ種類のコネクタからケーブルでつなぎます`,
          devices: [w.from.device, w.to.device],
          wires: [w.id],
        });
      }
      continue;
    }
    wires.push(w);
  }

  const wiresAt = new Map<string, DiagramWire[]>();
  for (const w of wires) {
    for (const r of [w.from, w.to]) {
      const k = key(r.device, r.terminal);
      wiresAt.set(k, [...(wiresAt.get(k) ?? []), w]);
    }
  }

  const tubesAt = new Map<string, DiagramWire[]>();
  for (const w of tubes) {
    for (const r of [w.from, w.to]) {
      const k = key(r.device, r.terminal);
      tubesAt.set(k, [...(tubesAt.get(k) ?? []), w]);
    }
  }

  const fixedLinks: [string, string][] = [];
  const switchLinks: SwitchLink[] = [];
  for (const { device, r } of devices.values()) {
    for (const l of r.links) {
      const a = key(device.id, l.from);
      const b = key(device.id, l.to);
      if (l.switch) switchLinks.push({ device: device.id, link: l, a, b });
      else fixedLinks.push([a, b]);
    }
  }

  // 装着（バス）でつながる電路: 親と装着したユニットの、同じ busNet の端子どうしを常時導通とみなす
  for (const g of bus.groups.values()) {
    const nets = new Map<string, string[]>();
    for (const d of [g.host, ...g.members]) {
      const info = devices.get(d.id);
      if (!info) continue;
      for (const t of [...info.r.terminals, ...info.r.pins]) {
        if (t.busNet) nets.set(t.busNet, [...(nets.get(t.busNet) ?? []), key(d.id, t.id)]);
      }
    }
    for (const keys of nets.values()) for (let i = 1; i < keys.length; i++) fixedLinks.push([keys[0], keys[i]]);
  }

  // リンク: 名前が同じリンクの端子どうしを常時導通とみなす（リンクの種類ごとに別の名前の空間）
  const cabled = new Set(cables.flatMap((c) => [c.a, c.b]));
  const linkNets = new Map<string, { name: string; kind: string; keys: string[] }>();
  const labelLinks: [string, string][] = [];
  for (const { device, def, r } of devices.values()) {
    if (!def.netLabel) continue;
    const name = String(r.params[def.netLabel.param] ?? '').trim();
    const k = key(device.id, def.netLabel.terminal);
    if (!name) {
      push({ severity: 'warning', rule: 'link-unnamed', message: `${device.id}: ${def.name}に名前がありません（同じ名前の${def.name}どうしがつながります）`, devices: [device.id], wires: [] });
      continue;
    }
    const net = linkNets.get(`${def.type}|${name}`) ?? { name, kind: def.name, keys: [] };
    net.keys.push(k);
    linkNets.set(`${def.type}|${name}`, net);
    if (!wiresAt.has(k) && !cabled.has(k) && !tubesAt.has(k)) {
      const port = r.terminal(def.netLabel.terminal);
      const what = port?.connector ? 'ケーブル' : port?.role === 'air' ? 'チューブ' : '電線';
      push({ severity: 'warning', rule: 'link-unwired', message: `${device.id}: ${def.name}「${name}」に${what}がつながっていません`, devices: [device.id], wires: [] });
    }
  }
  // 相手のないリンク（名前が 1 か所だけ）。警告にするか注意にまとめるかは、電路ができてから決める（下）
  const lone: { id: string; name: string; kind: string; key: string }[] = [];
  for (const { name, kind, keys: ks } of linkNets.values()) {
    if (ks.length === 1) lone.push({ id: ks[0].split(':')[0], name, kind, key: ks[0] });
    // 通信ポートのネットワーク: 同じ名前のリンクにケーブルでつないだポートどうしの通信方式を確かめる
    const ports = ks.flatMap((lk) =>
      cables
        .filter((c) => c.a === lk || c.b === lk)
        .map((c) => (c.a === lk ? c.b : c.a))
        .map((pk) => ({ key: pk, protocols: terminals.get(pk)?.terminal.connector?.protocols ?? [] }))
        .filter((p) => p.protocols.length && !ks.includes(p.key)),
    );
    for (let i = 0; i < ports.length; i++) {
      const bad = ports.slice(i + 1).find((q) => !q.protocols.some((x) => ports[i].protocols.includes(x)));
      if (!bad) continue;
      const [a, b] = [ports[i], bad];
      push({
        severity: 'warning',
        rule: 'protocol-mismatch',
        message: `${kind}「${name}」: ${a.key.replace(':', '.')}（${protocolNames(a.protocols)}）と ${b.key.replace(':', '.')}（${protocolNames(b.protocols)}）に共通の通信方式がありません`,
        devices: [a.key.split(':')[0], b.key.split(':')[0]],
        wires: [],
        key: `protocol-network:${name}:${a.key}:${b.key}`,
      });
      break;
    }
    for (let i = 1; i < ks.length; i++) {
      fixedLinks.push([ks[0], ks[i]]);
      labelLinks.push([ks[0], ks[i]]);
    }
  }

  const fixed = new UnionFind();
  for (const w of wires) fixed.union(key(w.from.device, w.from.terminal), key(w.to.device, w.to.terminal));
  for (const [a, b] of cablePairs) fixed.union(a, b);
  for (const [a, b] of fixedLinks) fixed.union(a, b);
  const all = new UnionFind();
  for (const k of terminals.keys()) all.union(k, fixed.find(k));
  for (const s of switchLinks) all.union(s.a, s.b);

  const supplies = new Map<string, Supply>();
  for (const [k, info] of terminals) {
    const t = info.terminal;
    if (t.role !== 'supply' || !t.supply) continue;
    supplies.set(k, {
      system: t.supply.system,
      voltage: resolveNum(t.supply.voltage, info.def, info.device.params) ?? 0,
      conductor: t.supply.conductor,
      device: info.device.id,
      terminal: k,
      kind: t.supply.kind ?? 'power',
      isolated: !!t.supply.isolated,
    });
  }

  const fixedMembers = groupMembers(fixed, terminals.keys());
  const allMembers = groupMembers(all, terminals.keys());

  // 相手のないリンク: つないだ先が「出す側」なら、予備として注意 1 件にまとめる。出す側とは、電源が来ている線（ほかの回路へ渡す取り出し口）と、
  // 端子台・PLC の入出力点だけにつないだもの（予備の入出力）。それ以外（つながる相手を待つ負荷・センサーなどが先にある）は、
  // 名前の書き違いのおそれがあるので 1 件ずつ警告する
  // 電源が来ているかは、常時導通と、開閉する接点（接触器の主接点・リレーの接点など）を閉じた電路でたどる。
  // 信号の端子（センサー・PLC の出力のトランジスタなど）は通らない（NPN 出力の先を「0V の取り出し口」とはみなさない）
  let powered: { uf: UnionFind; members: Map<string, string[]> } | undefined;
  const poweredGroups = () => {
    if (powered) return powered;
    const uf = new UnionFind();
    for (const k of terminals.keys()) uf.union(k, fixed.find(k));
    const isSignal = (k: string) => terminals.get(k)?.terminal.role === 'signal';
    for (const s of switchLinks) if (!isSignal(s.a) && !isSignal(s.b)) uf.union(s.a, s.b);
    powered = { uf, members: groupMembers(uf, terminals.keys()) };
    return powered;
  };
  const isSpare = (k: string) => {
    const { uf, members: groups } = poweredGroups();
    const members = (groups.get(uf.find(k)) ?? []).filter((x) => x !== k);
    if (members.some((x) => supplies.get(x)?.kind === 'power')) return true;
    return (
      members.length > 0 &&
      members.every((x) => {
        const info = terminals.get(x);
        return !!info && (info.terminal.role === 'pass' || info.def.category === 'plc');
      })
    );
  };
  const spares = lone.filter((l) => isSpare(l.key));
  for (const l of lone) {
    if (spares.includes(l)) continue;
    push({
      severity: 'warning',
      rule: 'link-alone',
      message: `${l.id}: ${l.kind}「${l.name}」の相手がありません（同じ名前の${l.kind}を、つなぐ相手の端子にも付けます。画面では、端子から電線を引いて何もないところで離すと選べます。配線言語では、相手の側にも <${l.name}> と書きます）`,
      devices: [l.id],
      wires: [],
    });
  }
  if (spares.length) {
    push({
      severity: 'info',
      rule: 'link-alone',
      message: `相手のないリンク ${spares.length} 個: ${runsOf(spares.map((l) => l.name)).join('、')}（電源の取り出し口や、予備の入出力なら、このままでかまいません。つなぐときは、相手の端子にも同じ名前のリンクを付けます）`,
      devices: spares.map((l) => l.id),
      wires: [],
      key: 'link-alone:spare',
    });
  }
  const name = (k: string) => terminalName(model, k);
  const potentials = new Map<string, Potential>();
  /**
   * 接点・出力をすべて閉じると電源どうしがつながる範囲（正逆転・スターデルタの主回路など。同時には閉じない接点で、相が入れ替わる）の電位。
   * 常時導通のまとまりから、閉じる接点の数がいちばん少なく届く電源で決める（電磁接触器の一次側は、接点を通らずに届く相。
   * 二次側は、接点 1 つで届く相）。同じ近さで別々の電源に届くところ（相を入れ替えた先など）は、決められないので conflict のまま
   */
  const nearest = new Map<string, Potential>();
  let switchNext: Map<string, string[]> | undefined;
  const nearestPotential = (k: string): Potential => {
    const start = fixed.find(k);
    const hit = nearest.get(start);
    if (hit) return hit;
    if (!switchNext) {
      switchNext = new Map();
      for (const s of switchLinks) {
        const [a, b] = [fixed.find(s.a), fixed.find(s.b)];
        if (a === b) continue;
        switchNext.set(a, [...(switchNext.get(a) ?? []), b]);
        switchNext.set(b, [...(switchNext.get(b) ?? []), a]);
      }
    }
    let p: Potential = { kind: 'conflict' };
    const seen = new Set([start]);
    let level = [start];
    while (level.length) {
      const found = level.flatMap((n) => (fixedMembers.get(n) ?? []).flatMap((x) => supplies.get(x) ?? []));
      if (found.length) {
        const c = classifySupplies(found, name);
        if (c.kind === 'ok') p = { kind: 'ok', supply: c.supply, ...(c.bonded ? { bonded: c.bonded } : {}) };
        break;
      }
      const next: string[] = [];
      for (const n of level) for (const x of switchNext.get(n) ?? []) if (!seen.has(x)) (seen.add(x), next.push(x));
      level = next;
    }
    nearest.set(start, p);
    return p;
  };
  const model: Model = {
    diagram,
    devices,
    terminals,
    wires,
    tubes,
    tubesAt,
    cablePairs,
    cabled,
    wiresAt,
    fixedLinks,
    labelLinks,
    switchLinks,
    fixed,
    all,
    fixedMembers,
    allMembers,
    supplies,
    potentialOf: (k) => {
      const g = all.find(k);
      let p = potentials.get(g);
      if (!p) {
        const c = classifySupplies((allMembers.get(g) ?? []).flatMap((m) => supplies.get(m) ?? []), name);
        p = c.kind === 'ok' ? { kind: 'ok', supply: c.supply, ...(c.bonded ? { bonded: c.bonded } : {}) } : c;
        potentials.set(g, p.kind === 'conflict' ? { kind: 'conflict' } : p);
      }
      return p.kind === 'conflict' ? nearestPotential(k) : p;
    },
    bus,
  };
  return model;
}

/**
 * 機器の消費電流[A]（loadCurrent）。親の電源端子から内部電源を供給する機器（bus.feeds）は、装着したユニットの消費を加える。
 * loadCurrent も装着したユニットの消費もなければ undefined
 */
export function loadCurrentOf(m: Model, d: DeviceInfo): number | undefined {
  const own = resolveNum(d.def.loadCurrent, d.def, d.device.params);
  const units = fedUnitLoad(m.bus, d.device.id, d.def);
  if (own === undefined && units <= 0) return undefined;
  return Math.round(((own ?? 0) + units) * 10000) / 10000;
}

/**
 * 端子の集まり（同電位グループなど）にある受電端子（role: 'input'）から、機器ごとの消費電流を求める（exclude の機器は除く）。
 * 端子に loadCurrent を書いた端子（電磁ブレーキのコイルなど別の回路）はその値を、ほかの受電端子は機器の消費電流（loadCurrentOf）を
 * 機器ごとに 1 回だけ数える。消費電流が 0 の機器は除く
 */
export function inputLoads(m: Model, keys: Iterable<string>, exclude?: string): { id: string; current: number }[] {
  const main = new Set<string>();
  const own = new Map<string, number>();
  for (const k of keys) {
    const info = m.terminals.get(k);
    if (!info || info.device.id === exclude || info.terminal.role !== 'input') continue;
    const t = info.terminal.loadCurrent;
    if (t !== undefined) own.set(info.device.id, Math.max(own.get(info.device.id) ?? 0, t));
    else main.add(info.device.id);
  }
  const out: { id: string; current: number }[] = [];
  for (const id of new Set([...main, ...own.keys()])) {
    const current = (main.has(id) ? (loadCurrentOf(m, m.devices.get(id)!) ?? 0) : 0) + (own.get(id) ?? 0);
    if (current > 0) out.push({ id, current: Math.round(current * 10000) / 10000 });
  }
  return out;
}

/** fixed のグループに電線が 1 本でもつながっているか */
export function netIsWired(m: Model, k: string): boolean {
  return (m.fixedMembers.get(m.fixed.find(k)) ?? []).some((x) => m.wiresAt.has(x));
}

/** 電線（または fixed グループ内の電線）の ID 一覧 */
export function wiresOfNet(m: Model, k: string): string[] {
  const ids = new Set<string>();
  for (const x of m.fixedMembers.get(m.fixed.find(k)) ?? []) for (const w of m.wiresAt.get(x) ?? []) ids.add(w.id);
  return [...ids];
}
