/**
 * 配線言語（.cnk）の構文解析。字句の並びを構文木（ast.ts）にする。
 *
 * 誤りのある文は、その行の終わりまで読み飛ばして次の文から続ける（1 回のコンパイルで複数の誤りを出す）。
 */
import { SETTING_KEYS, type Attr, type ChainStmt, type CommentStmt, type DeviceStmt, type Endpoint, type ExpectLine, type ExpectStmt, type OperationStmt, type Program, type SettingStmt, type SheetBlock, type Stmt, type Text, type WireBlock } from './ast';
import { lex, type Span, type Token } from './lexer';

export interface SyntaxError {
  message: string;
  span: Span;
}

class Bail extends Error {}

const NUMBER = /^-?\d+(\.\d+)?$/;
/** 文の始まりのキーワード */
const STATEMENT_WORDS = new Set<string>(['wire', 'sheet', 'comment', 'operation', 'expect', ...SETTING_KEYS]);

export function parse(source: string): { program: Program; errors: SyntaxError[] } {
  const { tokens, errors: lexErrors } = lex(source);
  const errors: SyntaxError[] = [...lexErrors];
  let p = 0;

  const peek = (n = 0) => tokens[Math.min(p + n, tokens.length - 1)];
  const next = () => tokens[p < tokens.length - 1 ? p++ : p];
  const isPunct = (t: Token, c: string) => t.kind === 'punct' && t.text === c;
  const isWord = (t: Token, w: string) => t.kind === 'word' && t.text === w;
  const text = (t: Token): Text => ({ value: t.text, span: t.span });
  const join = (a: Span, b: Span): Span => ({ start: a.start, end: b.end });
  const describe = (t: Token) => (t.kind === 'newline' ? '行末' : t.kind === 'eof' ? 'ファイルの終わり' : t.kind === 'link' ? `<${t.text}>` : t.kind === 'string' ? `"${t.text}"` : `「${t.text}」`);

  const fail = (message: string, span: Span): never => {
    errors.push({ message, span });
    throw new Bail();
  };
  const expectPunct = (c: string, what: string): Token => {
    const t = peek();
    if (!isPunct(t, c)) fail(`${what}（${describe(t)} があります）`, t.span);
    return next();
  };
  const skipNewlines = () => {
    while (peek().kind === 'newline') next();
  };
  /** 誤りのあった文の残りを読み飛ばす（行末まで。ブロックの閉じ括弧は残す） */
  const recover = () => {
    while (peek().kind !== 'newline' && peek().kind !== 'eof' && !isPunct(peek(), '}')) next();
  };
  const endOfStatement = () => {
    const t = peek();
    if (t.kind === 'newline') next();
    else if (t.kind !== 'eof' && !isPunct(t, '}')) fail(`文の終わりに余分な ${describe(t)} があります`, t.span);
  };

  /** 単語を 機器名.端子ID に分ける */
  const terminalOf = (t: Token): Endpoint => {
    if (t.dot <= 0 || t.dot >= t.text.length - 1) fail(`端子は「機器名.端子ID」と書きます（${describe(t)}）`, t.span);
    const device = t.text.slice(0, t.dot);
    const terminal = t.text.slice(t.dot + 1);
    // 桁の位置は引用符のない場合の目安（引用符を含む単語では全体を指す）
    const plain = t.span.end.line === t.span.start.line && t.span.end.col - t.span.start.col === [...t.text].length;
    const mid = plain ? { line: t.span.start.line, col: t.span.start.col + [...device].length } : t.span.start;
    return {
      kind: 'terminal',
      device: { value: device, span: plain ? { start: t.span.start, end: mid } : t.span },
      terminal: { value: terminal, span: plain ? { start: { line: mid.line, col: mid.col + 1 }, end: t.span.end } : t.span },
      span: t.span,
    };
  };

  /** 端子 1 つ、`機器名.[端子, …]`、リンク `<名前>` のいずれか（複数になることがある） */
  const parseEndpoints = (): Endpoint[] => {
    const t = peek();
    if (t.kind === 'link') {
      next();
      if (!t.text) fail('リンクの名前がありません（<P24> のように書きます）', t.span);
      // <[R3, S3, T3]> … リンクの名前の並び（[<R3>, <S3>, <T3>] と同じ。端子の並び 機器名.[…] と同じ感覚で書ける）
      const list = /^\[(.*)\]$/.exec(t.text);
      if (list) {
        const names = list[1].split(',').map((x) => x.trim());
        if (names.some((x) => !x)) fail('リンクの名前の並びに、空の名前があります（<[R3, S3, T3]> のように書きます）', t.span);
        return names.map((n) => ({ kind: 'link' as const, name: { value: n, span: t.span }, span: t.span }));
      }
      return [{ kind: 'link', name: text(t), span: t.span }];
    }
    if (t.kind !== 'word') fail(`端子（機器名.端子ID）かリンク（<名前>）が必要です（${describe(t)} があります）`, t.span);
    next();
    // PS1.[R, S, T] … 同じ機器の端子の並び
    if (t.text.endsWith('.') && t.dot === t.text.length - 1 && isPunct(peek(), '[') && !peek().spaced) {
      next();
      const device: Text = { value: t.text.slice(0, -1), span: t.span };
      const out: Endpoint[] = [];
      for (;;) {
        const e = peek();
        if (e.kind !== 'word' && e.kind !== 'string') fail(`端子IDが必要です（${describe(e)} があります）`, e.span);
        next();
        const range = e.kind === 'word' ? /^(\d+)\.\.(\d+)$/.exec(e.text) : null;
        if (range) {
          const [a, b] = [Number(range[1]), Number(range[2])];
          if (Math.abs(b - a) > 512) fail(`範囲 ${e.text} が大きすぎます`, e.span);
          const step = a <= b ? 1 : -1;
          // 000..015 のように 0 で始まる同じ桁数の範囲は、0 埋めの端子 ID にする
          const width = range[1].length === range[2].length && (range[1].startsWith('0') || range[2].startsWith('0')) ? range[1].length : 0;
          for (let n = a; n !== b + step; n += step) {
            out.push({ kind: 'terminal', device, terminal: { value: String(n).padStart(width, '0'), span: e.span }, span: join(t.span, e.span) });
          }
        } else {
          out.push({ kind: 'terminal', device, terminal: text(e), span: join(t.span, e.span) });
        }
        if (isPunct(peek(), ',')) {
          next();
          continue;
        }
        expectPunct(']', '端子の並びを閉じる ] が必要です');
        break;
      }
      return out;
    }
    return [terminalOf(t)];
  };

  /** `--` の両側に書く端子の並び: 端子 1 つか、`[端子, 端子, …]` */
  const parseGroup = (): { endpoints: Endpoint[]; span: Span } => {
    const first = peek();
    if (isPunct(first, '[')) {
      next();
      const endpoints: Endpoint[] = [];
      for (;;) {
        endpoints.push(...parseEndpoints());
        if (isPunct(peek(), ',')) {
          next();
          continue;
        }
        const close = expectPunct(']', '端子の並びを閉じる ] が必要です');
        return { endpoints, span: join(first.span, close.span) };
      }
    }
    const endpoints = parseEndpoints();
    return { endpoints, span: join(first.span, endpoints[endpoints.length - 1].span) };
  };

  /** 電線の属性の並び（行末か `{` まで） */
  const parseAttrs = (): Attr[] => {
    const attrs: Attr[] = [];
    for (;;) {
      const t = peek();
      if (t.kind !== 'word' && t.kind !== 'string') break;
      next();
      if (isPunct(peek(), '=')) {
        next();
        const v = peek();
        if (v.kind !== 'word' && v.kind !== 'string') fail(`${t.text}= の後に値が必要です`, v.span);
        next();
        attrs.push({ key: text(t), value: text(v), span: join(t.span, v.span) });
      } else {
        attrs.push({ value: text(t), span: t.span });
      }
    }
    return attrs;
  };

  /** `--` の後（改行を k 個飛ばした先）が端子の並びの始まりでないか */
  const missingAfterDash = (k: number): boolean => {
    const t = peek(k);
    if (t.kind === 'eof' || isPunct(t, '}')) return true;
    if (t.kind === 'link' || isPunct(t, '[')) return false;
    if (t.kind !== 'word' && t.kind !== 'string') return true;
    if (k === 0) return false;
    // 改行の後: 次の文の始まり（`名前 =`、`線番:`、`wire … {`、`sheet …`、設定などのキーワード）なら、-- の続きではない
    const n = peek(k + 1);
    if (isPunct(n, '=') || isPunct(n, ':')) return true;
    return t.kind === 'word' && t.dot < 0 && STATEMENT_WORDS.has(t.text);
  };

  const parseChain = (labels: Text[], start: Span): ChainStmt => {
    const head = peek();
    // 「device X: 種別」「X 種別」のように、端子でも宣言でもない書き出しには、書き方を言う
    if (!labels.length && head.kind === 'word' && head.dot < 0 && !head.text.includes('--') && !isWord(peek(1), '--')) {
      fail(`「${head.text}」で始まる文は書けません。機器の宣言は「名前 = 機器種別」、電線は「端子 -- 端子」と書きます（例: MC1 = mitsubishi.s-t10.ac200v）`, head.span);
    }
    const groups = [parseGroup()];
    for (;;) {
      // `--` の前後の改行は続きとして読む
      let ahead = 0;
      while (peek(ahead).kind === 'newline') ahead++;
      if (!isWord(peek(ahead), '--')) break;
      skipNewlines();
      const dash = next();
      // -- の後ろに端子がない（行末の -- の後が、ブロックの終わり・ファイルの終わり・次の文）ときは、-- の位置を指す
      let k = 0;
      while (peek(k).kind === 'newline') k++;
      if (missingAfterDash(k)) fail('-- の後ろに端子がありません', dash.span);
      skipNewlines();
      groups.push(parseGroup());
    }
    if (groups.length < 2) {
      const t = peek();
      // 空白なしの A.1--B.1 は 1 つの語として読まれる。空白を入れた書き方を見せる
      if (head.kind === 'word' && head.text.includes('--')) {
        fail(`-- の前後に空白を入れます（${head.text.split('--').join(' -- ')} と書きます）`, head.span);
      }
      if (t.kind === 'newline' || t.kind === 'eof') {
        fail(`電線は「端子 -- 端子」と書きます（-- と相手の端子がありません${labels.length ? '。機器の宣言なら「名前 = 機器種別」と書きます' : ''}）`, groups[0].span);
      }
      // A.1 -> B.1、A.1 - B.1 など、別の記号でつないだ
      if (/^[-=~>]/.test(t.text)) fail(`電線は「端子 -- 端子」と書きます（-> や - ではなく、前後を空白で区切った -- でつなぎます）`, t.span);
      fail(`電線は「端子 -- 端子」と書きます（-- の前後は空白で区切ります。${describe(t)} があります）`, t.span);
    }
    const attrs = parseAttrs();
    const last = attrs.length ? attrs[attrs.length - 1].span : groups[groups.length - 1].span;
    return { type: 'chain', labels, groups, attrs, span: join(start, last) };
  };

  const parseDevice = (parent?: Text): DeviceStmt => {
    const id = next();
    next(); // =
    const type = peek();
    if (type.kind !== 'word') fail(`= の後に機器種別が必要です（例: ${id.text} = mitsubishi.nv32-sv.3p）`, type.span);
    next();
    const stmt: DeviceStmt = { type: 'device', id: text(id), deviceType: text(type), params: [], children: [], span: join(id.span, type.span), ...(parent ? { on: parent } : {}) };
    if (isPunct(peek(), '(')) {
      next();
      while (!isPunct(peek(), ')')) {
        const key = peek();
        if (key.kind !== 'word') fail(`パラメータは「名前=値」と書きます（${describe(key)} があります）`, key.span);
        next();
        expectPunct('=', `パラメータ ${key.text} の後に = が必要です`);
        const value = peek();
        if (value.kind !== 'word' && value.kind !== 'string') fail(`パラメータ ${key.text} の値が必要です`, value.span);
        next();
        stmt.params.push({ key: text(key), value: text(value), quoted: value.kind === 'string' });
        if (isPunct(peek(), ',')) next();
      }
      stmt.span = join(stmt.span, next().span);
    }
    for (;;) {
      const t = peek();
      if (t.kind === 'string') {
        next();
        stmt.note = text(t);
      } else if (isWord(t, 'at')) {
        next();
        // 行末・ファイルの終わりは読み進めない（誤りの位置と、読み飛ばす範囲をその行にとどめる）
        const x = peek();
        if (x.kind !== 'word' || !NUMBER.test(x.text)) fail('at の後は「x,y」（数値）と書きます', x.kind === 'word' ? x.span : t.span);
        next();
        expectPunct(',', 'at の後は「x,y」と書きます');
        const y = peek();
        if (y.kind !== 'word' || !NUMBER.test(y.text)) fail('at の後は「x,y」（数値）と書きます', y.kind === 'word' ? y.span : t.span);
        next();
        stmt.at = { x: Number(x.text), y: Number(y.text) };
      } else if (isWord(t, 'slot')) {
        next();
        const n = peek();
        if (n.kind !== 'word' || !/^\d+$/.test(n.text) || Number(n.text) < 1) fail('slot の後は 1 以上の整数を書きます', n.kind === 'word' ? n.span : t.span);
        next();
        stmt.slot = Number(n.text);
      } else if (isWord(t, 'on')) {
        next();
        const host = peek();
        if (host.kind !== 'word' && host.kind !== 'string') fail('on の後に装着先の機器名が必要です', host.span);
        next();
        stmt.on = text(host);
      } else {
        // 括弧のないパラメータ（CY1 = smc.cm2 bore=25）。書き方を言い、宣言そのものは生かす
        // （宣言ごと捨てると、この機器を使う電線が全部「宣言されていません」になる）
        if (t.kind === 'word' && isPunct(peek(1), '=')) {
          errors.push({ message: `パラメータは、機器種別のすぐ後の ( ) の中に書きます（例: ${id.text} = ${type.text}(${t.text}=値)）`, span: t.span });
          recover();
        }
        break;
      }
      stmt.span = join(stmt.span, t.span);
    }
    // ブロックの中は装着するユニット（PLC の増設ユニット、マニホールドの連）。書いた順に位置 1, 2, … になる
    if (isPunct(peek(), '{')) {
      next();
      let slot = 0;
      for (;;) {
        skipNewlines();
        const t = peek();
        if (isPunct(t, '}')) {
          next();
          break;
        }
        if (t.kind === 'eof') fail(`${id.text} のブロックを閉じる } がありません`, id.span);
        try {
          if (!((t.kind === 'word' || t.kind === 'string') && isPunct(peek(1), '='))) fail(`機器のブロックの中には、装着するユニットの宣言（名前 = 機器種別）だけを書けます（${describe(t)} があります）`, t.span);
          const child = parseDevice(stmt.id);
          slot = child.slot ?? slot + 1;
          child.slot = slot;
          stmt.children.push(child);
          endOfStatement();
        } catch (e) {
          if (!(e instanceof Bail)) throw e;
          recover();
        }
      }
    }
    return stmt;
  };

  /** 動きの期待の 1 行: `PB2 +EMG1 COS1=2 => MC1 off, M1 off`（操作は省ける） */
  const parseExpectLine = (): ExpectLine => {
    const first = peek();
    const line: ExpectLine = { ops: [], sees: [], span: first.span };
    const EXAMPLE = '（例: PB2 => MC1 on, M1 on）';
    while (!isPunct(peek(), '=>')) {
      const t = peek();
      if (t.kind !== 'word' && t.kind !== 'string') {
        fail(t.kind === 'newline' || t.kind === 'eof' || isPunct(t, '}') ? `操作のあとに => と、そのあとの状態を書きます${EXAMPLE}` : `操作を読めません（${describe(t)} があります）。PB2（押して離す）、+EMG1 / -EMG1（動作させたまま / 戻す）、COS1=2（位置を選ぶ）のように書き、=> のあとに状態を書きます${EXAMPLE}`, t.kind === 'newline' || t.kind === 'eof' ? line.span : t.span);
      }
      next();
      let op = text(t);
      // COS1=2（切り換えスイッチの位置）
      if (isPunct(peek(), '=')) {
        next();
        const v = peek();
        if (v.kind !== 'word' && v.kind !== 'string') fail(`${t.text}= の後に、切り換えスイッチの位置を書きます（例: ${t.text}=2）`, v.kind === 'newline' || v.kind === 'eof' ? t.span : v.span);
        next();
        op = { value: `${t.text}=${v.text}`, span: join(t.span, v.span) };
      }
      line.ops.push(op);
      line.span = join(line.span, op.span);
    }
    const arrow = next();
    line.span = join(line.span, arrow.span);
    for (;;) {
      const target = peek();
      if (target.kind !== 'word' && target.kind !== 'string') fail(`=> のあとに、状態を「名前 状態」で書きます（状態は on・off。電動機は star・delta・forward・reverse も）${EXAMPLE}`, target.kind === 'newline' || target.kind === 'eof' ? arrow.span : target.span);
      next();
      const state = peek();
      if (state.kind !== 'word') fail(`${target.text} の後に、状態（on・off。電動機は star・delta・forward・reverse も）を書きます${EXAMPLE}`, state.kind === 'newline' || state.kind === 'eof' ? target.span : state.span);
      next();
      line.sees.push({ target: text(target), state: text(state) });
      line.span = join(line.span, state.span);
      if (!isPunct(peek(), ',')) break;
      next();
      // , の後で改行してもよい
      skipNewlines();
    }
    endOfStatement();
    return line;
  };

  const parseBlockBody = (what: string, open: Token): Stmt[] => {
    const body: Stmt[] = [];
    for (;;) {
      skipNewlines();
      const t = peek();
      if (isPunct(t, '}')) {
        next();
        return body;
      }
      if (t.kind === 'eof') {
        errors.push({ message: `${what} を閉じる } がありません`, span: open.span });
        return body;
      }
      const s = parseStatement();
      if (s) body.push(s);
    }
  };

  const parseStatement = (): Stmt | undefined => {
    try {
      const t = peek();
      const n = peek(1);
      // 線番: の付いた配線
      if ((t.kind === 'word' || t.kind === 'string') && isPunct(n, ':')) {
        next();
        next();
        skipNewlines();
        const s = parseChain([text(t)], t.span);
        endOfStatement();
        return s;
      }
      // [線番, 線番, …]: の付いた配線（[ の後が「単語 , 」か「単語 ] :」のときだけ。端子の並びと区別する）
      if (isPunct(t, '[')) {
        let k = 1;
        const labels: Text[] = [];
        while (peek(k).kind === 'word' || peek(k).kind === 'string') {
          labels.push(text(peek(k)));
          k++;
          if (isPunct(peek(k), ',')) k++;
          else break;
        }
        if (labels.length && isPunct(peek(k), ']') && isPunct(peek(k + 1), ':')) {
          p += k + 2;
          skipNewlines();
          const s = parseChain(labels, t.span);
          endOfStatement();
          return s;
        }
      }
      if ((t.kind === 'word' || t.kind === 'string') && isPunct(n, '=')) {
        const s = parseDevice();
        endOfStatement();
        return s;
      }
      if (isWord(t, 'operation') && n.kind === 'string') {
        // operation "工程名" 10s off M2, M3（秒と off は省ける）
        next();
        next();
        const stmt: OperationStmt = { type: 'operation', name: text(n), off: [], span: join(t.span, n.span) };
        if (peek().kind === 'word' && !isWord(peek(), 'off')) {
          stmt.seconds = text(next());
          stmt.span = join(stmt.span, stmt.seconds.span);
        }
        if (isWord(peek(), 'off')) {
          const off = next();
          for (;;) {
            const d = peek();
            if (d.kind !== 'word' && d.kind !== 'string') fail('off の後に、その工程で止まっている機器名を書きます（off M2, M3）', d.kind === 'newline' || d.kind === 'eof' ? off.span : d.span);
            next();
            stmt.off.push(text(d));
            stmt.span = join(stmt.span, d.span);
            if (!isPunct(peek(), ',')) break;
            next();
          }
        }
        endOfStatement();
        return stmt;
      }
      if (isWord(t, 'expect') && (n.kind === 'string' || isPunct(n, '{'))) {
        // expect "名前" { 操作 … => 名前 状態, … }（1 行に 1 つ。前の行の続きから動かす）
        next();
        if (n.kind !== 'string') fail('expect には名前が必要です（例: expect "運転と停止" { PB2 => MC1 on }）', n.span);
        next();
        const open = expectPunct('{', 'expect の名前の後に { が必要です（例: expect "運転と停止" { PB2 => MC1 on }）');
        const stmt: ExpectStmt = { type: 'expect', name: text(n), lines: [], span: join(t.span, n.span) };
        for (;;) {
          skipNewlines();
          const s = peek();
          if (isPunct(s, '}')) {
            next();
            break;
          }
          if (s.kind === 'eof') {
            errors.push({ message: 'expect を閉じる } がありません', span: open.span });
            break;
          }
          // 行ごとに読む（誤りのある行は、その行だけを読み飛ばす）
          try {
            stmt.lines.push(parseExpectLine());
          } catch (e) {
            if (!(e instanceof Bail)) throw e;
            recover();
          }
        }
        return stmt;
      }
      if (isWord(t, 'sheet') && (n.kind === 'word' || n.kind === 'string' || isPunct(n, '{'))) {
        next();
        const block: SheetBlock = { type: 'sheet', body: [], span: t.span };
        // sheet ID "名前" { / sheet "名前" { / sheet ID {。ID に空白などがあるときは、文字列を 2 つ続けて書く（1 つ目が ID）
        if (peek().kind === 'word' || (peek().kind === 'string' && peek(1).kind === 'string')) block.id = text(next());
        if (peek().kind === 'string') block.name = text(next());
        const open = expectPunct('{', 'sheet の後に { が必要です（例: sheet S1 "主回路" { … }）');
        block.span = join(t.span, open.span);
        if (!block.id && !block.name) fail('sheet にはシートの ID か名前が必要です（例: sheet "主回路" { … }）', block.span);
        block.body = parseBlockBody('sheet', open);
        return block;
      }
      if (isWord(t, 'wire') && n.kind !== 'eof' && !isWord(n, '--')) {
        next();
        const attrs = parseAttrs();
        const open = expectPunct('{', 'wire の後に { が必要です（例: wire KIV 3.5sq black { … }）');
        const block: WireBlock = { type: 'wire', attrs, body: [], span: join(t.span, open.span) };
        block.body = parseBlockBody('wire', open);
        return block;
      }
      if (isWord(t, 'comment')) {
        next();
        const target = parseEndpoints();
        const s = peek();
        if (s.kind !== 'string') fail('comment は「comment 機器名.端子ID "コメント"」と書きます', s.span);
        next();
        if (target.length !== 1) fail('comment の端子は 1 つだけ書きます', target[0].span);
        const stmt: CommentStmt = { type: 'comment', target: target[0], text: text(s), span: join(t.span, s.span) };
        endOfStatement();
        return stmt;
      }
      if (t.kind === 'word' && (SETTING_KEYS as readonly string[]).includes(t.text) && (n.kind === 'string' || n.kind === 'word') && !isWord(n, '--')) {
        next();
        next();
        const stmt: SettingStmt = { type: 'setting', key: text(t), value: text(n), span: join(t.span, n.span) };
        endOfStatement();
        return stmt;
      }
      if (isPunct(t, '}')) {
        next();
        fail('対応する { のない } です', t.span);
      }
      const s = parseChain([], t.span);
      endOfStatement();
      return s;
    } catch (e) {
      if (!(e instanceof Bail)) throw e;
      recover();
      return undefined;
    }
  };

  const body: Stmt[] = [];
  for (;;) {
    skipNewlines();
    if (peek().kind === 'eof') break;
    const before = p;
    const s = parseStatement();
    if (s) body.push(s);
    // 読み飛ばしで進まなかった場合（閉じ括弧だけが残ったなど）は 1 つ進めて止まらないようにする
    if (p === before) next();
  }
  return { program: { body }, errors };
}
