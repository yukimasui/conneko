/**
 * コピー・切り取り・貼り付けで使う、図面の断片と文字の変換。React に依存しない。
 *
 * クリップボードには配線言語（.cnk）の文字を入れる（機器の位置は `at x,y` で書く）。
 * こうしておくと、別のタブの Conneko・メモ帳・生成AI とのあいだでも貼り付けられる。
 * 貼り付けるときは、配線言語として読めればそれを、図面 JSON として読めればそれを断片にする。
 */
import type { DeviceDefinition } from '../devices/types';
import { compile } from '../lang/compile';
import { printDiagram } from '../lang/print';
import { parseDiagram, type Diagram } from '../model/diagram';
import { extractFragment, type Fragment } from '../model/fragment';

type DefLookup = (type: string) => DeviceDefinition | undefined;

/** 断片を配線言語の文字にする（機器の位置つき） */
export function fragmentToText(f: Fragment, lookup: DefLookup): string {
  return printDiagram({ devices: f.devices, wires: f.wires }, { lookup, positions: true });
}

/** 図面の全部の機器を断片にする（左上を 0,0 にそろえ、シートを外す） */
function wholeFragment(d: Diagram, lookup: DefLookup): Fragment {
  return extractFragment(d, d.devices.map((x) => x.id), lookup);
}

export type ParsedClipboard =
  | { ok: true; fragment: Fragment; source: 'cnk' | 'json' }
  | { ok: false; message: string };

export const UNREADABLE_MESSAGE = 'クリップボードの文字は図面として読めませんでした（配線言語か図面 JSON を貼り付けられます）';

/** JSON に見える文字か（コードブロックで囲んだものも含む） */
const looksJson = (text: string) => /^\s*(```(?:json)?\s*)?\{/i.test(text);

function fromJson(text: string, lookup: DefLookup): Fragment | null {
  try {
    const d = parseDiagram(text);
    return d.devices.length ? wholeFragment(d, lookup) : null;
  } catch {
    return null;
  }
}

function fromCnk(text: string, lookup: DefLookup, defs: DeviceDefinition[]): Fragment | null {
  try {
    const r = compile(text, { lookup, defs });
    if (!r.ok || !r.diagram.devices.length) return null;
    return wholeFragment(r.diagram, lookup);
  } catch {
    return null;
  }
}

/**
 * クリップボードの文字を断片にする。配線言語としてエラーなく読めて機器が 1 台以上あればそれを、
 * 図面 JSON として読めればそれを使う（JSON に見える文字は JSON を先に試す）
 */
export function textToFragment(text: string, lookup: DefLookup, defs: DeviceDefinition[]): ParsedClipboard {
  if (!text.trim()) return { ok: false, message: UNREADABLE_MESSAGE };
  const order: ('json' | 'cnk')[] = looksJson(text) ? ['json', 'cnk'] : ['cnk', 'json'];
  for (const kind of order) {
    const f = kind === 'json' ? fromJson(text, lookup) : fromCnk(text, lookup, defs);
    if (f) return { ok: true, fragment: f, source: kind };
  }
  return { ok: false, message: UNREADABLE_MESSAGE };
}

/** 機器の大きさを求める関数（装着の扱いなどは呼び出し側で決める） */
export type SizeOf = (type: string, params: Diagram['devices'][number]['params']) => { width: number; height: number };

/** 断片の大きさ（装着したユニットは親の中に描くので数えない） */
export function fragmentSize(f: Fragment, sizeOf: SizeOf): { width: number; height: number } {
  let w = 0;
  let h = 0;
  for (const x of f.devices) {
    if (x.mount) continue;
    const s = sizeOf(x.type, x.params);
    w = Math.max(w, x.x + s.width);
    h = Math.max(h, x.y + s.height);
  }
  return { width: w, height: h };
}

/** 貼り付けたときの知らせ（「機器 N 台・電線 M 本を貼り付けました」と、付け替えた機器名・線番）。verb は「貼り付けました」など */
export function pasteMessage(
  verb: string,
  r: { added: string[]; renamed: Map<string, string>; renumbered: Map<string, string> },
  wires: number,
): string {
  const renamed = [...r.renamed].filter(([a, b]) => a !== b);
  const notes = [
    renamed.length ? `機器名を付け替え: ${listPairs(renamed)}` : '',
    r.renumbered.size ? `線番を付け替え: ${listPairs([...r.renumbered])}` : '',
  ].filter(Boolean);
  return `機器 ${r.added.length} 台・電線 ${wires} 本を${verb}${notes.length ? `（${notes.join('。')}）` : ''}`;
}

function listPairs(pairs: [string, string][], max = 4): string {
  const shown = pairs.slice(0, max).map(([a, b]) => `${a}→${b}`);
  return `${shown.join('・')}${pairs.length > max ? ` ほか ${pairs.length - max} 件` : ''}`;
}
