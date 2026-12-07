/**
 * 配線のまとまりのチェック: 配線していない機器（device-unwired）と、同じ線に付いた違う線番（wire-no-mismatch）。
 */
import { key, UnionFind, type CheckIssue, type Model, type Push } from './model';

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
  const line = new UnionFind();
  for (const w of m.wires) line.union(key(w.from.device, w.from.terminal), key(w.to.device, w.to.terminal));
  for (const [a, b] of m.labelLinks) line.union(a, b);
  for (const [a, b] of m.cablePairs) line.union(a, b);
  for (const { device, def, r } of m.devices.values()) {
    if (def.category !== 'terminal') continue;
    for (const l of r.links) if (!l.switch) line.union(key(device.id, l.from), key(device.id, l.to));
  }
  const groups = new Map<string, typeof m.wires>();
  for (const w of m.wires) {
    if (!w.wireNo) continue;
    const g = line.find(key(w.from.device, w.from.terminal));
    groups.set(g, [...(groups.get(g) ?? []), w]);
  }
  for (const [g, wires] of groups) {
    const numbers = [...new Set(wires.map((w) => w.wireNo!))];
    if (numbers.length < 2) continue;
    // 電線 ID は文に書かない（配線言語では、いちばん後ろに書いた電線の行を指し、ほかを「関連」に出す）
    push({
      severity: 'info',
      rule: 'wire-no-mismatch',
      message: `同じ線（共締め・端子台・リンクでつながった範囲）に違う線番 ${numbers.slice(0, 6).join('・')}${numbers.length > 6 ? ' など' : ''} が付いています`,
      devices: [],
      wires: wires.map((w) => w.id),
      key: `wire-no-mismatch:${g}`,
    });
  }
}
