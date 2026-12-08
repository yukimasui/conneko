/**
 * 配線チェックの指摘に付いた直し方（電線の色・太さ）を、配線言語のソースに書き込む。
 *
 * 書いた人の文はそのまま残し、電線を書いた文の属性だけを書き換える（色・太さの語があれば置き換え、なければ文の終わりに足す）。
 * 文の属性は囲んでいる `wire … { }` の既定より優先されるので、ブロックの中の文でも同じように直せる。
 *
 * - 太さ: 1 つの文で何本か引いているときは、いちばん太い必要な太さに合わせる（太くするぶんには誤りにならない）
 * - 色: 1 つの文の電線がすべて同じ色への直しのときだけ直す（一部の電線だけ色が違う文は、手で分けてもらう）
 */
import { wirePatches } from '../check/fixes';
import type { Attr, ChainStmt, Stmt } from './ast';
import { checkSource } from './check';
import type { CompileOptions } from './compile';
import type { Pos, Span } from './lexer';
import { COLOR_IDS } from './names';
import { parse } from './parser';

export interface FixChange {
  /** 直した文の行（1 から） */
  line: number;
  /** 直したあとの行の文字 */
  text: string;
  /** 何を直したか（例: 「青にする」「3.5sq にする」） */
  what: string[];
}

export interface FixResult {
  /** 直したあとのソース */
  source: string;
  /** 直した文 */
  changes: FixChange[];
  /** 直し方はあるが、自動では直さなかった指摘の数（1 つの文の一部の電線だけ色が違う、など） */
  skipped: number;
}

const before = (a: Pos, b: Pos) => a.line < b.line || (a.line === b.line && a.col <= b.col);
const inside = (p: Pos, s: Span) => before(s.start, p) && before(p, s.end);

/** 電線を書いた文をすべて集める（wire・sheet のブロックの中も） */
function chainsOf(body: Stmt[], out: ChainStmt[] = []): ChainStmt[] {
  for (const s of body) {
    if (s.type === 'chain') out.push(s);
    else if (s.type === 'wire' || s.type === 'sheet') chainsOf(s.body, out);
  }
  return out;
}

/** 行・桁（1 から。桁は文字数）を、文字列の中の位置にする */
function offsetOf(lines: string[], starts: number[], p: Pos): number {
  const row = lines[p.line - 1] ?? '';
  return starts[p.line - 1] + [...row].slice(0, Math.max(p.col - 1, 0)).join('').length;
}

const isColorAttr = (a: Attr) => (a.key ? a.key.value === 'color' : COLOR_IDS.has(a.value.value));
const isSizeAttr = (a: Attr) => (a.key ? a.key.value === 'size' : /^\d+(\.\d+)?sq$/i.test(a.value.value));

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** 1 回ぶん直す（直せるものがなければ changes は空） */
function fixOnce(source: string, options: CompileOptions): FixResult {
  const r = checkSource(source, options);
  if (!r.ok) return { source, changes: [], skipped: 0 };
  const patches = wirePatches(r.issues);
  if (!patches.size) return { source, changes: [], skipped: 0 };

  const lines = source.split('\n');
  const starts: number[] = [];
  let at = 0;
  for (const l of lines) {
    starts.push(at);
    at += l.length + 1;
  }
  const stmts = chainsOf(parse(source).program.body);
  // 文ごとに、その文で引いた電線
  const wiresOf = new Map<ChainStmt, string[]>();
  for (const [id, span] of r.map.wires) {
    const stmt = stmts.find((s) => inside(span.start, s.span));
    if (stmt) wiresOf.set(stmt, [...(wiresOf.get(stmt) ?? []), id]);
  }
  const colorOf = new Map(r.diagram.wires.map((w) => [w.id, w.color]));

  const edits: Edit[] = [];
  const changed: { line: number; what: string[] }[] = [];
  let skipped = 0;
  for (const [stmt, ids] of wiresOf) {
    const mine = ids.flatMap((id) => (patches.has(id) ? [{ id, patch: patches.get(id)! }] : []));
    if (!mine.length) continue;
    const what: string[] = [];
    const tail: string[] = [];
    // 文の終わり。並び（`A.[1, 3]`）で終わる文は、文の範囲が閉じ括弧の手前までなので、閉じ括弧の後ろへ進める
    let end = offsetOf(lines, starts, stmt.span.end);
    if (!stmt.attrs.length) {
      const close = /^[ \t]*\]/.exec(source.slice(end));
      if (close) end += close[0].length;
    }

    // 色: 文の電線がすべて同じ色になるときだけ
    const colors = new Set(mine.flatMap((m) => (m.patch.color ? [m.patch.color] : [])));
    if (colors.size === 1) {
      const color = [...colors][0];
      if (ids.every((id) => patches.get(id)?.color === color || colorOf.get(id) === color)) {
        const a = stmt.attrs.find(isColorAttr);
        if (a) edits.push({ start: offsetOf(lines, starts, a.value.span.start), end: offsetOf(lines, starts, a.value.span.end), text: color });
        else tail.push(color);
        what.push(`色を ${color} に`);
      } else skipped++;
    } else if (colors.size > 1) skipped++;

    // 太さ: いちばん太い必要な太さに
    const size = Math.max(0, ...mine.map((m) => m.patch.sizeSq ?? 0));
    if (size > 0) {
      const a = stmt.attrs.find(isSizeAttr);
      const text = `${size}sq`;
      if (a) edits.push({ start: offsetOf(lines, starts, a.value.span.start), end: offsetOf(lines, starts, a.value.span.end), text: a.key ? String(size) : text });
      else tail.push(text);
      what.push(`太さを ${text} に`);
    }
    if (tail.length) edits.push({ start: end, end, text: ` ${tail.join(' ')}` });
    if (what.length) changed.push({ line: stmt.span.start.line, what });
  }
  if (!edits.length) return { source, changes: [], skipped };

  let out = source;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  const outLines = out.split('\n');
  return { source: out, changes: changed.map((c) => ({ ...c, text: outLines[c.line - 1] ?? '' })), skipped };
}

/**
 * 色・太さの指摘を直す。直した結果でもう一度チェックし、新しく出た直し方（色を直したら太さの指摘が出る、など）も 3 回まで直す。
 * 構文・名前の誤りがあるソースは、そのまま返す（先に誤りを直す）
 */
export function fixSource(source: string, options: CompileOptions): FixResult {
  let cur = source;
  const byLine = new Map<number, FixChange>();
  let skipped = 0;
  for (let round = 0; round < 3; round++) {
    const r = fixOnce(cur, options);
    skipped = r.skipped;
    if (!r.changes.length) break;
    cur = r.source;
    for (const c of r.changes) {
      const prev = byLine.get(c.line);
      byLine.set(c.line, { line: c.line, text: c.text, what: [...new Set([...(prev?.what ?? []), ...c.what])] });
    }
  }
  return { source: cur, changes: [...byLine.values()].sort((a, b) => a.line - b.line), skipped };
}
