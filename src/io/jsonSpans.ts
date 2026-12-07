/**
 * JSON のテキストを走査して、値の場所（`wires[3].to` などのパス）ごとにソース上の位置（行・桁）を求める。
 * 図面 JSON の指摘を、書いた行を示して表示するために使う（値そのものは JSON.parse で読む）。
 *
 * 構文の誤りがあれば、その位置と内容を返す（JSON.parse のメッセージは実行環境で違い、位置も分かりにくいため）。
 * 先頭の ```json などのコードブロックの印は読み飛ばす。
 */
import type { Pos, Span } from '../lang/lexer';

export interface JsonPlace {
  /** オブジェクトのキー（"wireNo" など）の位置。配列の要素・最上位にはない */
  key?: Span;
  /** 値の位置（オブジェクト・配列は括弧から括弧まで） */
  value: Span;
}

export interface JsonSpans {
  places: Map<string, JsonPlace>;
  error?: { message: string; span: Span };
}

class Stop extends Error {}

/** パスの組み立て（キーが識別子の形なら `.key`、ほかは `["key"]`） */
export function childPath(parent: string, key: string | number): string {
  if (typeof key === 'number') return `${parent}[${key}]`;
  if (/^[A-Za-z_$][\w$]*$/.test(key)) return parent ? `${parent}.${key}` : key;
  return `${parent}[${JSON.stringify(key)}]`;
}

export function locateJson(text: string): JsonSpans {
  const chars = [...text];
  const places = new Map<string, JsonPlace>();
  let i = 0;
  let line = 1;
  let col = 1;
  let error: JsonSpans['error'];
  const pos = (): Pos => ({ line, col });
  const advance = () => {
    if (chars[i] === '\n') {
      line++;
      col = 1;
    } else col++;
    i++;
  };
  const fail = (message: string): never => {
    const start = pos();
    error = { message, span: { start, end: { line, col: col + 1 } } };
    throw new Stop();
  };
  /** 余分なカンマそのものを指す */
  const failAt = (message: string, start: Pos): never => {
    error = { message, span: { start, end: { line: start.line, col: start.col + 1 } } };
    throw new Stop();
  };
  const ws = () => {
    while (i < chars.length && /\s/.test(chars[i])) advance();
  };
  const describe = () => (i >= chars.length ? 'ファイルの終わり' : `「${chars[i]}」`);
  const expect = (c: string, what: string) => {
    ws();
    if (chars[i] !== c) fail(`${what}（${describe()} があります）`);
    advance();
  };

  const str = (): string => {
    if (chars[i] !== '"') fail(`文字列（"…"）が必要です（${describe()} があります）`);
    advance();
    let out = '';
    while (i < chars.length && chars[i] !== '"') {
      if (chars[i] === '\n') fail('文字列の閉じる " がありません');
      if (chars[i] === '\\') {
        advance();
        const e = chars[i];
        const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '/': '/', '\\': '\\', '"': '"' };
        if (e === 'u') {
          const hex = chars.slice(i + 1, i + 5).join('');
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('\\u の後に 16 進 4 桁が必要です');
          out += String.fromCharCode(parseInt(hex, 16));
          for (let k = 0; k < 5; k++) advance();
          continue;
        }
        if (!(e in map)) fail(`文字列の中の \\${e ?? ''} は書けません`);
        out += map[e];
        advance();
        continue;
      }
      out += chars[i];
      advance();
    }
    if (i >= chars.length) fail('文字列の閉じる " がありません');
    advance();
    return out;
  };

  const value = (path: string, key?: Span): void => {
    ws();
    const start = pos();
    const c = chars[i];
    if (c === '{') {
      advance();
      ws();
      if (chars[i] === '}') advance();
      else {
        let comma: Pos | undefined;
        for (;;) {
          ws();
          const ks = pos();
          if (chars[i] === '}' && comma) failAt('ここのカンマが余分です（最後の要素の後ろに , は書けません）', comma);
          const k = str();
          const keySpan = { start: ks, end: pos() };
          expect(':', `キー "${k}" の後に : が必要です`);
          value(childPath(path, k), keySpan);
          ws();
          if (chars[i] === ',') {
            comma = pos();
            advance();
            continue;
          }
          if (chars[i] === '}') {
            advance();
            break;
          }
          fail(`, か } が必要です（${describe()} があります）`);
        }
      }
    } else if (c === '[') {
      advance();
      ws();
      if (chars[i] === ']') advance();
      else {
        let comma: Pos | undefined;
        for (let n = 0; ; n++) {
          ws();
          if (chars[i] === ']' && comma) failAt('ここのカンマが余分です（最後の要素の後ろに , は書けません）', comma);
          value(childPath(path, n));
          ws();
          if (chars[i] === ',') {
            comma = pos();
            advance();
            continue;
          }
          if (chars[i] === ']') {
            advance();
            break;
          }
          fail(`, か ] が必要です（${describe()} があります）`);
        }
      }
    } else if (c === '"') {
      str();
    } else if (c !== undefined && /[-0-9]/.test(c)) {
      const s = i;
      while (i < chars.length && /[-+0-9.eE]/.test(chars[i])) advance();
      if (!/^-?(0|[1-9]\d*)(\.\d+)?([eE][-+]?\d+)?$/.test(chars.slice(s, i).join(''))) {
        error = { message: `数値 ${chars.slice(s, i).join('')} を読めません`, span: { start, end: pos() } };
        throw new Stop();
      }
    } else {
      const word = /^(true|false|null)/.exec(chars.slice(i, i + 5).join(''));
      if (!word) fail(`値が必要です（${describe()} があります。文字列は "…" で囲みます）`);
      for (let k = 0; k < word![1].length; k++) advance();
    }
    places.set(path, { ...(key ? { key } : {}), value: { start, end: pos() } });
  };

  try {
    ws();
    // コードブロックの印（```json）を読み飛ばす
    if (chars.slice(i, i + 3).join('') === '```') while (i < chars.length && chars[i] !== '\n') advance();
    value('');
    ws();
    if (chars.slice(i, i + 3).join('') === '```') while (i < chars.length && chars[i] !== '\n') advance();
    ws();
    if (i < chars.length) fail(`JSON の後ろに余分な ${describe()} があります`);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
  }
  return { places, ...(error ? { error } : {}) };
}
