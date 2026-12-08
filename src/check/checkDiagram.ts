/**
 * 配線の電気的なルールチェック。
 *
 * 考え方:
 * - 電線・ケーブル・機器内部の導通経路（links）でつながった端子の集まりを「同電位グループ」とし、
 *   グループ内の電源出力（supply）から、そのグループの電源種別・相を決める（model.ts）。
 *   電源が届くか・電圧が合うかは、接点と出力をすべて閉じた状態（動作中）で確認する。
 * - 短絡は、常時の状態に加え、通常時と、機器を 1 台ずつ動作させた状態でも確認する（states.ts）。
 * - 電源から links の向きに沿ってたどり、保護機器（protects）を通過した先の「保護電流」を求め、
 *   電線の許容電流や負荷電流と比較する。
 * - 信号の種類の相性（signals.ts）と、安全回路のルール（safety.ts）も確認する。
 */
import { checkPneumatic } from './pneumatic';
import { allowableCurrent, CIRCUIT_COLOR_RULES, getWireColor, minSizeFor, type CircuitKind } from '../data/wires';
import type { Diagram } from '../model/diagram';
import { fedUnitLoad } from '../model/bus';
import { hasEstimates } from '../devices/estimates';
import { terminationName } from '../data/terminations';
import { paramLabel, paramOptions, resolveNum, unavailableParams, type Conductor, type PowerSystem } from '../devices/types';
import {
  buildModel,
  classifySupplies,
  CONDUCTOR_NAMES,
  inputLoads,
  key,
  loadCurrentOf,
  protocolNames,
  supplyLabel,
  terminalName,
  type CheckIssue,
  type DefLookup,
  type IssueInput,
  type Model,
  type Push,
  type Severity,
} from './model';
import { checkBreakerCapacity, computeProtection, protectionRating, protectionSourceOf } from './protection';
import { checkBehaviour } from './behaviour';
import { checkExpect } from './expect';
import { checkLoadLogic, loadLogic, windingsOf } from './logic';
import { checkMotorControl } from './motorControl';
import { checkSafety } from './safety';
import { checkSignals } from './signals';
import { checkInterlocks, checkSwitchStates } from './states';
import { checkIoWireNo, checkUnwiredDevices, checkWireNoMismatch } from './wiring';
import { SHARE_FACTOR, windingShares } from './windingShare';
import { wireName } from './wireName';

export type { CheckIssue, Severity } from './model';

const DEFAULT_CONDUCTORS: Record<PowerSystem, Conductor[]> = {
  AC: ['R', 'S', 'T', 'L', 'N'],
  DC: ['+', '-'],
};

export function checkDiagram(diagram: Diagram, lookup: DefLookup): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const seen = new Set<string>();
  const push: Push = (issue: IssueInput) => {
    const k = issue.key ?? `${issue.rule}:${issue.devices.join(',')}:${issue.wires.join(',')}`;
    if (seen.has(k)) return;
    seen.add(k);
    issues.push({ ...issue, key: k });
  };

  const m = buildModel(diagram, lookup, push);

  for (const p of m.bus.problems) push({ ...p, wires: [], key: `${p.rule}:${p.devices.join(',')}` });

  checkUnconnected(m, push);
  checkCrowdedTerminals(m, push);
  checkParams(m, push);
  checkPortProtocols(m, push);
  const conflictRoots = checkSupplyConflicts(m, push);
  checkInputs(m, push);
  checkDistinctGroups(m, push);
  checkSwitchStates(m, push, conflictRoots);
  checkInterlocks(m, push, conflictRoots);
  const protection = computeProtection(m);
  checkWireCurrents(m, push, protection);
  checkWireTerminals(m, push, protection);
  checkLoadProtection(m, push, protection);
  checkBreakerCapacity(m, push, protection);
  checkOutputCurrents(m, push);
  checkContactCurrents(m, push);
  checkSwitchedSystem(m, push);
  checkSupplyCapacity(m, push);
  checkSignals(m, push);
  const safetyDriven = checkSafety(m, push);
  // 動きの読み返し（負荷ごとの、電圧のかかる条件）。操作回路のチェックの文と、条件から分かる注意に使う
  const logic = loadLogic(m);
  checkMotorControl(m, push, safetyDriven, logic);
  // サーマルリレーの整定が合わないと言った電動機には、同じ原因の overload（上流の保護電流を超える）を重ねない
  // （6 本出しの電動機の overload は、超えている保護機器を名指しする。それが、整定が合わないと言ったサーマルリレーそのもののときも重ねない）
  const settings = issues.filter((i) => i.rule === 'overload-setting');
  const mismatched = new Set(settings.flatMap((i) => i.devices));
  const sameCause = (i: CheckIssue) =>
    (i.devices.length === 1 && i.key === `overload:${i.devices[0]}` && mismatched.has(i.devices[0])) ||
    (i.devices.length === 2 && settings.some((x) => x.devices[0] === i.devices[1] && x.devices[1] === i.devices[0]));
  for (let i = issues.length - 1; i >= 0; i--) if (issues[i].rule === 'overload' && sameCause(issues[i])) issues.splice(i, 1);
  checkLoadLogic(m, push, logic);
  // 同時に入ると短絡する組（interlock-missing）には、片側だけの b 接点の注意を重ねない
  const unlocked = issues.filter((i) => i.rule === 'interlock-missing');
  for (let i = issues.length - 1; i >= 0; i--) if (issues[i].rule === 'one-sided-nc' && unlocked.some((u) => issues[i].devices.every((d) => u.devices.includes(d)))) issues.splice(i, 1);
  // 押しボタンなどを自動で操作して、危ない動き（非常停止を戻しただけで動く、入り切りを繰り返す、など）を探す
  checkBehaviour(m, push, logic, safetyDriven, issues);
  // 図面に書いた「動きの期待」（この操作をしたら、これに電圧がかかる）を、同じように動かして確かめる
  checkExpect(m, push, diagram.settings?.expect, logic);
  checkWireColors(m, push);
  checkWireNumbers(m, push);
  checkWireNoMismatch(m, push);
  checkIoWireNo(m, push, lookup);
  checkPneumatic(m, push);
  checkUnwiredDevices(m, push, issues);

  // 推定の値を含む機器定義が関わる指摘に印を付ける（電線だけの指摘は、両端の機器で判断する）
  const wireEnds = new Map(diagram.wires.map((w) => [w.id, [w.from.device, w.to.device]]));
  const estimated = (id: string) => {
    const info = m.devices.get(id);
    return !!info && hasEstimates(info.def);
  };
  for (const i of issues) {
    // 動きの期待（expect-…）は、機器の仕様ではなく動きの話なので、印を付けない。
    // 電線をつないでいない（未接続）という指摘も、機器の値によらないので付けない
    if (i.rule.startsWith('expect-') || i.rule === 'unconnected' || i.rule === 'device-unwired') continue;
    const ids = [...i.devices, ...i.wires.flatMap((w) => wireEnds.get(w) ?? [])];
    if (ids.some(estimated)) i.estimated = true;
  }

  const order: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  return issues.sort((a, b) => order[a.severity] - order[b.severity]);
}

/** ほかのパラメータの値では選べない値になっているパラメータ（JSON を手で書いた・AI が書いた場合など） */
function checkParams(m: Model, push: Push) {
  for (const { device, def } of m.devices.values()) {
    for (const { param, value } of unavailableParams(def, device.params)) {
      const choices = paramOptions(def, param, device.params).map((o) => o.label ?? String(o.value));
      push({
        severity: 'warning',
        rule: 'param-unavailable',
        message: `${device.id}: ${param.label}「${paramLabel(def, param.key, value)}」は、ほかのパラメータの値では選べません（選べるのは ${choices.join('、')}）`,
        devices: [device.id],
        wires: [],
        key: `param-unavailable:${device.id}:${param.key}`,
      });
    }
  }
}

/**
 * ネジ端子でつなぐ通信（DeviceNet・CC-Link など）: 電線・端子台でつながった通信線の端子どうしで、機器のポートの通信方式に共通のものがあるか。
 * 同じポート（機器・port）の組は 1 回だけ指摘する
 */
function checkPortProtocols(m: Model, push: Push) {
  for (const members of m.fixedMembers.values()) {
    const ports = new Map<string, { device: string; port: string; protocols: string[]; label: string }>();
    for (const k of members) {
      const info = m.terminals.get(k);
      const t = info?.terminal;
      if (!info || !t?.port || !t.protocols?.length) continue;
      const pk = `${info.device.id}:${t.port}`;
      if (!ports.has(pk)) ports.set(pk, { device: info.device.id, port: t.port, protocols: t.protocols, label: t.label ?? t.id });
    }
    const list = [...ports.entries()];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [ka, a] = list[i];
        const [kb, b] = list[j];
        if (a.device === b.device || a.protocols.some((p) => b.protocols.includes(p))) continue;
        const [x, y] = ka < kb ? [ka, kb] : [kb, ka];
        push({
          severity: 'warning',
          rule: 'protocol-mismatch',
          message: `${a.device} の ${a.port}（${protocolNames(a.protocols)}）と ${b.device} の ${b.port}（${protocolNames(b.protocols)}）の通信線がつながっていますが、共通の通信方式がありません`,
          devices: [a.device, b.device],
          wires: [],
          key: `protocol-port:${x}:${y}`,
        });
      }
    }
  }
}

/** 未接続の端子 */
function checkUnconnected(m: Model, push: Push) {
  // ケーブルでつないだコネクタのピンは接続済み（電源が来ているかは受電条件の検査で確かめる）
  const cabled = new Set(m.cablePairs.flat());
  const wired = (k: string) => m.wiresAt.has(k) || cabled.has(k);
  // 使っていない極: 遮断器・接触器などで、ほかの極の二次側は使っているのに空いている極の端子（3 極の遮断器で単相を取る、など）。
  // 二次側（負荷側）の空きと、一次側・二次側とも空いている極は、誤りではないので注意にとどめる。
  // 二次側だけつないで一次側が空いている極は、給電されないので未接続の警告のまま
  const unusedPoles = new Map<string, string[]>();
  const unusedPole = (deviceId: string, t: { id: string; role: string }): boolean => {
    if (t.role !== 'line' && t.role !== 'load') return false;
    const d = m.devices.get(deviceId);
    if (!d) return false;
    const roleOf = (id: string) => d.r.terminal(id)?.role;
    const used = d.r.terminals.some((x) => x.role === 'load' && x.id !== t.id && wired(key(deviceId, x.id)));
    if (!used) return false;
    if (t.role === 'load') return true;
    // 一次側の端子: 同じ極の二次側（機器の中でつながる load の端子）も空いていれば、極ごと使っていない
    const mates = d.r.links.flatMap((l) => (l.from === t.id ? [l.to] : l.to === t.id ? [l.from] : [])).filter((id) => roleOf(id) === 'load');
    return mates.length > 0 && mates.every((id) => !wired(key(deviceId, id)));
  };
  for (const [k, info] of m.terminals) {
    const { terminal: t, device } = info;
    // つながないと働かないコネクタ（アクチュエーターのモーター・エンコーダーなど）
    if (t.role === 'connector' && t.connector?.required && !m.wiresAt.has(k) && !m.cabled.has(k)) {
      push({
        severity: 'warning',
        rule: 'connector-unconnected',
        message: `${device.id}: コネクタ ${t.label ?? t.id} がつながっていません`,
        devices: [device.id],
        wires: [],
        key: `unconnected:${k}`,
      });
      continue;
    }
    // エアのポートはエアのチェック（pneumatic.ts）で確かめる
    if (t.optional || t.role === 'signal' || t.role === 'supply' || t.role === 'pass' || t.role === 'connector' || t.role === 'air') continue;
    if (m.wiresAt.has(k) || cabled.has(k)) continue;
    // コネクタのピン（画面に出ない）は、コネクタにケーブルがつながっていなければ、ピンごとではなくコネクタ 1 つで指摘する
    const hash = t.id.indexOf('#');
    const ck = hash > 0 ? k.slice(0, k.length - (t.id.length - hash)) : undefined;
    const cn = ck ? m.terminals.get(ck) : undefined;
    if (ck && cn && !m.wiresAt.has(ck) && !m.cabled.has(ck)) {
      push({
        severity: 'warning',
        rule: 'connector-unconnected',
        message: `${device.id}: コネクタ ${cn.terminal.label ?? cn.terminal.id} がつながっていません`,
        devices: [device.id],
        wires: [],
        key: `unconnected:${ck}`,
      });
      continue;
    }
    if (t.role === 'ground') {
      push({ severity: 'warning', rule: 'ground-missing', message: `${device.id}: 接地端子 ${t.id} が接地されていません`, devices: [device.id], wires: [], key: `unconnected:${k}` });
    } else if (unusedPole(device.id, t)) {
      unusedPoles.set(device.id, [...(unusedPoles.get(device.id) ?? []), shownName(t)]);
    } else {
      push({ severity: 'warning', rule: 'unconnected', message: `${device.id}: 端子 ${shownName(t)} が未接続です`, devices: [device.id], wires: [], key: `unconnected:${k}` });
    }
  }
  for (const [id, names] of unusedPoles) {
    push({
      severity: 'info',
      rule: 'unused-pole',
      message: `${id}: 端子 ${names.join('・')} は使っていません（使わない極なら、このままでかまいません）`,
      devices: [id],
      wires: [],
      key: `unused-pole:${id}`,
    });
  }
}

/** 1 つの端子に共締めできる電線の本数の目安（ネジ端子に圧着端子を背中合わせで 2 枚まで） */
const MAX_WIRES_PER_TERMINAL = 2;

/**
 * 1 つの端子に電線が 3 本以上集まっているところ（注意）。
 * 概念図としては通すが、実際の盤では 1 つのネジ端子に共締めするのは 2 本までにして、端子台・渡りで分ける。
 * リンク（同じ名前どうしをつなぐ印）と、図面の外から来る電源は、実物の端子ではないので数えない
 */
function checkCrowdedTerminals(m: Model, push: Push) {
  for (const [k, wires] of m.wiresAt) {
    if (wires.length <= MAX_WIRES_PER_TERMINAL) continue;
    const info = m.terminals.get(k);
    if (!info || info.def.netLabel || info.def.category === 'power-source') continue;
    const t = info.terminal;
    if (t.role === 'connector' || t.role === 'air') continue;
    // 同じ相手への重なった電線は 1 本に数える（相手の端子の数で数える）
    const others = new Set(wires.map((w) => (key(w.from.device, w.from.terminal) === k ? key(w.to.device, w.to.terminal) : key(w.from.device, w.from.terminal))));
    if (others.size <= MAX_WIRES_PER_TERMINAL) continue;
    // 電源の出力端子（DC 電源の +V・−V など）は、リンクにして配るのがいちばん手軽。直流ならコモン端子台の例も添える
    const supply = t.role === 'supply' ? t.supply : undefined;
    const linkName = supply?.conductor === '+' ? 'P24' : supply?.conductor === '-' ? 'N24' : '名前';
    const how = supply
      ? `電源の線は、リンクにすると分けて書けます（配線言語では ${info.device.id}.${t.id} -- <${linkName}> と書き、各機器は <${linkName}> -- 機器.端子。画面では、機器の端子から電線を引いて何もないところで離すと選べます）。実際の盤では、コモン端子台（toyogiken.pcx-com22 など）や渡り配線で分けます`
      : '実際の盤では、渡り配線（次の機器の端子から次へつなぐ。配線言語では A.1 -- B.1 -- C.1）か、端子台・コモン端子台で分けます';
    push({
      severity: 'info',
      rule: 'crowded-terminal',
      message: `${info.device.id}: 端子 ${shownName(t)} に電線が ${others.size} 本つながっています（1 つの端子に共締めするのは ${MAX_WIRES_PER_TERMINAL} 本までが目安です。${how}。概念図としては、このままでもかまいません）`,
      devices: [info.device.id],
      wires: wires.map((w) => w.id),
      key: `crowded-terminal:${k}`,
    });
  }
}

/**
 * 常時の状態（電線と常時導通の経路だけ）でつながった電源出力どうしの短絡・混触など。
 * 矛盾のあったグループ（fixed）を返す（接点の状態ごとの検査で同じ指摘を重ねないため）。
 */
function checkSupplyConflicts(m: Model, push: Push): Set<string> {
  const conflictRoots = new Set<string>();
  const name = (k: string) => terminalName(m, k);
  for (const [g, members] of m.fixedMembers) {
    const supplies = members.flatMap((k) => m.supplies.get(k) ?? []);
    if (!supplies.length) continue;
    const c = classifySupplies(supplies, name);
    const wires = [...new Set(members.flatMap((k) => (m.wiresAt.get(k) ?? []).map((w) => w.id)))];
    if (c.kind === 'conflict') {
      conflictRoots.add(g);
      push({ severity: 'error', rule: c.rule, message: c.message, devices: c.devices, wires, key: `${c.rule}:${g}` });
    } else if (c.kind === 'ok' && c.bonded) {
      // 絶縁された電源の片側接地（機能接地）。エラーにはせず知らせる
      const names = [...new Set(c.bonded.map((s) => terminalName(m, s.terminal)))];
      push({
        severity: 'info',
        rule: 'one-side-ground',
        message: `片側接地: ${names.join('・')}（${[...new Set(c.bonded.map(supplyLabel))].join('・')}）を接地(PE)につないでいます（絶縁された電源の機能接地）`,
        devices: [...new Set(c.bonded.map((s) => s.device))],
        wires,
        key: `one-side-ground:${g}`,
      });
    } else if (c.kind === 'ok' && c.parallel.length > 1) {
      push({ severity: 'warning', rule: 'parallel-source', message: `複数の電源（${c.parallel.join(', ')}）の出力が並列につながっています`, devices: c.parallel, wires, key: `parallel-source:${g}` });
    }
  }
  return conflictRoots;
}

/** 受電端子・接地端子の電源条件 */
/**
 * 電源の来ていない端子から、電線・ケーブル・機器の中のつながり（接点は閉じたものとする）をたどり、
 * 行き止まり（配線した端子の、中でつながる相手の端子のどれにも電線がないところ）を、近い順に返す。
 * リレーの接点の組を取り違えた（別々の接点の端子どうしにつないだ）、接点・端子台の片側にしかつないでいない、などが分かる
 */
function deadEnds(m: Model, start: string, cabled: Set<string>): { device: string; near: string; far: { label: string; kind: string }[] }[] {
  const wired = (k: string) => m.wiresAt.has(k) || cabled.has(k);
  const name = (k: string) => m.terminals.get(k)?.terminal.id ?? k;
  const startDevice = m.terminals.get(start)?.device.id;
  const partnersOf = (k: string) => {
    const info = m.terminals.get(k);
    if (!info) return [];
    const id = info.device.id;
    return (m.devices.get(id)?.r.links ?? [])
      .filter((l) => l.from === info.terminal.id || l.to === info.terminal.id)
      .map((l) => ({ l, k: key(id, l.from === info.terminal.id ? l.to : l.from) }))
      .filter((x) => m.terminals.has(x.k));
  };
  /** 機器の中のつながりだけで届く端子（自分を除く）に、配線したものがあるか */
  const leadsOn = (k: string) => {
    const seen = new Set([k]);
    const queue = [k];
    for (let i = 0; i < queue.length && queue.length < 200; i++) {
      for (const x of partnersOf(queue[i])) {
        if (seen.has(x.k)) continue;
        if (wired(x.k)) return true;
        seen.add(x.k);
        queue.push(x.k);
      }
    }
    return false;
  };
  const out: { device: string; near: string; far: { label: string; kind: string }[] }[] = [];
  const seen = new Set([start]);
  const queue = [start];
  for (let i = 0; i < queue.length && queue.length < 600 && out.length < 2; i++) {
    const k = queue[i];
    const info = m.terminals.get(k);
    if (!info) continue;
    const next: string[] = [];
    for (const w of m.wiresAt.get(k) ?? []) next.push(key(w.from.device, w.from.terminal), key(w.to.device, w.to.terminal));
    for (const pair of m.cablePairs) if (pair.includes(k)) next.push(...pair);
    const partners = partnersOf(k);
    if (info.device.id !== startDevice && wired(k) && partners.length && !leadsOn(k)) {
      out.push({
        device: info.device.id,
        near: name(k),
        far: partners.slice(0, 3).map((x) => ({ label: name(x.k), kind: x.l.switch === 'NO' ? `${name(k)} との間が a 接点` : x.l.switch === 'NC' ? `${name(k)} との間が b 接点` : x.l.switch === 'output' ? '出力' : '' })),
      });
    }
    next.push(...partners.map((x) => x.k));
    for (const n of next) {
      if (seen.has(n)) continue;
      seen.add(n);
      queue.push(n);
    }
  }
  return out;
}

function checkInputs(m: Model, push: Push) {
  const cabled = new Set(m.cablePairs.flat());
  let sourceHinted = false;
  for (const [k, info] of m.terminals) {
    const { terminal: t, device } = info;
    const connected = (m.allMembers.get(m.all.find(k)) ?? []).some((x) => m.wiresAt.has(x) || cabled.has(x));
    if (!connected) continue;
    const p = m.potentialOf(k);
    const wires = (m.wiresAt.get(k) ?? []).map((w) => w.id);
    if (t.role === 'ground') {
      // 片側接地したグループ（bonded）の接地端子は、絶縁された電源の接地した導体とつながっていてよい
      if (p.kind === 'ok' && p.supply.conductor !== 'PE' && !p.bonded) {
        push({ severity: 'error', rule: 'ground-fault', message: `地絡: ${device.id} の接地端子 ${t.id} が ${supplyLabel(p.supply)} につながっています`, devices: [device.id], wires, key: `ground-live:${k}` });
      } else if (p.kind === 'none') {
        push({ severity: 'warning', rule: 'ground-floating', message: `${device.id}: 接地端子 ${t.id} が電源の接地(PE)までつながっていません`, devices: [device.id], wires, key: `ground-floating:${k}` });
      }
      continue;
    }
    if (t.role !== 'input' || !info.accepts.length) continue;
    const where = `${device.id} の端子 ${t.label ?? t.id}`;
    if (p.kind === 'none') {
      // 6 本出しの電動機の巻線の端が、ほかの巻線の端とつながっている（スター結線の中性点）: 電源が来ないのが正しい
      const windings = windingsOf(info.def);
      const mine = windings.find((w) => w.includes(t.id));
      if (mine && windings.some((w) => w !== mine && w.some((x) => m.all.find(key(device.id, x)) === m.all.find(k)))) continue;
      // 出力点（PLC の出力・センサーの出力）につないだ端子は、出力のコモンに電源をつないでいないのが原因のことが多い。原因を添える
      const line = m.fixed.find(k);
      const out = m.switchLinks.find((s) => s.link.switch === 'output' && m.fixed.find(s.a) === line && m.fixed.find(s.b) !== line);
      const common = out && m.terminals.get(out.b)?.terminal;
      // コモンをつなぐ極（シンク出力は 0V、ソース出力は +24V）が 1 つに決まるときは、それも添える
      const commonPoles = new Set(out ? (m.terminals.get(out.b)?.accepts ?? []).flatMap((a) => a.conductors ?? []) : []);
      const commonTo = commonPoles.size !== 1 ? '' : commonPoles.has('-') ? '。このコモンは 0V（−）へつなぎ、負荷の反対側を +24V へつなぎます' : commonPoles.has('+') ? '。このコモンは +24V へつなぎ、負荷の反対側を 0V（−）へつなぎます' : '';
      let cause = out && common ? `（${out.device} の出力のコモン ${(common.label ?? common.id).split(/[\s(（]/)[0]} に電源がつながっていないため${commonTo}）` : '';
      // PLC の入力のコモン（+ / − どちらにもつなげる端子）: つなぐ極の選び方を添える
      const poles = new Set(info.accepts.flatMap((a) => a.conductors ?? []));
      if (!cause && info.def.category === 'plc' && /COM/i.test(t.label ?? t.id) && poles.has('+') && poles.has('-')) {
        cause = '（入力のコモンは、NPN 出力のセンサー・0V 側へ落とす接点をつなぐなら +24V へ（プラスコモン）、PNP 出力のセンサーなら 0V へ（マイナスコモン）つなぎます）';
      }
      // PLC のコモンで、つなぐ極が 1 つに決まっているもの（シンク出力のコモンは 0V、など）
      if (!cause && info.def.category === 'plc' && /COM/i.test(t.label ?? t.id) && poles.size === 1 && (poles.has('+') || poles.has('-'))) {
        cause = poles.has('-') ? '（このコモンは 0V（−）へつなぎます。出力のコモンなら、負荷の反対側は +24V へつなぎます）' : '（このコモンは +24V へつなぎます。出力のコモンなら、負荷の反対側は 0V（−）へつなぎます）';
      }
      // 図面に電源そのものがないとき（ブレーカーから書き始めた図面など）は、最初の 1 件に直し方を添える
      if (!cause && !m.supplies.size && !sourceHinted) {
        sourceHinted = true;
        cause = '（図面に電源がありません。電源（受電）の機器を置いて、そこから配線します。例: PS1 = generic.power-source.3p200v）';
      }
      // つないだ先が、ほかの負荷の端子だけのとき（コイルどうしを直列につないだ、など）
      if (!cause) {
        const others = (m.fixedMembers.get(line) ?? []).filter((x) => x !== k && (m.wiresAt.has(x) || cabled.has(x)));
        const loads = others.map((x) => m.terminals.get(x)).filter((x) => x && x.device.id !== device.id && x.terminal.role === 'input');
        if (others.length > 0 && loads.length === others.length) {
          cause = `（つないだ先は ${loads[0]!.device.id} の端子 ${loads[0]!.terminal.label ?? loads[0]!.terminal.id} だけです。コイル・ランプなどの負荷は直列にはつなげません。それぞれの負荷の両端を、電源の両極へつなぎます）`;
        }
      }
      // どこで途切れているか: たどった先で、片側だけ配線した接点・中継の端子（相手の端子に電線がない）
      if (!cause) {
        const ends = deadEnds(m, k, cabled);
        if (ends.length) {
          const e = ends[0];
          // コネクタのピン（CN#14）は「CN の 14 番ピン」と書く
          const term = (id: string) => {
            const pin = /^(.+)#(\d+)$/.exec(id);
            return pin ? ` ${pin[1]} の ${pin[2]} 番ピン` : `端子 ${id}`;
          };
          const far = e.far.map((x) => `${term(x.label)}${x.kind ? `（${x.kind}）` : ''}`).join('・');
          // 英数字の端子名のあとは、空白を 1 つ入れる（「端子 14 に」）
          const sp = (x: string) => (/[）ン]$/.test(x) ? x : `${x} `);
          const also = ends.length > 1 ? `。${ends[1].device} の${sp(term(ends[1].near))}の先も同じです` : '';
          cause = `（${e.device} の${sp(term(e.near))}まではつながっていますが、その先の${sp(far)}に電線がありません${also}。接点・中継の端子は、両側の端子に配線して、電源までつなぎます）`;
        }
      }
      push({ severity: 'warning', rule: 'no-power', message: `${where} に電源が来ていません${cause}`, devices: [device.id], wires, key: `no-power:${k}` });
      continue;
    }
    if (p.kind === 'conflict') continue;
    if (p.supply.conductor === 'PE') {
      push({ severity: 'error', rule: 'ground-fault', message: `${where} が接地(PE)につながっています`, devices: [device.id], wires, key: `input-pe:${k}` });
      continue;
    }
    // 複数の受電条件（AC/DC 両用など）は、いずれかを満たせばよい。満たさない場合は種別の合うものとの違いを示す
    const fitsWith = (x: typeof p.supply) => (a: (typeof info.accepts)[number]) =>
      a.system === x.system && x.voltage >= a.minVoltage && x.voltage <= a.maxVoltage && (a.conductors ?? DEFAULT_CONDUCTORS[a.system]).includes(x.conductor);
    // 片側接地したグループには、接地した複数の電源の導体（トランスの二次の 0 と DC 電源の 0V など）が来ている。どれかに合えばよい
    const candidates = p.bonded ?? [p.supply];
    if (candidates.some((x) => info.accepts.some(fitsWith(x)))) continue;
    const s = candidates.find((x) => info.accepts.some((a) => a.system === x.system)) ?? p.supply;
    const a = info.accepts.find((x) => x.system === s.system);
    const range = (x: (typeof info.accepts)[number]) => `${x.system}${x.minVoltage}〜${x.maxVoltage}V`;
    if (!a) {
      push({ severity: 'error', rule: 'system-mismatch', message: `${where} は ${info.accepts.map((x) => x.system).join('/')} 用ですが ${s.system} が来ています`, devices: [device.id], wires, key: `system:${k}` });
    } else if (s.voltage < a.minVoltage || s.voltage > a.maxVoltage) {
      push({ severity: 'error', rule: 'voltage-mismatch', message: `${where} の定格は ${range(a)} ですが ${s.voltage}V が来ています`, devices: [device.id], wires, key: `voltage:${k}` });
    } else {
      const msg =
        a.system === 'DC'
          ? `極性が逆です: ${where} には ${(a.conductors ?? []).map((c) => CONDUCTOR_NAMES[c]).join('/')} をつなぎます（${CONDUCTOR_NAMES[s.conductor]} が来ています）`
          : `${where} に ${CONDUCTOR_NAMES[s.conductor]} はつなげません`;
      push({ severity: 'error', rule: 'conductor-mismatch', message: msg, devices: [device.id], wires, key: `conductor:${k}` });
    }
  }
}

/** 異相であるべき端子 */
function checkDistinctGroups(m: Model, push: Push) {
  for (const { device, def } of m.devices.values()) {
    for (const group of def.distinctGroups ?? []) {
      const seen = new Map<Conductor, string[]>();
      for (const tid of group) {
        const p = m.potentialOf(key(device.id, tid));
        if (p.kind !== 'ok' || p.supply.conductor === 'PE') continue;
        seen.set(p.supply.conductor, [...(seen.get(p.supply.conductor) ?? []), tid]);
      }
      for (const [c, tids] of seen) {
        if (tids.length > 1) {
          push({ severity: 'error', rule: 'same-phase', message: `${device.id}: 端子 ${tids.join(' と ')} に同じ ${CONDUCTOR_NAMES[c]} が来ています（電圧がかかりません）`, devices: [device.id], wires: [], key: `same-phase:${device.id}:${tids.join(',')}` });
        }
      }
    }
  }
}

/** 指摘に出す端子の名前: 印字。印字と端子 ID が違うときは、配線言語で書くときの端子 ID を添える（「+（24V+）」） */
const shownName = (t: { id: string; label?: string }): string => {
  if (!t.label || t.label === t.id) return t.id;
  // 印字の −・＋ は、端子 ID の - + と同じものとして扱う（「−（-）」とは書かない）
  const plain = (x: string) => x.replace(/[−－]/g, '-').replace(/＋/g, '+');
  return plain(t.label.split(/[\s(（]/)[0]) === plain(t.id) ? t.label : `${t.label}（${t.id}）`;
};

/** 電線の許容電流 */
function checkWireCurrents(m: Model, push: Push, protection: Map<string, number>) {
  for (const w of m.wires) {
    const kf = key(w.from.device, w.from.terminal);
    const kt = key(w.to.device, w.to.terminal);
    const p = m.potentialOf(kf);
    // 相を入れ替える接点の先（正逆転の電磁接触器の二次側など）は、どの相が来るかは決まらないが、電源の来る電線なので太さは確かめる。
    // 電線そのものが電源どうしをつないでいる（常時の短絡。別の指摘が出る）ときは確かめない
    const swapped = p.kind === 'conflict' && !(m.fixedMembers.get(m.fixed.find(kf)) ?? []).some((x) => m.supplies.has(x));
    if (!swapped && (p.kind !== 'ok' || p.supply.conductor === 'PE')) continue;
    // 片側接地したグループの接地線（接地端子・PE につながる電線）は、負荷電流の流れる電線ではないので確かめない
    if (p.kind === 'ok' && p.bonded && [w.from, w.to].some((r) => isEarth(m, key(r.device, r.terminal)))) continue;
    const prot = Math.max(protection.get(kf) ?? -1, protection.get(kt) ?? -1);
    if (!Number.isFinite(prot) || prot < 0) continue;
    const allowable = allowableCurrent(w.wireType, w.sizeSq);
    if (allowable === undefined) {
      push({ severity: 'info', rule: 'wire-unknown', message: `電線 ${wireName(w)}: ${w.wireType} ${w.sizeSq}sq の許容電流データがないため太さを確認できません`, devices: [], wires: [w.id], key: `wire-unknown:${w.id}` });
    } else if (allowable < prot) {
      const need = minSizeFor(w.wireType, prot);
      // どの保護機器の下流か（その保護電流を決めている機器）
      const by = protectionSourceOf(protection, (protection.get(kf) ?? -1) >= (protection.get(kt) ?? -1) ? kf : kt);
      push({ severity: 'warning', rule: 'wire-too-thin', message: `電線 ${wireName(w)}: ${w.wireType} ${w.sizeSq}sq の許容電流 ${allowable}A が保護電流 ${prot}A を下回っています（${need ? `${prot}A には ${need}sq 以上の電線にするか` : '太い電線にするか'}、保護機器${by ? ` ${by} ` : ''}の定格を下げてください）`, devices: [], wires: [w.id], key: `wire-too-thin:${w.id}`, ...(need ? { fix: { label: `${need}sq にする`, sizeSq: need } } : {}) });
    }
  }
}

/** 端子が受け入れる電線（端末処理・太さ）と、中継端子の定格電流 */
function checkWireTerminals(m: Model, push: Push, protection: Map<string, number>) {
  for (const w of m.wires) {
    for (const [r, term] of [
      [w.from, w.fromTermination],
      [w.to, w.toTermination],
    ] as const) {
      const k = key(r.device, r.terminal);
      const info = m.terminals.get(k);
      const spec = info?.terminal.wire;
      if (!info || !spec) continue;
      const where = `${r.device} の端子 ${info.terminal.label ?? info.terminal.id}`;
      if (term && spec.methods && !spec.methods.includes(term)) {
        push({
          severity: 'warning',
          rule: 'termination-mismatch',
          message: `電線 ${wireName(w)}: ${where} は${terminationName(term)}を使えません（使えるのは ${spec.methods.map(terminationName).join('・')}）`,
          devices: [r.device],
          wires: [w.id],
          key: `termination-mismatch:${w.id}:${k}`,
        });
      }
      if ((spec.minSq !== undefined && w.sizeSq < spec.minSq - 1e-9) || (spec.maxSq !== undefined && w.sizeSq > spec.maxSq + 1e-9)) {
        const range = spec.minSq !== undefined && spec.maxSq !== undefined ? `${spec.minSq}〜${spec.maxSq}sq` : spec.maxSq !== undefined ? `${spec.maxSq}sq 以下` : `${spec.minSq}sq 以上`;
        push({
          severity: 'warning',
          rule: 'wire-size-terminal',
          message: `電線 ${wireName(w)}: ${w.sizeSq}sq は ${where} の適合電線（${range}）に合いません`,
          devices: [r.device],
          wires: [w.id],
          key: `wire-size-terminal:${w.id}:${k}`,
        });
      }
    }
  }
  // 中継端子（端子台など）の定格電流と、上流の保護電流
  for (const [k, info] of m.terminals) {
    const rated = info.terminal.ratedCurrent;
    const prot = protection.get(k);
    if (rated === undefined || prot === undefined || !Number.isFinite(prot) || prot <= rated + 1e-9) continue;
    if (!m.wiresAt.has(k)) continue;
    push({
      severity: 'warning',
      rule: 'terminal-overcurrent',
      message: `${info.device.id} の端子 ${info.terminal.label ?? info.terminal.id}: 上流の保護電流 ${prot}A が端子の定格電流 ${rated}A を超えています`,
      devices: [info.device.id],
      wires: (m.wiresAt.get(k) ?? []).map((w) => w.id),
      key: `terminal-overcurrent:${k}`,
    });
  }
}

/** 負荷電流と保護 */
function checkLoadProtection(m: Model, push: Push, protection: Map<string, number>) {
  for (const { device, def, r } of m.devices.values()) {
    const all = r.terminals.filter((t) => t.role === 'input' && m.potentialOf(key(device.id, t.id)).kind === 'ok');
    if (!all.length) continue;
    // 片側接地した導体（トランスの二次の 0・DC 電源の 0V）につながる端子は、保護しなくてよい（ほかの端子があればそちらで比べる）
    const bonded = (t: { id: string }) => {
      const p = m.potentialOf(key(device.id, t.id));
      return p.kind === 'ok' && !!p.bonded;
    };
    // 単相の N（接地側電線）も、保護機器の極を通さなくてよい（L 側だけを 1 極で切る回路）
    const neutral = (t: { id: string }) => {
      const p = m.potentialOf(key(device.id, t.id));
      return p.kind === 'ok' && p.supply.conductor === 'N';
    };
    const exempt = (t: { id: string }) => bonded(t) || neutral(t);
    const powered = all.some((t) => !exempt(t)) ? all.filter((t) => !exempt(t)) : all;
    const prot = (t: { id: string }) => protection.get(key(device.id, t.id)) ?? Infinity;
    const worst = Math.max(...powered.map(prot));
    if (!Number.isFinite(worst)) {
      // 一部の端子だけ保護を通っていないときは、その端子を言う（どの線に保護機器を入れるかが分かる）
      const open = powered.filter((t) => !Number.isFinite(prot(t)));
      const which = open.length < powered.length ? `端子 ${open.map(shownName).join('・')} の` : '';
      push({ severity: 'warning', rule: 'no-protection', message: `${device.id}: ${which}上流に保護機器（ブレーカー・サーキットプロテクタなど）がありません`, devices: [device.id], wires: [], key: `no-protection:${device.id}` });
      continue;
    }
    // 端子に loadCurrent を書いた別の回路（電磁ブレーキなど）は、その端子の保護と比べる
    const main = powered.filter((t) => t.loadCurrent === undefined);
    const full = loadCurrentOf(m, m.devices.get(device.id)!);
    const mainWorst = Math.max(...main.map(prot));
    if (windingsOf(def).length && full !== undefined) {
      // 6 本出しの電動機（スターデルタ始動）: 保護機器ごとに、そこを通る電流（2 つの巻線へ分かれる前は線電流、分かれたあとは巻線の電流＝定格の 1/√3）と比べる
      const shares = windingShares(m);
      const over: { id: string; rating: number; load: number; winding: boolean }[] = [];
      for (const p of m.devices.values()) {
        const rating = protectionRating(p.def, p.device.params);
        if (rating === undefined) continue;
        for (const l of p.r.links) {
          if (!l.protects) continue;
          const cut = { a: key(p.device.id, l.from), b: key(p.device.id, l.to) };
          const share = l.directed ? shares.shareOf(cut, cut.b, device.id) : shares.shareOfEither(cut, device.id);
          if (!share) continue;
          const load = Math.round(full * SHARE_FACTOR[share] * 100) / 100;
          if (load > rating && !over.some((x) => x.id === p.device.id)) over.push({ id: p.device.id, rating, load, winding: share === 'winding' });
        }
      }
      // いちばん大きく超えているものを言う
      const worst = over.sort((a, b) => b.load / b.rating - a.load / a.rating)[0];
      if (worst) {
        const what = worst.winding
          ? `巻線の電流 ${worst.load}A（定格電流 ${full}A の 1/√3。${worst.id} は巻線の回路に入っています）`
          : `定格電流 ${full}A（${worst.id} には、2 つの巻線へ分かれる前の線電流が流れます）`;
        push({ severity: 'warning', rule: 'overload', message: `${device.id}: ${what} が ${worst.id} の保護電流 ${worst.rating}A を超えています（保護機器が動作します）`, devices: [device.id, worst.id], wires: [], key: `overload:${device.id}` });
      }
    } else if (main.length && full !== undefined && full > mainWorst) {
      const units = fedUnitLoad(m.bus, device.id, def) > 0 ? '（装着したユニットの消費を含む）' : '';
      push({ severity: 'warning', rule: 'overload', message: `${device.id}: 定格電流${units} ${full}A が上流の保護電流 ${mainWorst}A を超えています（保護機器が動作します）`, devices: [device.id], wires: [], key: `overload:${device.id}` });
    }
    for (const t of powered.filter((x) => x.loadCurrent !== undefined && x.loadCurrent > prot(x))) {
      push({
        severity: 'warning',
        rule: 'overload',
        message: `${device.id}.${t.label ?? t.id}: 定格電流 ${t.loadCurrent}A が上流の保護電流 ${prot(t)}A を超えています（保護機器が動作します）`,
        devices: [device.id],
        wires: [],
        key: `overload:${device.id}:${t.id}`,
      });
    }
  }
}

/** 出力点につないだ負荷（受電端子が同じネットにある他の機器）の定格電流の合計 */
function outputLoad(m: Model, owner: string, point: string): { current: number; devices: string[] } {
  const loads = inputLoads(m, m.fixedMembers.get(m.fixed.find(point)) ?? [], owner);
  return { current: loads.reduce((s, x) => s + x.current, 0), devices: loads.map((x) => x.id) };
}

/**
 * 電源の容量（DC の + 側の電源出力の limitCurrent）と、その電源から受電している機器の消費電流の合計を比べる。
 * 接点・出力はすべて閉じたとみなす（同時に動かない負荷も合計するので、多めに数える）。
 * busRail を書いた電源出力（FX5U のサービス電源など）は、装着したユニットのそのレールの消費も合わせる
 */
function checkSupplyCapacity(m: Model, push: Push) {
  // 電源出力の all のグループ → その機器の電源出力
  const groups = new Map<string, { device: string; keys: string[] }[]>();
  for (const [k, s] of m.supplies) {
    if (s.kind !== 'power' || s.system !== 'DC' || s.conductor !== '+') continue;
    const root = m.all.find(k);
    const list = groups.get(root) ?? [];
    const own = list.find((x) => x.device === s.device);
    if (own) own.keys.push(k);
    else list.push({ device: s.device, keys: [k] });
    groups.set(root, list);
  }
  for (const [root, sources] of groups) {
    // 別々の機器の電源を並列にしている場合は parallel-source などで指摘するので、ここでは確かめない
    if (sources.length !== 1 || m.potentialOf(sources[0].keys[0]).kind !== 'ok') continue;
    const { device: owner, keys } = sources[0];
    const ownerInfo = m.devices.get(owner)!;
    const specs = keys.map((k) => m.terminals.get(k)!.terminal.supply!);
    const limits = specs.map((s) => resolveNum(s.limitCurrent, ownerInfo.def, ownerInfo.device.params)).filter((n): n is number => n !== undefined);
    if (!limits.length) continue;
    const capacity = Math.max(...limits);
    // この電源から受電している機器（受電端子が同じグループにある、ほかの機器）
    const loads = inputLoads(m, m.allMembers.get(root) ?? [], owner);
    // 容量を分け合う内部電源のレール（装着したユニットの消費）
    const railName = specs.find((s) => s.busRail)?.busRail;
    const rail = railName ? m.bus.groups.get(owner)?.rails.find((r) => r.rail === railName) : undefined;
    // レールだけで超えている場合は bus-overload で指摘済み
    if (rail && rail.load > rail.supply + 1e-9) continue;
    const railLoad = rail?.unitLoad ?? 0;
    const total = loads.reduce((s, x) => s + x.current, 0) + railLoad;
    if (total <= capacity + 1e-9) continue;
    const parts = [...loads.map((x) => `${x.id} ${amp(x.current)}`), ...(railLoad > 0 ? [`装着したユニット ${amp(railLoad)}`] : [])];
    push({
      severity: 'warning',
      rule: 'supply-overload',
      message: `${terminalName(m, keys[0])}: この電源から受電している機器の消費電流の合計 ${amp(total)}（${parts.join('、')}）が容量 ${amp(capacity)} を超えています${
        railLoad > 0 ? `（増設ユニットへの内部電源 ${railName} と容量を共用）` : ''
      }`,
      devices: [owner, ...loads.map((x) => x.id)],
      wires: [],
      key: `supply-overload:${owner}:${keys[0]}`,
    });
  }
}

const amp = (n: number) => `${Math.round(n * 1000) / 1000}A`;

/** fixed のグループにある機器の受電端子（role: 'input'）の機器と、消費電流の合計 */
function netLoad(m: Model, k: string): { current: number; devices: string[] } {
  const loads = inputLoads(m, m.fixedMembers.get(m.fixed.find(k)) ?? []);
  return { current: loads.reduce((s, x) => s + x.current, 0), devices: loads.map((x) => x.id) };
}

/**
 * 接点（a 接点・b 接点）1 点の定格電流（link.ratedCurrent）と、接点で開閉する負荷の定格電流の合計を比べる。
 * 負荷側は、directed の接点なら to、そうでなければ電源の来ていない側（fixed のグループに電源出力がない側）のうち負荷のある側。
 * どちらとも決められない接点（両側に電源・両側に負荷がある）は確かめない
 */
function checkContactCurrents(m: Model, push: Push) {
  for (const s of m.switchLinks) {
    if (s.link.switch !== 'NO' && s.link.switch !== 'NC') continue;
    const d = m.devices.get(s.device)!;
    const rated = resolveNum(s.link.ratedCurrent, d.def, d.device.params);
    if (rated === undefined) continue;
    let side: string | undefined;
    if (s.link.directed) side = s.b;
    else {
      const hasSupply = (k: string) => (m.fixedMembers.get(m.fixed.find(k)) ?? []).some((x) => m.supplies.has(x));
      const candidates = [s.a, s.b].filter((k) => !hasSupply(k) && netLoad(m, k).current > 0);
      if (candidates.length === 1) side = candidates[0];
    }
    if (!side) continue;
    // 6 本出しの電動機（スターデルタ始動）: 接点を通る電流は、2 つの巻線へ分かれる前なら線電流、分かれたあと（巻線の回路）なら定格の 1/√3。
    // 極どうしを短絡したスター用の電磁接触器は、選定の目安の 1/3（短絡した側ではなく、巻線の端につないだ側の負荷で数える）
    const shares = windingShares(m);
    const star = shares.isStar(s.device) && ['line', 'load'].includes(m.terminals.get(s.a)?.terminal.role ?? '');
    if (star) {
      const motorSide = [s.a, s.b].find((k) => netLoad(m, k).devices.some((id) => shares.motors.includes(id)));
      if (motorSide) side = motorSide;
    }
    const load = netLoad(m, side);
    let winding = '';
    for (const id of load.devices) {
      if (!shares.motors.includes(id)) continue;
      const share = star ? 'star' : shares.shareOf({ a: s.a, b: s.b }, side, id);
      if (!share || share === 'line') continue;
      const full = loadCurrentOf(m, m.devices.get(id)!) ?? 0;
      load.current = Math.round((load.current - full + full * SHARE_FACTOR[share]) * 100) / 100;
      winding = star ? `。${id} は、スター用の電磁接触器の選定の目安（定格電流の 1/3）で数えています` : `。${id} は巻線の電流（定格の 1/√3）で数えています`;
    }
    if (load.current <= rated + 1e-9) continue;
    push({
      severity: 'warning',
      rule: 'contact-overload',
      message: `${s.device} の接点 ${s.link.from}-${s.link.to}: 開閉する負荷（${load.devices.join(', ')}）の定格電流の合計 ${amp(load.current)} が接点の定格 ${amp(rated)} を超えています${winding}`,
      devices: [s.device, ...load.devices.filter((x) => x !== s.device)],
      wires: [],
      key: `contact-overload:${s.a}:${s.b}`,
    });
  }
}

/** 開閉できる電源の種類（link.system）が決まった接点・出力に、ほかの種類の電源が来ていないか（SSR の交流専用の出力など） */
function checkSwitchedSystem(m: Model, push: Push) {
  for (const s of m.switchLinks) {
    const want = s.link.system;
    if (!want) continue;
    const p = [s.a, s.b].map((k) => m.potentialOf(k)).find((x) => x.kind === 'ok' && x.supply.conductor !== 'PE');
    if (!p || p.kind !== 'ok' || p.supply.system === want) continue;
    push({
      severity: 'error',
      rule: 'switch-system',
      message: `${s.device} の ${s.link.from}-${s.link.to}: ${want === 'AC' ? '交流' : '直流'}専用の出力に${p.supply.system === 'AC' ? '交流' : '直流'}（${p.supply.device}）をつないでいます`,
      devices: [s.device, p.supply.device],
      wires: [],
      key: `switch-system:${s.a}:${s.b}`,
    });
  }
}

/** 出力 1 点の定格とコモンあたりの上限 */
function checkOutputCurrents(m: Model, push: Push) {
  for (const { device, def, r } of m.devices.values()) {
    const outputs = m.switchLinks.filter((s) => s.device === device.id && s.link.switch === 'output');
    if (!outputs.length) continue;
    const loads = new Map(outputs.map((s) => [s, outputLoad(m, device.id, s.a)]));
    for (const s of outputs) {
      const rated = resolveNum(s.link.ratedCurrent, def, device.params);
      const load = loads.get(s)!;
      if (rated !== undefined && load.current > rated + 1e-9) {
        push({
          severity: 'warning',
          rule: 'output-overload',
          message: `${terminalName(m, s.a)}: つないだ負荷（${load.devices.join(', ')}）の定格電流の合計 ${amp(load.current)} が出力の定格 ${amp(rated)} を超えています`,
          devices: [device.id, ...load.devices],
          wires: [],
          key: `output-overload:${s.a}`,
        });
      }
    }
    for (const c of r.commonLimits) {
      const limit = resolveNum(c.current, def, device.params);
      if (limit === undefined) continue;
      // コモンごと、または出力点のグループごとに合計する
      const members = outputs.filter((s) => (c.outputs ? c.outputs.includes(s.link.from) : s.link.to === c.common));
      const total = members.reduce((sum, s) => sum + loads.get(s)!.current, 0);
      if (total > limit + 1e-9) {
        const where = c.outputs
          ? `${device.id} の${c.label ?? `出力 ${c.outputs.join('・')}`}: このグループ`
          : `${terminalName(m, key(device.id, c.common!))}: このコモン`;
        push({
          severity: 'warning',
          rule: 'common-overload',
          message: `${where}の出力につないだ負荷の合計 ${amp(total)} が${c.outputs ? 'グループの' : 'コモンあたりの'}上限 ${amp(limit)} を超えています`,
          devices: [device.id, ...new Set(members.flatMap((s) => loads.get(s)!.devices))],
          wires: [],
          key: `common-overload:${device.id}:${c.common ?? c.outputs!.join(',')}`,
        });
      }
    }
  }
}

/** 接地端子、または接地(PE)の電源出力の端子 */
function isEarth(m: Model, k: string): boolean {
  const t = m.terminals.get(k)?.terminal;
  return t?.role === 'ground' || m.supplies.get(k)?.conductor === 'PE';
}

/** 電線色（回路の種類ごとの慣例） */
function checkWireColors(m: Model, push: Push) {
  // 電線だけでつながった端子の集まり（ネット）単位で、制御回路かどうかを判定する
  const nets = new Map<string, string>();
  const find = (k: string): string => {
    const p = nets.get(k) ?? k;
    if (p === k) return k;
    const r = find(p);
    nets.set(k, r);
    return r;
  };
  for (const w of m.wires) {
    const a = find(key(w.from.device, w.from.terminal));
    const b = find(key(w.to.device, w.to.terminal));
    if (a !== b) nets.set(a, b);
  }
  // 同じ名前のリンクでつながる電線は 1 つのネット（シートをまたいだ先・別の回路テンプレートの先が制御回路なら、手前も制御回路の色）
  for (const [x, y] of m.labelLinks) {
    const a = find(x);
    const b = find(y);
    if (a !== b) nets.set(a, b);
  }
  // 相手のないリンクで終わるネット（行き先がまだない）。主回路の色でも、制御回路の色でもよい
  const paired = new Set(m.labelLinks.flat());
  const openNets = new Set<string>();
  const controlNets = new Set<string>();
  // 制御電源（DC 電源・制御トランス）の一次側へ行くネット。主回路の色でも、制御回路の色でもよい
  // （制御回路用の保護機器の二次側から制御回路の色にする盤も、電源装置までは黒で引く盤もある）
  const controlSupplyNets = new Set<string>();
  for (const w of m.wires) {
    for (const r of [w.from, w.to]) {
      const info = m.terminals.get(key(r.device, r.terminal))!;
      const cat = info.def.category;
      if (info.def.netLabel && !paired.has(key(r.device, r.terminal))) openNets.add(find(key(r.device, r.terminal)));
      if (cat === 'power-supply' && info.terminal.role === 'input') controlSupplyNets.add(find(key(r.device, r.terminal)));
      const isControl =
        (info.terminal.role === 'input' && (cat === 'contactor' || cat === 'control' || cat === 'plc' || cat === 'sensor' || cat === 'safety' || cat === 'network')) ||
        info.terminal.role === 'signal';
      if (isControl) controlNets.add(find(key(r.device, r.terminal)));
    }
  }

  // 同じ線番（線番がなければ同じ電位）で、同じ回路・同じ色の電線は 1 件にまとめる
  const groups = new Map<string, { wires: typeof m.wires; circuit: CircuitKind; rule: (typeof CIRCUIT_COLOR_RULES)[number] }>();
  for (const w of m.wires) {
    const k = key(w.from.device, w.from.terminal);
    const p = m.potentialOf(k);
    let circuit: CircuitKind | undefined;
    // 片側接地したグループでは、接地線の色と、接地した電源の回路の色のどちらでもよい
    const alts: CircuitKind[] = [];
    const circuitOf = (x: { system: string }): CircuitKind => (x.system === 'DC' ? 'dc-control' : controlNets.has(find(k)) ? 'ac-control' : 'ac-main');
    if (p.kind === 'ok') {
      if (p.supply.conductor === 'PE') circuit = 'ground';
      else circuit = circuitOf(p.supply);
      // 中性線（単相の N。接地側電線）は、その回路の色のほかに、中性線の色（白・水色・灰）でもよい
      if (p.supply.conductor === 'N') alts.push('neutral');
      if (circuit === 'ac-main' && (controlSupplyNets.has(find(k)) || openNets.has(find(k)))) alts.push('ac-control');
      if (p.bonded) {
        const earth = [w.from, w.to].some((r) => isEarth(m, key(r.device, r.terminal)));
        if (earth) circuit = 'ground';
        alts.push('ground', ...p.bonded.map(circuitOf));
      }
    } else {
      const toGround = [w.from, w.to].some((r) => m.terminals.get(key(r.device, r.terminal))?.terminal.role === 'ground');
      if (toGround) circuit = 'ground';
    }
    if (!circuit) continue;
    const rule = CIRCUIT_COLOR_RULES.find((r) => r.circuit === circuit);
    if (!rule || rule.colors.length === 0 || rule.colors.includes(w.color)) continue;
    if (alts.some((c) => CIRCUIT_COLOR_RULES.find((r) => r.circuit === c)?.colors.includes(w.color))) continue;
    const g = `${w.wireNo ? `no:${w.wireNo}` : `net:${m.fixed.find(k)}`}|${circuit}|${w.color}`;
    const group = groups.get(g);
    if (group) group.wires.push(w);
    else groups.set(g, { wires: [w], circuit, rule });
  }
  for (const [g, { wires, circuit, rule }] of groups) {
    const w = wires[0];
    const expected = rule.colors.map((c) => getWireColor(c)?.name ?? c).join('または');
    const actual = getWireColor(w.color)?.name ?? w.color;
    const others = wires.length > 1 ? ` ほか ${wires.length - 1} 本` : '';
    push({
      severity: circuit === 'ground' ? 'warning' : 'info',
      rule: 'wire-color',
      message: `電線 ${wireName(w)}${others}: ${rule.name}は一般に${expected}を使います（現在: ${actual}）`,
      devices: [],
      wires: wires.map((x) => x.id),
      key: wires.length > 1 ? `wire-color:${g}` : `wire-color:${w.id}`,
      fix: { label: `${getWireColor(rule.colors[0])?.name ?? rule.colors[0]}にする`, color: rule.colors[0] },
    });
  }
}

/** 線番の重複（常時導通の範囲が違う電線に同じ線番） */
function checkWireNumbers(m: Model, push: Push) {
  const byNo = new Map<string, Set<string>>();
  const wiresByNo = new Map<string, string[]>();
  for (const w of m.wires) {
    if (!w.wireNo) continue;
    byNo.set(w.wireNo, (byNo.get(w.wireNo) ?? new Set()).add(m.fixed.find(key(w.from.device, w.from.terminal))));
    wiresByNo.set(w.wireNo, [...(wiresByNo.get(w.wireNo) ?? []), w.id]);
  }
  for (const [no, gs] of byNo) {
    if (gs.size > 1) {
      push({ severity: 'warning', rule: 'wire-no-duplicate', message: `線番 ${no} が電位の異なる電線に使われています（線番は、導通している範囲で 1 つです。保護機器・接点・コイルを通った先は別の線番にし、分岐した電線は同じ線番のままにします。三相は R1・S1・T1 のように、相ごとに別の線番です）`, devices: [], wires: wiresByNo.get(no)!, key: `wire-no:${no}` });
    }
  }
}
