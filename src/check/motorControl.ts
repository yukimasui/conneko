/**
 * 電動機の操作回路の検査。配線の形は合っていても、回路として意図どおりに止まらないものを知らせる。
 *
 * - coil-always-on: 電磁接触器のコイルに、電源を入れると同時に電圧がかかる（運転の接点・出力がコイルの回路に入っていない）
 * - overload-contact-unused: サーマルリレーの b 接点（95-96）が、どの回路にも入っていない
 * - overload-contact-bypass: b 接点は配線してあるが、開いても電磁接触器のコイルが切れない
 * - overload-setting: サーマルリレーのヒーター呼びが、つないだ電動機の定格電流に合っていない
 * - nc-contact-bypass: 押しボタン・非常停止スイッチの b 接点の両側が、別の経路でつながっている（押しても切れない）
 * - estop-bypass: セーフティリレーなどの安全出力で切る接触器を通らずに、電源につながっている電動機がある
 * - estop-restart: 安全出力が切れても、電動機の電磁接触器のコイルの回路には電圧が残る（解除したときに再び動く）
 * - estop-reset-start: 安全出力が入っただけで（リセットしただけで）、電動機に電源がつながる（運転の操作が別にない）
 *
 * 「電圧がかかるか」は、接点の開閉を決めた状態で、電源から電線・常時導通の経路・閉じた接点をたどって求める。
 * 電源装置（DC 電源・トランスなど、受電端子を持つ電源出力）は、受電端子に電源が来ているときだけ出力が生きているとみなす
 * （安全出力で切る接触器の下流から受電する電源装置は、接触器が開くと出力も止まる）。
 * シーケンスの論理（どの順に動くか）までは見ない。
 */
import { functionsOf } from '../devices/resolve';
import { resolveNum } from '../devices/types';
import { key, loadCurrentOf, netIsWired, wiresOfNet, type DeviceInfo, type Model, type Push, type SwitchLink } from './model';
import { liveStates, type LiveState } from './live';
import type { LoadLogic } from './logic';
import { SETTING_RANGE } from './protection';

type State = LiveState;

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * @param safetyDriven 安全出力で駆動しているコイル（安全機器の ID → 接触器・リレーの ID）。checkSafety の戻り値
 */
export function checkMotorControl(m: Model, push: Push, safetyDriven: Map<string, string[]>, logic: LoadLogic[] = []) {
  const root = (k: string) => m.fixed.find(k);
  const role = (k: string) => m.terminals.get(k)?.terminal.role;
  /** 機器そのもの（コイル）で動く接点 */
  const own = (s: SwitchLink) => !s.link.actor && !s.link.positions && !s.link.safetyContact;
  const isMainPole = (s: SwitchLink) => s.link.switch === 'NO' && own(s) && (role(s.a) === 'line' || role(s.a) === 'load');
  const { inputsOf, stateOf } = liveStates(m);

  /** 人が操作する開閉器（コイルで動くもの・安全リレーなどを除く。照光式のランプは受電端子があってもよい） */
  const manual = (id: string) => {
    const d = m.devices.get(id);
    if (!d || (d.def.category !== 'control' && d.def.category !== 'safety')) return false;
    const elements = d.def.schematic?.elements ?? [];
    return !inputsOf(id).length || (elements.length > 0 && elements.every((e) => e.kind === 'lamp'));
  };

  /** 電源につながっている受電端子の、電位のグループ */
  const liveGroups = (st: State, id: string) => inputsOf(id).map((k) => st.uf.find(root(k))).filter((g) => st.live.has(g));
  /** 受電端子の 2 つ以上に電源が来ている（接点をすべて閉じた状態の判定に使う。相の入れ替えで電位がまとまっても数える） */
  const fed = (st: State, id: string) => liveGroups(st, id).length >= 2;
  /** 受電端子に、別々の電位の電源が来ている */
  const energized = (st: State, id: string) => new Set(liveGroups(st, id)).size >= 2;

  // 主接点を持つ電磁接触器（コイルのあるもの）
  const mains = new Map<string, SwitchLink[]>();
  for (const s of m.switchLinks) {
    if (!isMainPole(s) || m.devices.get(s.device)?.def.category !== 'contactor') continue;
    mains.set(s.device, [...(mains.get(s.device) ?? []), s]);
  }
  const contactors = [...mains.keys()].filter((id) => inputsOf(id).length >= 2);
  const mainRoots = (id: string) => new Set((mains.get(id) ?? []).flatMap((s) => [root(s.a), root(s.b)]));
  /** 主接点の一次側（電源側）・二次側（負荷側）の端子。端子の役割で決める */
  const lineEnd = (s: SwitchLink) => (role(s.a) === 'load' ? s.b : s.a);
  const loadEnd = (s: SwitchLink) => (role(s.a) === 'load' ? s.a : s.b);
  const mainsWired = (id: string) => (mains.get(id) ?? []).some((s) => netIsWired(m, s.a) || netIsWired(m, s.b));

  // 三相の電動機（インバーター・サーボアンプなどの出力から受電するものは除く）
  const motors: { info: DeviceInfo; terminals: string[] }[] = [];
  for (const info of m.devices.values()) {
    const el = info.def.schematic?.elements?.find((e) => e.kind === 'motor' && e.terminals.length === 3);
    if (!el) continue;
    const terminals = el.terminals.map((t) => key(info.device.id, t));
    if (terminals.some((k) => (m.fixedMembers.get(root(k)) ?? []).some((x) => m.supplies.has(x)))) continue;
    motors.push({ info, terminals });
  }
  const motorsOn = (roots: Set<string>) => motors.filter((x) => x.terminals.some((k) => roots.has(root(k))));

  const normal = stateOf((s) => s.link.switch === 'NC');
  const allClosed = stateOf(() => true);
  /** 電磁接触器の主接点だけを、すべて開いた状態 */
  const noMains = stateOf((s) => !(isMainPole(s) && mains.has(s.device)));

  // --- コイルが常に励磁される ---
  for (const id of contactors) {
    if (!mainsWired(id) || !energized(normal, id)) continue;
    // b 接点だけを通る経路があれば、それを原因として言う（停止の b 接点を、運転の a 接点と並列に入れた、など）
    const row = logic.find((l) => l.device === id && l.load === 'coil' && !l.part && l.kind === 'when');
    const idle = row?.terms.find((t) => t.every((x) => x.contact === 'b'));
    // b 接点だけの経路に押しボタンがなければ（サーマルリレー・インタロックの b 接点だけ）、運転の接点そのものがない
    const path = idle?.map((x) => x.text).join(' かつ ');
    const reason = !idle
      ? `運転の接点・出力が、コイルの回路に入っていません。押しボタンの a 接点と自己保持、または PLC の出力で動かすリレーの接点を、コイルの回路に直列に入れます`
      : idle.some((x) => manual(x.device))
        ? `b 接点だけを通る経路があり、何も操作しなくても励磁されます: ${path}。運転ボタンを b 接点につないでいないか、停止ボタンなどの b 接点が運転の a 接点と並列になっていないかを確かめます。運転ボタンは a 接点を使い、停止の b 接点は、運転の a 接点と自己保持の並列に対して、直列に入れます`
        : `コイルの回路に、運転の接点・出力が入っていません（いまの経路: ${path}。b 接点は、何も操作しなくても閉じています）。押しボタンの a 接点と自己保持、または PLC の出力で動かすリレーの接点を、コイルの回路に直列に入れます`;
    push({
      severity: 'warning',
      rule: 'coil-always-on',
      message: `${id}: コイルに、電源を入れると同時に電圧がかかります（${reason}）`,
      devices: [id],
      wires: inputsOf(id).flatMap((k) => m.wiresAt.get(k)?.map((w) => w.id) ?? []),
      key: `coil-always-on:${id}`,
    });
  }

  // --- サーマルリレー（過負荷で切り換わる接点を持つ保護機器） ---
  for (const info of m.devices.values()) {
    const { device, def, r } = info;
    const id = device.id;
    if (def.category !== 'contactor' || def.protectionCurrent === undefined) continue;
    const protects = r.links.filter((l) => l.protects);
    if (!protects.length) continue;
    const hasCoil = inputsOf(id).length > 0;
    // コイルのある機器（電磁開閉器）では、過負荷で動く接点（actor）だけ。サーマルリレー単体では、主回路でない接点すべて
    const trip = m.switchLinks.filter((s) => s.device === id && !isMainPole(s) && (hasCoil ? !!s.link.actor : true));
    const nc = trip.filter((s) => s.link.switch === 'NC');
    if (!nc.length) continue;
    const poleKeys = protects.flatMap((l) => [key(id, l.from), key(id, l.to)]);
    if (!poleKeys.some((k) => netIsWired(m, k))) continue;
    const bothWired = (s: SwitchLink) => netIsWired(m, s.a) && netIsWired(m, s.b);
    const contact = `${nc[0].link.from}-${nc[0].link.to}`;

    // このサーマルリレーと同じ分岐の電磁接触器。同じ母線から取る隣の分岐の接触器は含めない（向きで見分ける）:
    // - 電磁開閉器は、自分自身と、二次側の先に入れた接触器
    // - サーマルリレー単体は、二次側の先に入れた接触器。なければ、一次側のすぐ上の接触器（ふつうの組み合わせ）
    const lineRoots = new Set(protects.map((l) => root(key(id, l.from))));
    const loadRoots = new Set(protects.map((l) => root(key(id, l.to))));
    const down = contactors.filter((c) => c !== id && (mains.get(c) ?? []).some((s) => loadRoots.has(root(lineEnd(s)))));
    const up = contactors.filter((c) => c !== id && (mains.get(c) ?? []).some((s) => lineRoots.has(root(loadEnd(s)))));
    const series = hasCoil ? [...(contactors.includes(id) ? [id] : []), ...down] : down.length ? down : up;
    const safetyCoils = new Set([...safetyDriven.values()].flat());
    if (!nc.some(bothWired)) {
      const no = trip.filter((s) => s.link.switch === 'NO' && bothWired(s));
      // a 接点（過負荷で閉じる）を、コイルの回路に直列に入れていないか: a 接点を開いた（ふだんの）状態で、コイルに電源が届かなくなる
      const normalTrip = stateOf((s) => !no.includes(s));
      const blocked = no.length ? series.filter((c) => fed(allClosed, c) && !fed(normalTrip, c)) : [];
      push({
        severity: no.length && !blocked.length ? 'info' : 'warning',
        rule: 'overload-contact-unused',
        message: blocked.length
          ? `${id}: 過負荷で閉じる a 接点 ${no[0].link.from}-${no[0].link.to} が、${blocked.join('・')} のコイルの回路に直列に入っています。a 接点はふだん開いているので、運転できません（過負荷のときにだけ閉じます）。コイルの回路には、過負荷で開く b 接点 ${contact} を直列に入れます（a 接点は、過負荷の表示灯・PLC の入力に使います）`
          : no.length
            ? `${id}: 過負荷で開く b 接点 ${contact} を使っていません（a 接点で PLC などへ知らせるだけでは、プログラムが止めないかぎり電磁接触器は切れません。${contact} を、電磁接触器のコイルの回路に直列に入れると確実です）`
            : series.length || hasCoil
              ? `${id}: 過負荷で開く b 接点 ${contact} が、どの回路にも入っていません。電動機が過負荷になってサーマルリレーが動作しても、電磁接触器は切れません（${contact} を、電磁接触器のコイルの回路に直列に入れます）`
              : `${id}: 過負荷で開く b 接点 ${contact} が、どの回路にも入っていません。この主回路には電磁接触器がないので、サーマルリレーが動作しても電動機は止まりません（サーマルリレーは、電磁接触器のコイルの回路を切って電動機を止めます。主回路に電磁接触器を入れ、そのコイルの回路に ${contact} を直列に入れます）`,
        devices: [id, ...blocked],
        wires: [],
        key: `overload-contact-unused:${id}`,
      });
    } else {
      // 同じ分岐の電磁接触器（電磁開閉器なら自分自身）のコイルが、b 接点を開くと切れるか
      const open = stateOf((s) => !nc.includes(s));
      const kept = series.filter((c) => fed(allClosed, c) && fed(open, c));
      // b 接点を開くとコイルが切れる接触器の接点を開いていき、分岐の接触器の先（電動機の側）に電源が残るかを見る
      // （接触器を 2 台直列にした主回路は、片方のコイルに入れてあれば止まる）
      let state = open;
      const dropped = new Set<string>();
      for (let i = 0; i < 8; i++) {
        const more = contactors.filter((c) => !dropped.has(c) && fed(allClosed, c) && !fed(state, c));
        if (!more.length) break;
        for (const c of more) dropped.add(c);
        state = stateOf((s) => !nc.includes(s) && !(dropped.has(s.device) && own(s) && s.link.switch === 'NO'));
      }
      // 電磁接触器の主接点をすべて開くと電源が来なくなる端子（接触器の先）。
      // 分岐の接触器だけを開いて調べると、正逆転のように並列の接触器があるとき、相手を通って電源が来たままに見える
      const behind = [...poleKeys, ...series.flatMap((c) => (mains.get(c) ?? []).flatMap((s) => [s.a, s.b]))].filter((k) => !noMains.live.has(noMains.uf.find(root(k))));
      const stillLive = behind.some((k) => state.live.has(state.uf.find(root(k))));
      if (kept.length && stillLive) {
        // b 接点が PLC の入力へ行っていれば、プログラムで止める構成かもしれないので注意にとどめる。そうでなければ警告
        const toPlc = trip.some((x) => [x.a, x.b].some((k) => (m.fixedMembers.get(root(k)) ?? []).some((t) => m.terminals.get(t)?.def.category === 'plc')));
        // 安全出力で切る接触器しかない主回路（運転用の接触器がない）は、そのコイルに入れるのではなく、運転用の接触器を足す
        const onlySafety = kept.every((c) => safetyCoils.has(c));
        push({
          severity: toPlc ? 'info' : 'warning',
          rule: 'overload-contact-bypass',
          message: toPlc
            ? `${id}: 過負荷で開く b 接点 ${contact} が、${kept.join('・')} のコイルの回路に直列に入っていません。サーマルリレーが動作しても、コイルには電圧がかかったままになります（PLC の入力に入れてプログラムで止める構成なら、このままでもかまいません。確実に切るには、コイルの回路に直列に入れます）`
            : onlySafety
              ? `${id}: この主回路には、運転用の電磁接触器がありません（${kept.join('・')} は、安全出力で切る接触器です）。過負荷で b 接点 ${contact} が開いても、電動機は止まりません（${kept.join('・')} の二次側に運転用の電磁接触器を入れ、そのコイルの回路に ${contact} を直列に入れます）`
              : `${id}: 過負荷で開く b 接点 ${contact} が、${kept.join('・')} のコイルの回路に直列に入っていません。サーマルリレーが動作しても、コイルには電圧がかかったままになります（b 接点を、コイルの回路に直列に入れます。表示灯・ランプテストの共通線などを通って、コイルへ回り込む経路がないかも確かめます）`,
          devices: [id, ...kept],
          wires: nc.flatMap((s) => [...wiresOfNet(m, s.a), ...wiresOfNet(m, s.b)]),
          key: `overload-contact-bypass:${id}`,
        });
      }
    }

    // ヒーター呼びと電動機の定格電流
    const heater = resolveNum(def.protectionCurrent, def, device.params);
    const fedMotors = motorsOn(loadRoots);
    if (heater && fedMotors.length === 1) {
      const motor = fedMotors[0].info;
      const current = loadCurrentOf(m, motor);
      if (current && (current < heater * (SETTING_RANGE.min - SETTING_RANGE.margin) || current > heater * SETTING_RANGE.max + 1e-9)) {
        const param = typeof def.protectionCurrent === 'object' ? def.params?.find((p) => p.key === (def.protectionCurrent as { param: string }).param) : undefined;
        const fits = (param?.options ?? [])
          .map((o) => Number(typeof o === 'object' ? o.value : o))
          .filter((v) => Number.isFinite(v) && current >= v * SETTING_RANGE.min && current <= v * SETTING_RANGE.max)
          .sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
        const label = param?.label ?? '整定電流';
        push({
          severity: 'warning',
          rule: 'overload-setting',
          message: `${id}: ${label} ${heater}A は、${motor.device.id} の定格電流 ${current}A に合っていません（${heater}A で整定できるのは、おおよそ ${round(heater * SETTING_RANGE.min)}〜${round(heater * SETTING_RANGE.max)}A です。電動機の定格電流が入る値を選びます${fits.length ? `。${fits[0]}A が合います` : ''}）`,
          devices: [id, motor.device.id],
          wires: [],
          key: `overload-setting:${id}`,
        });
      }
    }
  }

  // --- 押しボタン・非常停止スイッチの b 接点が迂回されている ---
  // 運転中の状態（遮断器・電磁接触器の主接点と、ほかの b 接点が閉じている）で、b 接点の両側が別の経路でつながっていると、押しても回路は切れない
  {
    const running = (x: SwitchLink) => x.link.switch === 'NC' || isMainPole(x);
    /** s の機器の接点を除いた、閉じた接点だけを通る a → b の経路（通る機器の列。同じ電線の上なら空。なければ undefined） */
    const bypass = (s: SwitchLink): string[] | undefined => {
      const from = root(s.a);
      const to = root(s.b);
      if (from === to) return [];
      const next = new Map<string, { to: string; device: string }[]>();
      for (const x of m.switchLinks) {
        if (x.device === s.device || !running(x)) continue;
        const [a, b] = [root(x.a), root(x.b)];
        if (a === b) continue;
        next.set(a, [...(next.get(a) ?? []), { to: b, device: x.device }]);
        next.set(b, [...(next.get(b) ?? []), { to: a, device: x.device }]);
      }
      const came = new Map<string, { from: string; device: string }>();
      const queue = [from];
      for (let i = 0; i < queue.length && !came.has(to); i++) {
        for (const e of next.get(queue[i]) ?? []) {
          if (e.to === from || came.has(e.to)) continue;
          came.set(e.to, { from: queue[i], device: e.device });
          queue.push(e.to);
        }
      }
      if (!came.has(to)) return undefined;
      const path: string[] = [];
      for (let at = to; at !== from; at = came.get(at)!.from) path.unshift(came.get(at)!.device);
      return path.filter((d, i) => d !== path[i - 1]);
    };
    const seen = new Set<string>();
    for (const s of m.switchLinks) {
      if (s.link.switch !== 'NC' || !own(s) || !manual(s.device)) continue;
      if (!netIsWired(m, s.a) || !netIsWired(m, s.b)) continue;
      const path = bypass(s);
      if (!path) continue;
      const k = `nc-contact-bypass:${s.device}:${s.link.from}-${s.link.to}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const contact = `${s.link.from}-${s.link.to}`;
      push({
        severity: 'warning',
        rule: 'nc-contact-bypass',
        message: path.length
          ? `${s.device}: b 接点 ${contact} を開いても、両側が別の経路（${path.join(' → ')} を通る）でつながったままです。押しても回路は切れません（このボタンを通らずに電源へつないだ電線がないか確かめます）`
          : `${s.device}: b 接点 ${contact} の両側が、このボタンを通らない電線でつながっています（遮断器・サーキットプロテクタを通る経路も含みます）。押しても回路は切れません（ボタンの先へ、電源から直接つないだ電線がないか確かめます）`,
        devices: [s.device, ...path],
        wires: [...new Set([s.a, s.b].flatMap((t) => m.wiresAt.get(t)?.map((w) => w.id) ?? []))],
        key: k,
      });
    }
  }

  // --- 非常停止・安全機器の状態が、PLC の入力に入っているか ---
  // PLC の出力でコイル（リレー・接触器・電磁弁）を動かしているのに、非常停止で止まったことが PLC に分からないと、
  // 出力が入ったままになり、解除・リセットしたときに再び動く
  {
    const plcOut = (x: { id: string; device: string }) => x.id.startsWith('out:') && m.devices.get(x.device)?.def.category === 'plc';
    const driven = logic.filter((l) => l.load === 'coil' && l.kind === 'when' && l.terms.some((t) => t.some(plcOut)));
    const wired = (id: string) => m.switchLinks.some((s) => s.device === id && netIsWired(m, s.a) && netIsWired(m, s.b));
    const estops = [...m.devices.values()].filter((d) => ['emergency', 'pull'].includes(d.def.schematic?.actuator ?? '') && wired(d.device.id)).map((d) => d.device.id);
    // セーフティリレーユニットなど（コイル・電源で動く安全機器で、接点の出力があるもの）
    const relays = [...m.devices.values()].filter((d) => d.def.category === 'safety' && !manual(d.device.id) && wired(d.device.id)).map((d) => d.device.id);
    const plcs = [...m.devices.values()].filter((d) => d.def.category === 'plc');
    const points = plcs.flatMap((d) => [...d.r.terminals, ...d.r.pins].filter((t) => t.signal?.dir === 'in' && !functionsOf(t).length).map((t) => key(d.device.id, t.id)));
    if (driven.length && (estops.length || relays.length)) {
      // 非常停止・安全機器と、その接点がなければ励磁されないコイル
      const rows = new Map(logic.filter((l) => l.load === 'coil' && l.kind === 'when' && !l.part).map((l) => [l.device, l] as const));
      const stops = new Set([...estops, ...relays]);
      for (let changed = true; changed; ) {
        changed = false;
        for (const [id, l] of rows) {
          if (stops.has(id) || !l.terms.every((t) => t.some((x) => !x.actor && stops.has(x.device)))) continue;
          stops.add(id);
          changed = true;
        }
      }
      const rel = new Set(relays);
      const es = new Set(estops);
      // 運転中（非常停止を押していない・安全出力が入っている）と、止まったときとで、接点の状態を入れ替える
      const at = (stopped: boolean) =>
        stateOf((s) => {
          if (es.has(s.device)) return (s.link.switch === 'NC') !== stopped;
          if (rel.has(s.device)) return (s.link.switch === 'NC') === stopped;
          if (stops.has(s.device) && own(s)) return (s.link.switch === 'NC') === stopped;
          return true;
        }, stopped ? rel : undefined);
      const [run, halt] = [at(false), at(true)];
      const lit = (st: State, k: string) => st.live.has(st.uf.find(root(k)));
      // PLC の電源が非常停止で切れるなら、出力も切れる
      const plcKept = plcs.some((d) => fed(halt, d.device.id));
      if (plcKept && !points.some((k) => netIsWired(m, k) && lit(run, k) !== lit(halt, k))) {
        const who = estops.length ? `非常停止 ${estops.join('・')}` : `安全機器 ${relays.join('・')}`;
        const loads = [...new Set(driven.map((l) => l.device))];
        const how = relays.length ? `${relays.join('・')} の補助接点か、安全出力で切る接触器の補助接点` : `${estops.join('・')} の空いている接点`;
        push({
          severity: 'info',
          rule: 'estop-not-to-plc',
          message: `${who} の状態が、PLC の入力に入っていません。PLC は止まったことが分からないので、出力（${loads.slice(0, 4).join('・')}${loads.length > 4 ? ' など' : ''}）を入れたままにすると、解除・リセットしたときに再び動くことがあります（${how}を PLC の入力につなぎ、プログラムで、止まっている間は出力を切ります）`,
          devices: [...plcs.map((d) => d.device.id), ...estops, ...relays],
          wires: [],
          key: 'estop-not-to-plc',
        });
      }
    }
  }

  // --- 安全出力（非常停止など）で電動機が切れるか ---
  const safetyContactors = new Set([...safetyDriven.values()].flat().filter((id) => mains.has(id)));
  if (!safetyContactors.size) return;
  const owners = new Set([...safetyDriven].filter(([, ids]) => ids.some((id) => safetyContactors.has(id))).map(([id]) => id));
  const ownerNames = [...owners].join('・');
  const stopped = stateOf((s) => {
    if (safetyContactors.has(s.device) && own(s) && s.link.switch === 'NO') return false;
    if (owners.has(s.device) && s.link.switch !== 'NC') return false;
    return true;
  }, owners);
  const cutBy = [...safetyContactors].join('・');

  const bypassed = motors.filter((x) => x.terminals.filter((k) => allClosed.live.has(allClosed.uf.find(root(k)))).length >= 2 && x.terminals.filter((k) => stopped.live.has(stopped.uf.find(root(k)))).length >= 2);
  for (const { info } of bypassed) {
    const id = info.device.id;
    push({
      severity: 'warning',
      rule: 'estop-bypass',
      message: `${id}: ${ownerNames} の安全出力が切れても、電源につながったままです（${ownerNames} が切る接触器 ${cutBy} を通らない経路があります。電動機の主回路は、${cutBy} の二次側から取ります）`,
      devices: [id, ...owners, ...safetyContactors],
      wires: [],
      key: `estop-bypass:${id}`,
    });
  }
  if (bypassed.length) return;

  // --- リセットしただけで回る電動機 ---
  // 安全出力が入り、押しボタン・PLC の出力はどれも操作していない状態で、励磁されるコイルを順に求める（その接点でさらに励磁されるコイルも追う）
  const coils = [...new Set(m.switchLinks.filter((s) => own(s) && (s.link.switch === 'NO' || s.link.switch === 'NC')).map((s) => s.device))].filter((id) => !owners.has(id) && inputsOf(id).length >= 2);
  let on = new Set<string>();
  let afterReset = normal;
  for (let i = 0; i < 12; i++) {
    const picked = on;
    afterReset = stateOf((s) => {
      if (owners.has(s.device)) return s.link.switch !== 'NC';
      if (own(s) && picked.has(s.device)) return s.link.switch === 'NO';
      return s.link.switch === 'NC';
    });
    const st = afterReset;
    const next = new Set(coils.filter((id) => energized(st, id)));
    if (next.size === on.size && [...next].every((id) => on.has(id))) break;
    on = next;
  }
  for (const { info, terminals } of motors) {
    if (terminals.filter((k) => afterReset.live.has(afterReset.uf.find(root(k)))).length < 2) continue;
    const id = info.device.id;
    push({
      severity: 'warning',
      rule: 'estop-reset-start',
      message: `${id}: ${ownerNames} の安全出力が入っただけで（リセットしただけで）、電源がつながって回ります。非常停止の解除・リセットでは機械を動かさず、起動は別の操作にします（${cutBy} の二次側に運転用の電磁接触器を入れ、運転ボタンと自己保持、または PLC の出力で動かします）`,
      devices: [id, ...owners, ...safetyContactors],
      wires: [],
      key: `estop-reset-start:${id}`,
    });
  }

  for (const id of contactors) {
    if (safetyContactors.has(id) || !motorsOn(mainRoots(id)).length || !fed(stopped, id)) continue;
    // 安全出力が切れ、ボタン・PLC の出力はどれも操作していない状態で、この接触器が入ったまま（自己保持）になるか。
    // 配線だけで保持されるなら、解除・リセットで必ず再び動くので警告。PLC の出力・ほかの条件で保持されるなら、プログラムしだいなので注意
    const latched = energized(
      stateOf((s) => {
        if (safetyContactors.has(s.device) && own(s) && s.link.switch === 'NO') return false;
        if (owners.has(s.device)) return s.link.switch === 'NC';
        if (s.device === id && own(s)) return s.link.switch === 'NO';
        return s.link.switch === 'NC';
      }, owners),
      id,
    );
    push({
      severity: latched ? 'warning' : 'info',
      rule: 'estop-restart',
      message: latched
        ? `${id}: ${ownerNames} の安全出力が切れても、コイルは自己保持で入ったままになります（操作回路の電源が、非常停止で切れません）。非常停止を解除・リセットすると、電動機が再び動きます（操作回路の電源を ${cutBy} の二次側から取ります）`
        : `${id}: ${ownerNames} の安全出力が切れても、コイルの回路には電圧が残ります。自己保持や出力が入ったままだと、非常停止を解除したときに電動機が再び動きます（操作回路の電源を ${cutBy} の二次側から取るか、${cutBy} の補助 a 接点を自己保持の回路に直列に入れます。PLC で動かす場合は、非常停止の間に出力を切ります）`,
      devices: [id, ...owners],
      wires: [],
      key: `estop-restart:${id}`,
    });
  }
}
