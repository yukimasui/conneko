/**
 * 回路テンプレートを、いま開いている図面へ入れる（画面には依存しない）。
 *
 * - 機器名・線番のぶつかりは insertFragment が付け替える。電源のリンク（R1・P24・SUP など）は同じ名前のまま（共有するのが正しい）。
 * - PLC の入出力番号のリンク（R000・R201 など）は、入れるたびに空いている番号へ付け替える（2 個目のセンサーが R001 へつながるように）。
 *   PLC 本体のテンプレート（ioHost）は、入出力点そのものを用意する側なので付け替えない。
 * - 電動機の回路（fallback のあるテンプレート）は、非常停止の回路のリンクが図面にまだなければ、主幹の二次側・制御電源のリンクへ付け替える。
 * - 入れたあと、テンプレートが期待するのに図面にまだ相手がいないリンクを知らせる。
 */
import type { DeviceDefinition } from '../devices/types';
import { compile } from '../lang/compile';
import type { Diagram, DiagramDevice } from '../model/diagram';
import { extractFragment, insertFragment, type Fragment } from '../model/fragment';
import { compareAddress, ioHosts, ioSystem } from '../model/io';
import { circuitTemplates } from './index';
import type { CircuitTemplate } from './types';

export interface InsertTemplateOptions {
  at: { x: number; y: number };
  sheet?: string;
  lookup: (type: string) => DeviceDefinition | undefined;
  defs: DeviceDefinition[];
}

export interface InsertTemplateResult {
  diagram: Diagram;
  /** 入れた機器の ID（付け替えたあと） */
  added: string[];
  /** リンク名を付け替えたもの（元の名前 → 新しい名前）。入出力番号と、代わりのリンク（fallback）へ付け替えたもの */
  remapped: Map<string, string>;
  /** 代わりのリンク（template.fallback）へ付け替えたか */
  usedFallback: boolean;
  /** この回路が期待するのに、図面にまだ相手がいないリンク名と、それを用意するテンプレート */
  missing: { name: string; providers: { id: string; name: string }[] }[];
  /** 利用者に見せる 1〜2 行の案内 */
  message: string;
}

type Lookup = InsertTemplateOptions['lookup'];

/** 入出力番号の形（英字 1〜2 字 + 数字 3 桁以上。R000、X001、Y010 など） */
const IO_NAME = /^[A-Za-z]{1,2}\d{3,}$/;
export const isIoName = (name: string) => IO_NAME.test(name);

/** リンクの名前（機器定義の netLabel のパラメータ）。リンクでなければ undefined */
function linkNameOf(lookup: Lookup, d: DiagramDevice): string | undefined {
  const nl = lookup(d.type)?.netLabel;
  return nl ? String(d.params?.[nl.param] ?? '').trim() : undefined;
}

/** 図面のリンクを、名前ごとに数える */
function countLinks(devices: DiagramDevice[], lookup: Lookup): Map<string, number> {
  const counts = new Map<string, number>();
  for (const d of devices) {
    const n = linkNameOf(lookup, d);
    if (n) counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  return counts;
}

/** 名前の末尾の数字を n にする（桁はそろえる） */
const withNumber = (name: string, n: number) => {
  const m = /^(.*?)(\d+)$/.exec(name)!;
  return m[1] + String(n).padStart(m[2].length, '0');
};

/** コンパイルして図面にする。誤りがあれば例外 */
function compileTemplate(t: CircuitTemplate, options: InsertTemplateOptions): Diagram {
  const r = compile(t.source, { lookup: options.lookup, defs: options.defs });
  if (!r.ok) {
    const errs = r.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code}: ${d.message}`);
    throw new Error(`テンプレート「${t.id}」をコンパイルできません: ${errs.join(' / ')}`);
  }
  return r.diagram;
}

/**
 * PLC 側だけが待っている入出力点の番号（その番号のリンクが入出力点につながっていて、相手の機器がまだない）。
 * 図面の入出力の表（ioSystem）から求めるので、PLC・変換端子台の機種やテンプレートで作ったかどうかによらない。
 * 先に入れたセンサー側のリンク（PLC がまだない図面の R000 など）は、入出力点につながっていないので入らない。
 */
function waitingPoints(diagram: Diagram, lookup: Lookup): Map<string, 'in' | 'out'> {
  const points = new Map<string, 'in' | 'out'>();
  for (const host of ioHosts(diagram, lookup)) {
    for (const unit of ioSystem(diagram, host, lookup)?.units ?? []) {
      for (const p of unit.points) {
        if (!p.connections.length && p.via.includes(`リンク ${p.address}`)) points.set(p.address, p.dir);
      }
    }
  }
  return points;
}

/** 入出力のリンク名の付け替え先を決める（元の名前 → 新しい名前。変わらないものは入れない） */
function planRemap(diagram: Diagram, template: CircuitTemplate, options: InsertTemplateOptions): Map<string, string> {
  const remap = new Map<string, string>();
  if (template.ioHost) return remap;
  const names = [...new Set([...template.needs, ...template.provides])].filter(isIoName);
  if (!names.length) return remap;

  const { lookup } = options;
  const counts = countLinks(diagram.devices, lookup);
  // PLC 側だけが待っている点（相手の機器がまだない入出力点のリンク）
  const hostLone = waitingPoints(diagram, lookup);

  const taken = new Set<string>(); // 同じ回で使った番号
  for (const name of names) {
    // 元の番号がそのまま空いている（PLC 側が待っている点か、図面にまだない）なら付け替えない
    const free = (n: string) => !taken.has(n) && (hostLone.has(n) || !counts.has(n));
    let chosen: string | undefined = free(name) ? name : undefined;
    if (!chosen) {
      // (a) PLC 側だけが待っている点のうち、向きの合う（機器が出す信号は入力、機器が受ける信号は出力）いちばん小さい番号
      const dir = template.provides.includes(name) ? 'in' : 'out';
      chosen = [...hostLone]
        .filter(([n, d]) => d === dir && !taken.has(n))
        .map(([n]) => n)
        .sort(compareAddress)[0];
    }
    if (!chosen) {
      // (b) 元の名前から、図面に同じ名前のリンクが 1 つもない番号まで数字を増やす
      for (let n = Number(/(\d+)$/.exec(name)![1]) + 1; ; n++) {
        const cand = withNumber(name, n);
        if (!taken.has(cand) && !counts.has(cand)) {
          chosen = cand;
          break;
        }
      }
    }
    taken.add(chosen);
    if (chosen !== name) remap.set(name, chosen);
  }
  return remap;
}

/** 断片の中のリンク名と、その名前の線番を付け替える */
function applyRemap(f: Fragment, remap: Map<string, string>, lookup: Lookup): Fragment {
  if (!remap.size) return f;
  const devices = f.devices.map((d) => {
    const nl = lookup(d.type)?.netLabel;
    const n = nl ? String(d.params?.[nl.param] ?? '').trim() : '';
    return nl && remap.has(n) ? { ...d, params: { ...d.params, [nl.param]: remap.get(n)! } } : d;
  });
  const wires = f.wires.map((w) => (w.wireNo && remap.has(w.wireNo) ? { ...w, wireNo: remap.get(w.wireNo)! } : w));
  return { devices, wires };
}

/** 名前を用意するテンプレート（入出力番号は、入れる側と反対の側） */
function providersOf(name: string, template: CircuitTemplate): { id: string; name: string }[] {
  const others = circuitTemplates.filter((t) => t.id !== template.id);
  const list = isIoName(name)
    ? others.filter((t) => (template.ioHost ? !t.ioHost && t.provides.some(isIoName) : !!t.ioHost))
    : others.filter((t) => t.provides.includes(name));
  return list.map((t) => ({ id: t.id, name: t.name }));
}

/** テンプレートを図面に入れる。位置は at が左上 */
export function insertTemplate(diagram: Diagram, template: CircuitTemplate, options: InsertTemplateOptions): InsertTemplateResult {
  const { lookup } = options;
  const compiled = compileTemplate(template, options);
  const remapped = planRemap(diagram, template, options);
  // 代わりのリンク: 元の名前のリンクが図面に 1 つもないときだけ、まとめて付け替える（一部だけあるときは、そのまま）
  const existing = countLinks(diagram.devices, lookup);
  const usedFallback = !!template.fallback && Object.keys(template.fallback.links).every((n) => !existing.has(n));
  if (usedFallback) for (const [from, to] of Object.entries(template.fallback!.links)) remapped.set(from, to);
  const fragment = applyRemap(
    extractFragment(compiled, compiled.devices.map((d) => d.id), lookup),
    remapped,
    lookup,
  );
  const result = insertFragment(diagram, fragment, { at: options.at, sheet: options.sheet, lookup });

  // 足りない相手: 入れた機器以外に、同じ名前のリンクがない
  const added = new Set(result.added);
  const counts = countLinks(
    result.diagram.devices.filter((d) => !added.has(d.id)),
    lookup,
  );
  const missing = template.needs
    .map((n) => remapped.get(n) ?? n)
    .filter((n) => !counts.has(n))
    .map((name) => ({ name, providers: providersOf(name, template) }));

  const lines: string[] = [];
  const ioNames = template.ioHost ? [] : [...new Set([...template.needs, ...template.provides])].filter(isIoName);
  if (ioNames.length) lines.push(`入出力 ${ioNames.map((n) => remapped.get(n) ?? n).join('・')} につなぎました。`);
  else lines.push(`「${template.name}」を入れました。`);
  if (usedFallback) lines.push(template.fallback!.note);
  if (missing.length) {
    const providers = new Map<string, string>();
    for (const m of missing) for (const p of m.providers) providers.set(p.id, p.name);
    const hint = providers.size ? `（${[...providers.values()].map((n) => `「${n}」`).join('・')}を入れると用意されます）` : '';
    lines.push(`${missing.map((m) => m.name).join('・')} がまだありません${hint}`);
  }

  return { diagram: result.diagram, added: result.added, remapped, usedFallback, missing, message: lines.join('\n') };
}
