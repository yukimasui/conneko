/**
 * 図面データ（Diagram）を配線言語（.cnk）のソースにする（compile.ts の逆）。
 *
 * - 機器はシートごとに宣言の順で、装着したユニットは親のブロックの中に書く
 * - 電線は「種類・太さ・色」が同じものを wire ブロックにまとめ、同じ 2 台の間に並ぶ電線は `A.[…] -- B.[…]` に、
 *   同じ線番で端子から端子へ続く電線（渡り配線）は `A -- B -- C` にまとめる
 * - リンク（シート間の接続記号）は機器として宣言せず、電線の端に `<名前>` と書く
 * - 図面の設定は先頭に、動きの期待（expect）は最後に書く
 *
 * 機器の位置・電線の曲がり・展開図の配置は書かない（positions を指定すれば機器の位置だけ `at x,y` で書く）。
 */
import { CABLE_WIRE_TYPE, isTube, sheetOf, sheetsOf, type Diagram, type DiagramDevice, type DiagramWire, type TerminalRef } from '../model/diagram';
import type { DeviceDefinition } from '../devices/types';
import { quoteString, quoteWord } from './lexer';

type DefLookup = (type: string) => DeviceDefinition | undefined;

export interface PrintOptions {
  lookup: DefLookup;
  /** 機器の位置を `at x,y` で書く（元の図面なしで配置を保つとき） */
  positions?: boolean;
}

/** 1 つの文にまとめる電線の本数・端子の数の上限（行が長くなりすぎないように） */
const MAX_VECTOR = 12;
const MAX_CHAIN = 6;

const NUMERIC = /^-?\d+(\.\d+)?$/;

export function printDiagram(d: Diagram, options: PrintOptions): string {
  const { lookup } = options;
  const byId = new Map(d.devices.map((x) => [x.id, x]));
  const linkName = (x: DiagramDevice | undefined): string | undefined => {
    const label = x && lookup(x.type)?.netLabel;
    if (!x || !label) return undefined;
    const name = String(x.params?.[label.param] ?? '').trim();
    return name && !/[>\n]/.test(name) ? name : undefined;
  };
  const isLink = (id: string) => !!lookup(byId.get(id)?.type ?? '')?.netLabel;
  // 同じ端子と同じリンクを結ぶ、属性も同じ電線の重なりは 1 本にする
  // （シートをまたぐ電線をリンクに置き換えると、同じ端子から出る電線の数だけ重なってできる。「この端子はこのリンクにつながる」の意味は 1 本で足りる）
  const seenLinkWires = new Set<string>();
  const allWires = d.wires.filter((w) => {
    if (!isLink(w.from.device) && !isLink(w.to.device)) return true;
    const ends = [`${w.from.device}.${w.from.terminal}`, `${w.to.device}.${w.to.terminal}`].sort();
    const k = JSON.stringify([...ends, w.wireNo ?? '', w.wireType, w.sizeSq, w.color, w.tubeOD ?? '', w.cable ?? '', w.fromTermination ?? '', w.toTermination ?? '']);
    return !seenLinkWires.has(k) && !!seenLinkWires.add(k);
  });
  const wireCount = new Map<string, number>();
  for (const w of allWires) for (const id of new Set([w.from.device, w.to.device])) wireCount.set(id, (wireCount.get(id) ?? 0) + 1);
  /**
   * `<名前>` と書くリンク: 名前があり、電線が 1 本だけつながっているもの。
   * `<名前>` は書いた 1 か所ごとに 1 つのリンクになるので、電線が 2 本以上つながるリンク（と、名前のない・電線のないリンク）は
   * 機器として宣言し、`LK1.T` のように端子で書く（1 つのリンクのまま読み直せるように）
   */
  const sugar = new Set(d.devices.filter((x) => linkName(x) !== undefined && wireCount.get(x.id) === 1).map((x) => x.id));

  const out: string[] = [];
  const s = d.settings ?? {};
  if (s.title) out.push(`title ${quoteString(s.title)}`);
  if (s.author) out.push(`author ${quoteString(s.author)}`);
  if (s.revision) out.push(`revision ${quoteString(s.revision)}`);
  if (s.requiredPL) out.push(`requiredPL ${s.requiredPL}`);
  if (s.tubeRoll) out.push(`tubeRoll ${s.tubeRoll}`);
  for (const step of s.operation ?? []) {
    const off = (step.off ?? []).map(quoteWord);
    out.push(`operation ${quoteString(step.name)} ${step.seconds}s${off.length ? ` off ${off.join(', ')}` : ''}`);
  }
  if (out.length) out.push('');

  const paramText = (def: DeviceDefinition | undefined, key: string, v: number | string): string => {
    if (typeof v === 'number') return String(v);
    const pd = def?.params?.find((p) => p.key === key);
    // 数字に見える文字列は、選択肢から選ぶパラメータ以外では引用符で囲む（数値として読まれないように）
    if (NUMERIC.test(v) && !(pd && pd.input !== 'text')) return quoteString(v);
    return quoteWord(v);
  };

  const declaration = (x: DiagramDevice, standalone: boolean): string => {
    const def = lookup(x.type);
    const params = Object.entries(x.params ?? {}).filter(([, v]) => typeof v === 'number' || typeof v === 'string');
    let line = `${quoteWord(x.id)} = ${x.type}`;
    if (params.length) line += `(${params.map(([k, v]) => `${k}=${paramText(def, k, v)}`).join(', ')})`;
    if (x.note) line += ` ${quoteString(x.note)}`;
    if (standalone && x.mount) line += ` on ${quoteWord(x.mount.device)} slot ${x.mount.slot}`;
    if (options.positions && !x.mount) line += ` at ${Math.round(x.x)},${Math.round(x.y)}`;
    return line;
  };

  const endpoint = (r: TerminalRef): string => {
    const name = sugar.has(r.device) ? linkName(byId.get(r.device)) : undefined;
    return name !== undefined ? `<${name}>` : `${quoteWord(r.device)}.${quoteWord(r.terminal)}`;
  };

  /** wire ブロックの見出しにする属性（種類・太さ・色。チューブは種類・外径・色） */
  const blockAttrs = (w: DiagramWire): string => {
    if (w.wireType === CABLE_WIRE_TYPE) return '';
    if (isTube(w)) return [w.wireType, w.tubeOD ? `${w.tubeOD}mm` : '', w.color].filter(Boolean).join(' ');
    return `${w.wireType} ${w.sizeSq}sq ${w.color}`;
  };
  /** 文の後ろに書く属性（端末処理・ケーブルの種類） */
  const trailing = (w: DiagramWire): string => {
    const parts: string[] = [];
    if (w.cable) parts.push(`cable=${quoteWord(w.cable)}`);
    if (w.fromTermination && w.fromTermination === w.toTermination) parts.push(w.fromTermination);
    else {
      if (w.fromTermination) parts.push(`from=${w.fromTermination}`);
      if (w.toTermination) parts.push(`to=${w.toTermination}`);
    }
    return parts.join(' ');
  };

  const printWires = (wires: DiagramWire[], indent: string) => {
    const groups = new Map<string, DiagramWire[]>();
    for (const w of wires) {
      const k = blockAttrs(w);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(w);
    }
    for (const [attrs, group] of groups) {
      const inner = attrs ? `${indent}  ` : indent;
      const lines = statements(group).map((line) => `${inner}${line}`);
      out.push('');
      if (attrs) out.push(`${indent}wire ${attrs} {`, ...lines, `${indent}}`);
      else out.push(...lines);
    }
  };

  /** 電線の並びを文にする（並んだ電線・渡り配線をまとめる） */
  const statements = (wires: DiagramWire[]): string[] => {
    type Unit = { wires: DiagramWire[]; kind: 'single' | 'vector' | 'chain' };
    const units: Unit[] = [];
    const isLinkEnd = (w: DiagramWire) => sugar.has(w.from.device) || sugar.has(w.to.device);
    for (const w of wires) {
      const u = units[units.length - 1];
      const prev = u?.wires[u.wires.length - 1];
      const first = u?.wires[0];
      if (u && prev && first && trailing(prev) === trailing(w) && !isLinkEnd(w) && !isLinkEnd(prev)) {
        // 同じ 2 台の間に並ぶ電線（線番はすべてあるか、すべてないか）
        const pairs = new Set(u.wires.map((x) => `${x.from.terminal}|${x.to.terminal}`));
        if (
          u.kind !== 'chain' &&
          u.wires.length < MAX_VECTOR &&
          w.from.device === first.from.device &&
          w.to.device === first.to.device &&
          w.from.device !== w.to.device &&
          !!w.wireNo === !!first.wireNo &&
          !pairs.has(`${w.from.terminal}|${w.to.terminal}`) &&
          !u.wires.some((x) => x.from.terminal === w.from.terminal || x.to.terminal === w.to.terminal)
        ) {
          u.wires.push(w);
          u.kind = 'vector';
          continue;
        }
        // 同じ線番で、前の電線の終わりの端子から続く電線（渡り配線）
        if (u.kind !== 'vector' && u.wires.length < MAX_CHAIN - 1 && (w.wireNo ?? '') === (first.wireNo ?? '') && prev.to.device === w.from.device && prev.to.terminal === w.from.terminal) {
          const visited = new Set(u.wires.flatMap((x) => [endpoint(x.from), endpoint(x.to)]));
          if (!visited.has(endpoint(w.to))) {
            u.wires.push(w);
            u.kind = 'chain';
            continue;
          }
        }
      }
      units.push({ wires: [w], kind: 'single' });
    }
    return units.map((u) => {
      const first = u.wires[0];
      const tail = trailing(first);
      let label = first.wireNo ? `${quoteWord(first.wireNo)}: ` : '';
      // リンクにつなぐ電線・ケーブルは、線番を書かなければリンクの名前が線番になる。同じなら省き、線番がなければ "" と書く
      const link = u.kind === 'single' && !isTube(first) ? (linkName(sugar.has(first.from.device) ? byId.get(first.from.device) : undefined) ?? linkName(sugar.has(first.to.device) ? byId.get(first.to.device) : undefined)) : undefined;
      if (link !== undefined) label = first.wireNo === link ? '' : first.wireNo ? label : '"": ';
      let body: string;
      if (u.kind === 'vector') {
        const numbers = u.wires.map((x) => x.wireNo ?? '');
        if (first.wireNo && new Set(numbers).size > 1) label = `[${numbers.map(quoteWord).join(', ')}]: `;
        const side = (pick: (w: DiagramWire) => TerminalRef) => `${quoteWord(pick(first).device)}.[${u.wires.map((x) => quoteWord(pick(x).terminal)).join(', ')}]`;
        body = `${side((x) => x.from)} -- ${side((x) => x.to)}`;
      } else {
        body = [endpoint(first.from), ...u.wires.map((x) => endpoint(x.to))].join(' -- ');
      }
      return `${label}${body}${tail ? ` ${tail}` : ''}`;
    });
  };

  const sheets = sheetsOf(d);
  const single = !d.sheets?.length;
  for (const sheet of sheets) {
    const indent = single ? '' : '  ';
    if (!single) out.push(`sheet ${quoteWord(sheet.id)} ${quoteString(sheet.name)} {`);
    const members = d.devices.filter((x) => sheetOf(d, x) === sheet.id);
    const inSheet = new Set(members.map((x) => x.id));
    // 親のブロックの中に書くのは、同じシートの、それ自身は装着されていない機器に装着したユニットだけ。
    // それ以外（別のシートの親、装着したユニットへの装着、互いに装着し合う誤ったデータ）は `on 親 slot n` を付けて単独で書く
    const isChild = (x: DiagramDevice) => !!x.mount && x.mount.device !== x.id && inSheet.has(x.mount.device) && !byId.get(x.mount.device)?.mount;
    for (const x of members) {
      if (sugar.has(x.id) || isChild(x)) continue;
      const children = members.filter((c) => isChild(c) && c.mount!.device === x.id).sort((a, b) => a.mount!.slot - b.mount!.slot);
      const head = `${indent}${declaration(x, true)}`;
      if (!children.length) {
        out.push(head);
        continue;
      }
      out.push(`${head} {`);
      let expected = 1;
      for (const c of children) {
        out.push(`${indent}  ${declaration(c, false)}${c.mount!.slot !== expected ? ` slot ${c.mount!.slot}` : ''}`);
        expected = c.mount!.slot + 1;
      }
      out.push(`${indent}}`);
    }
    const comments = members.flatMap((x) => Object.entries(x.comments ?? {}).map(([terminal, text]) => `${indent}comment ${quoteWord(x.id)}.${quoteWord(terminal)} ${quoteString(text)}`));
    if (comments.length) out.push('', ...comments);
    // 電線は from 側の機器のシートに書く（リンクに置き換えたあとの図面では、両端は同じシートにある）
    const wires = allWires.filter((w) => {
      const a = byId.get(w.from.device) ?? byId.get(w.to.device);
      return a ? sheetOf(d, a) === sheet.id : sheet === sheets[0];
    });
    printWires(wires, indent);
    if (!single) out.push('}', '');
  }

  // 動きの期待（機器・電線のあとに書く。操作と、そのあとの状態を 1 行ずつ）
  for (const e of s.expect ?? []) {
    const op = (o: string) => {
      const m = /^([+-]?)([^=]+)(?:=(.+))?$/.exec(o);
      return m ? `${m[1]}${quoteWord(m[2])}${m[3] !== undefined ? `=${quoteWord(m[3])}` : ''}` : quoteWord(o);
    };
    out.push('', `expect ${quoteString(e.name)} {`);
    for (const step of e.steps) {
      const sees = Object.entries(step.see).map(([name, state]) => `${quoteWord(name)} ${state}`);
      out.push(`  ${[...step.do.map(op), '=>'].join(' ')} ${sees.join(', ')}`);
    }
    out.push('}');
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return `${out.join('\n')}\n`;
}
