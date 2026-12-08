/**
 * 読み込みの窓（ImportDialog）・配線言語の窓（LangDialog）で使う、画面に依存しない処理。
 *
 * - 貼り付けた文字が図面らしいか（断片として読めなかったとき、読み込みの窓で誤りを見せるかどうか）
 * - いまの図面との違い（機器は名前、電線は両端の端子の組で比べる）
 * - 指摘を AI に貼り戻す文にする
 * - 指摘の位置（行・桁）を、文字の欄の中の位置にする
 */
import { formatDiagnostic } from '../lang/check';
import type { Diagnostic } from '../lang/compile';
import type { Span } from '../lang/lexer';
import type { Diagram, TerminalRef } from '../model/diagram';

/**
 * 図面のつもりで書いた文字に見えるか。
 * `{` で始まる（JSON）、コードブロック（```）で始まる、または `=`・`--` を含む行が 2 行以上ある（配線言語）
 */
export function looksLikeDiagram(text: string): boolean {
  const t = text.replace(/^﻿/, '').trim();
  if (!t) return false;
  if (t.startsWith('{') || t.startsWith('```')) return true;
  const lines = t.split('\n').filter((l) => {
    const s = l.trim();
    return s && !s.startsWith('//') && !s.startsWith('#');
  });
  return lines.filter((l) => /\s--\s|\s--$|=/.test(l)).length >= 2;
}

export interface DiagramDiff {
  devices: { added: string[]; removed: string[] };
  /** 電線は「機器.端子 — 機器.端子」（両端の端子の組）で数える */
  wires: { added: number; removed: number };
  /** 増えた・減った電線（「機器.端子 — 機器.端子（線番）」。リンクの端は <名前>） */
  wireNames: { added: string[]; removed: string[] };
}

type DiffSide = Pick<Diagram, 'devices' | 'wires'>;
/** リンクの名前を返す（リンクでなければ undefined）。渡すと、リンクは機器に数えず、電線の端を <名前> で比べる */
export type LinkNameOf = (device: DiffSide['devices'][number]) => string | undefined;

/** 電線の端の書き方（リンクは <名前>） */
function endTexts(d: DiffSide, linkNameOf?: LinkNameOf): (r: TerminalRef) => string {
  const links = new Map<string, string>();
  if (linkNameOf)
    for (const x of d.devices) {
      const n = linkNameOf(x);
      if (n !== undefined) links.set(x.id, n);
    }
  return (r) => (links.has(r.device) ? `<${links.get(r.device)}>` : `${r.device}.${r.terminal}`);
}

/** 両端の端子の組（向きによらない）→ 表示する文 */
function wirePairs(d: DiffSide, linkNameOf?: LinkNameOf): Map<string, string> {
  const text = endTexts(d, linkNameOf);
  const out = new Map<string, string>();
  for (const w of d.wires) {
    const ends = [text(w.from), text(w.to)];
    const key = [...ends].sort().join('\u0000');
    if (!out.has(key)) out.set(key, `${ends[0]} — ${ends[1]}${w.wireNo ? `（${w.wireNo}）` : ''}`);
  }
  return out;
}

/**
 * before（いまの図面）から after（読んだ図面）への違い。
 * 電線は端子の組の有無で比べる（同じ組の電線が何本あっても 1 つ。シートをまたぐ電線をリンクにしたときにできる
 * 同じ端子と同じリンクの重なりは、配線言語に書くと 1 本になるため、本数で比べると違いがあるように見えてしまう）
 */
export function diagramDiff(before: DiffSide, after: DiffSide, linkNameOf?: LinkNameOf): DiagramDiff {
  const ids = (d: DiffSide) => new Set(d.devices.filter((x) => linkNameOf?.(x) === undefined).map((x) => x.id));
  const a = ids(before);
  const b = ids(after);
  const ka = wirePairs(before, linkNameOf);
  const kb = wirePairs(after, linkNameOf);
  const added = [...kb].filter(([k]) => !ka.has(k)).map(([, t]) => t);
  const removed = [...ka].filter(([k]) => !kb.has(k)).map(([, t]) => t);
  return {
    devices: { added: [...b].filter((id) => !a.has(id)), removed: [...a].filter((id) => !b.has(id)) },
    wires: { added: added.length, removed: removed.length },
    wireNames: { added, removed },
  };
}

/** 違いを 1 行にする（例: 「機器 +3 −0、電線 +12 −1」） */
export function diffText(d: DiagramDiff): string {
  if (!d.devices.added.length && !d.devices.removed.length && !d.wires.added && !d.wires.removed) return '機器・電線のつながりは、いまの図面と同じです';
  return `機器 +${d.devices.added.length} −${d.devices.removed.length}、電線 +${d.wires.added} −${d.wires.removed}`;
}

/** 違いの中身（増える・なくなる機器と電線）を行にする。多いときは max 行までにして、残りの数を書く */
export function diffLines(d: DiagramDiff, max = 12): { sign: '+' | '-'; text: string }[] {
  const all: { sign: '+' | '-'; text: string }[] = [
    ...d.devices.removed.map((id) => ({ sign: '-' as const, text: `機器 ${id}` })),
    ...d.wireNames.removed.map((t) => ({ sign: '-' as const, text: `電線 ${t}` })),
    ...d.devices.added.map((id) => ({ sign: '+' as const, text: `機器 ${id}` })),
    ...d.wireNames.added.map((t) => ({ sign: '+' as const, text: `電線 ${t}` })),
  ];
  if (all.length <= max) return all;
  const rest = all.slice(max - 1);
  const plus = rest.filter((x) => x.sign === '+').length;
  return [...all.slice(0, max - 1), { sign: plus * 2 >= rest.length ? '+' : '-', text: `ほか ${rest.length} 件（増える ${plus}・なくなる ${rest.length - plus}）` }];
}

/** 指摘をコピーするときの先頭の 1 行（AI に貼り戻す用） */
export const FIX_REQUEST = '次の誤りを直して、図面全体をもう一度返してください。';

/** 指摘を、行番号つきの文にして並べる（AI に貼り戻す用）。重い順に並べる */
export function diagnosticsReport(diagnostics: Diagnostic[], source: string, file = ''): string {
  const order = { error: 0, warning: 1, info: 2 };
  const sorted = [...diagnostics].sort((a, b) => order[a.severity] - order[b.severity]);
  return [FIX_REQUEST, '', ...sorted.map((d) => formatDiagnostic(d, source, file)).flatMap((s) => [s, ''])].join('\n').trimEnd() + '\n';
}

/** 指摘を重い順（同じ重さなら書いた順）に並べる */
export function sortBySeverity(diagnostics: Diagnostic[]): Diagnostic[] {
  const order = { error: 0, warning: 1, info: 2 };
  return diagnostics
    .map((d, i) => ({ d, i }))
    .sort((a, b) => order[a.d.severity] - order[b.d.severity] || a.i - b.i)
    .map((x) => x.d);
}

/** 行・桁（1 から。桁は文字数）を、文字列の中の位置（UTF-16）にする。範囲の外は文字列の中に収める */
export function offsetIn(text: string, line: number, col: number): number {
  const lines = text.split('\n');
  const l = Math.min(Math.max(line, 1), lines.length);
  let at = 0;
  for (let i = 0; i < l - 1; i++) at += lines[i].length + 1;
  const row = lines[l - 1];
  return at + Math.min([...row].slice(0, Math.max(col - 1, 0)).join('').length, row.length);
}

/** 指摘の範囲を、文字の欄で選ぶ範囲にする（空の範囲なら、その行の終わりまで） */
export function spanRange(text: string, span: Span): { start: number; end: number } {
  const start = offsetIn(text, span.start.line, span.start.col);
  let end = Math.max(start, offsetIn(text, span.end.line, span.end.col));
  if (end === start) {
    const nl = text.indexOf('\n', start);
    end = nl < 0 ? text.length : nl;
  }
  return { start, end };
}

/** 文字数の目安（例: 「約 13,500 文字」） */
export function approxChars(n: number): string {
  if (n < 1000) return `約 ${n} 文字`;
  return `約 ${(Math.round(n / 100) * 100).toLocaleString('ja-JP')} 文字`;
}
