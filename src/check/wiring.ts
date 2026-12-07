/**
 * 配線のまとまりのチェック: 配線していない機器（device-unwired）、同じ線に付いた違う線番（wire-no-mismatch）、
 * PLC の入出力の電線の線番が別の入出力点の番号になっている（io-wire-no）。
 */
import { ioHosts, ioSystem } from '../model/io';
import { key, UnionFind, type CheckIssue, type DefLookup, type Model, type Push } from './model';

/** これらの指摘が出ている機器には、device-unwired を重ねて出さない */
const UNCONNECTED_RULES = ['unconnected', 'connector-unconnected', 'air-unconnected', 'ground-missing'];

/**
 * 電線・ケーブル・チューブが 1 本もつながっていない機器（宣言だけして配線し忘れた機器）。
 * リンク・端子のない機器・ほかの機器に装着したユニットは除く。装着したユニットのどれかに配線があれば、親も配線済みとみなす。
 * 未接続の端子の指摘（unconnected など）がすでに出ている機器には出さない
 */
export function checkUnwiredDevices(m: Model, push: Push, issues: readonly CheckIssue[]) {
  const wired = new Set<string>();
  for (const w of m.diagram.wires) {
    wired.add(w.from.device);
    wired.add(w.to.device);
  }
  const reported = new Set(issues.filter((i) => UNCONNECTED_RULES.includes(i.rule)).flatMap((i) => i.devices));
  for (const { device, def, r } of m.devices.values()) {
    if (def.netLabel || device.mount || !r.terminals.length) continue;
    if (wired.has(device.id) || reported.has(device.id)) continue;
    const family = m.diagram.devices.filter((x) => x.mount?.device === device.id);
    if (family.some((x) => wired.has(x.id))) continue;
    push({
      severity: 'warning',
      rule: 'device-unwired',
      message: `${device.id}（${def.name}）: 電線・ケーブル・チューブが 1 本もつながっていません`,
      devices: [device.id],
      wires: [],
      key: `device-unwired:${device.id}`,
    });
  }
}

/** 同じ 1 本の線とみなせる範囲（下の checkWireNoMismatch の説明）でつなぐ */
function wireLines(m: Model): UnionFind {
  const line = new UnionFind();
  for (const w of m.wires) line.union(key(w.from.device, w.from.terminal), key(w.to.device, w.to.terminal));
  for (const [a, b] of m.labelLinks) line.union(a, b);
  for (const [a, b] of m.cablePairs) line.union(a, b);
  for (const { device, def, r } of m.devices.values()) {
    if (def.category !== 'terminal') continue;
    for (const l of r.links) if (!l.switch) line.union(key(device.id, l.from), key(device.id, l.to));
  }
  return line;
}

/**
 * 同じ 1 本の線とみなせる範囲にある電線に、違う線番が付いている（線番のない電線は対象外）。
 *
 * 「同じ 1 本の線」は、次でつながる範囲（機器の中を通った先は別の線とする。ブレーカー・接点・コイル・ヒューズ・ヒーターなど）:
 * - 同じ端子への共締め（電線の両端）
 * - 同じ名前のリンク
 * - ケーブルのピン対ピン
 * - 端子台（分類 terminal。変換端子台・中継端子台など）の中の常時導通
 */
export function checkWireNoMismatch(m: Model, push: Push) {
  const line = wireLines(m);
  const groups = new Map<string, typeof m.wires>();
  for (const w of m.wires) {
    if (!w.wireNo) continue;
    const g = line.find(key(w.from.device, w.from.terminal));
    groups.set(g, [...(groups.get(g) ?? []), w]);
  }
  for (const [g, wires] of groups) {
    const numbers = [...new Set(wires.map((w) => w.wireNo!))];
    if (numbers.length < 2) continue;
    // そろえる先の例: いちばん多くの電線に付いている線番（同数なら先に書いたもの）
    const count = (n: string) => wires.filter((w) => w.wireNo === n).length;
    const major = numbers.reduce((a, b) => (count(b) > count(a) ? b : a));
    // 電線 ID は文に書かない（配線言語では、いちばん後ろに書いた電線の行を指し、ほかを「関連」に出す）
    push({
      severity: 'info',
      rule: 'wire-no-mismatch',
      message: `同じ線（共締め・端子台・リンクでつながった範囲）に違う線番 ${numbers.slice(0, 6).join('・')}${numbers.length > 6 ? ' など' : ''} が付いています（分岐した電線にも同じ線番を付けます。どれか 1 つにそろえてください。例: ${major} に）`,
      devices: [],
      wires: wires.map((w) => w.id),
      key: `wire-no-mismatch:${g}`,
    });
  }
}

/**
 * PLC の入出力の電線は、線番を入出力番号にする慣習がある。ある線（checkWireNoMismatch と同じ範囲）につながる入出力点がちょうど 1 つ（番号 A）で、
 * その線の電線の線番が、同じ PLC の別の入出力点の番号（B）になっているとき、注意を出す（変換端子台の端子の取り違えに気づける）。
 * 線番が A と同じ・どの入出力番号でもない電線は対象外
 */
export function checkIoWireNo(m: Model, push: Push, lookup: DefLookup) {
  const hosts = ioHosts(m.diagram, lookup);
  if (!hosts.length) return;
  const line = wireLines(m);
  for (const host of hosts) {
    const points = (ioSystem(m.diagram, host, lookup)?.units ?? []).flatMap((u) => u.points);
    const byAddress = new Set(points.map((p) => p.address));
    // 線 → その線につながる入出力点
    const pointsOf = new Map<string, typeof points>();
    for (const p of points) {
      const g = line.find(key(p.device, p.terminal));
      pointsOf.set(g, [...(pointsOf.get(g) ?? []), p]);
    }
    for (const [g, ps] of pointsOf) {
      if (ps.length !== 1) continue;
      const a = ps[0].address;
      const bad = new Map<string, string[]>();
      for (const w of m.wires) {
        if (!w.wireNo || w.wireNo === a || !byAddress.has(w.wireNo) || line.find(key(w.from.device, w.from.terminal)) !== g) continue;
        bad.set(w.wireNo, [...(bad.get(w.wireNo) ?? []), w.id]);
      }
      for (const [no, wires] of bad) {
        push({
          severity: 'info',
          rule: 'io-wire-no',
          message: `線番 ${no} は別の入出力点の番号です（この線は ${a} につながっています）`,
          devices: [],
          wires,
          key: `io-wire-no:${g}:${no}`,
        });
      }
    }
  }
}
