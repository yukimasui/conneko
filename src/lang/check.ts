/**
 * 配線言語（.cnk）のコンパイルと電気的なチェックをまとめて行い、結果をソースの位置つきの診断にする。
 *
 * 構文・名前の解決に誤りがなければ、できた図面データに既存の配線チェック（src/check）をかけ、
 * 指摘を、その電線・機器を書いた行に戻す。プログラミング言語のコンパイラの「型エラー」にあたる。
 */
import { checkDiagram, type CheckIssue } from '../check/checkDiagram';
import { wireName } from '../check/wireName';
import { compile, type CompileOptions, type CompileResult, type Diagnostic } from './compile';
import type { Span } from './lexer';

export interface CheckResult extends CompileResult {
  /** 配線チェックの指摘（構文・名前の解決に誤りがあるときは空） */
  issues: CheckIssue[];
  /** 電気的なチェックを行ったか（構文・名前の解決に誤りがあると行わない） */
  checked: boolean;
}

/** 指摘を戻す先（電線 ID・機器名 → ソースの位置と、図面 JSON の中の場所） */
export interface PlaceOf {
  span?: Span;
  path?: string;
  /** 利用者に見せる電線の呼び名（wireName）。電線 ID は自動採番で利用者には分からないので、「関連」の表示と、文で名指しされた電線の判定に使う */
  name?: string;
}

/** 文に、その ID が単語として出てくるか（W1 が W12 の一部に当たらないように、前後が英数字でないことを見る。ID は任意の文字列） */
function mentions(message: string, id: string): boolean {
  if (!id) return false;
  for (let at = message.indexOf(id); at >= 0; at = message.indexOf(id, at + 1)) {
    const prev = message[at - 1] ?? '';
    const next = message[at + id.length] ?? '';
    if (!/[A-Za-z0-9]/.test(prev) && !/[A-Za-z0-9]/.test(next)) return true;
  }
  return false;
}

const before = (a: Span | undefined, b: Span | undefined) => {
  if (!a || !b) return (a ? 0 : 1) - (b ? 0 : 1);
  return a.start.line - b.start.line || a.start.col - b.start.col;
};

/** 構文・名前の解決の指摘を、書いた位置の順に並べる */
export function sortCompileDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  return [...diagnostics].sort((a, b) => before(a.span, b.span));
}

/**
 * 配線チェックの指摘を、その電線・機器を書いた位置つきの診断にする（重いものから、書いた位置の順）。
 * wires・devices は、電線 ID・機器名 → 書いた位置（配線言語は文の位置、図面 JSON は要素の位置と場所）。
 * expects は、動きの期待の行（「期待の番号:行の番号」）→ 書いた位置。動きの期待の指摘は、その行を指す
 */
export function issuesToDiagnostics(issues: CheckIssue[], places: { wires: Map<string, PlaceOf>; devices: Map<string, PlaceOf>; expects?: Map<string, PlaceOf> }): Diagnostic[] {
  const order = { error: 0, warning: 1, info: 2 };
  const checked = issues.map((issue): Diagnostic => {
    const all = [
      ...issue.wires.map((id) => ({ label: places.wires.get(id)?.name ?? id, place: places.wires.get(id), wire: true })),
      ...issue.devices.map((id) => ({ label: id, place: places.devices.get(id), wire: false })),
    ];
    const located = all.filter((p): p is { label: string; place: PlaceOf & { span: Span }; wire: boolean } => !!p.place?.span);
    // 指摘の位置: 文中で名指しされた電線 > いちばん後ろの行に書いた電線（同じネットに後から足した電線が原因のことが多い）> 最初の機器
    const wirePlaces = located.filter((p) => p.wire);
    const named = wirePlaces.find((p) => (p.place.name ? issue.message.includes(p.place.name) : mentions(issue.message, p.label)));
    const latest = wirePlaces.reduce<(typeof located)[number] | undefined>((best, p) => (!best || before(best.place.span, p.place.span) < 0 ? p : best), undefined);
    // 動きの期待の指摘は、その期待の行を指す（関わる機器は「関連」に出す）
    const line = issue.expect ? places.expects?.get(`${issue.expect.case}:${issue.expect.step}`) : undefined;
    const lineAt = line?.span ? { label: '', place: line as PlaceOf & { span: Span }, wire: false } : undefined;
    const first = lineAt ?? named ?? latest ?? located[0];
    const rest = located.filter((p) => p !== first);
    // 同じ行を指すものは 1 つにまとめる
    const seen = new Set(first ? [first.place.span.start.line] : []);
    const related = rest.filter((p) => !seen.has(p.place.span.start.line) && seen.add(p.place.span.start.line));
    const path = line?.path ?? first?.place.path ?? all.find((p) => p.place?.path)?.place?.path;
    return {
      severity: issue.severity,
      code: issue.rule,
      message: issue.message,
      phase: 'check',
      ...(first ? { span: first.place.span } : {}),
      ...(path ? { path } : {}),
      ...(related.length ? { related: related.slice(0, 4).map((p) => ({ label: p.label, span: p.place.span })) } : {}),
      ...(issue.estimated ? { estimated: true } : {}),
    };
  });
  return checked.sort((a, b) => order[a.severity] - order[b.severity] || before(a.span, b.span));
}

export function checkSource(source: string, options: CompileOptions): CheckResult {
  const result = compile(source, options);
  const diagnostics = sortCompileDiagnostics(result.diagnostics);
  if (!result.ok) return { ...result, diagnostics, issues: [], checked: false };

  const issues = checkDiagram(result.diagram, options.lookup);
  const toPlaces = (m: Map<string, Span>) => new Map([...m].map(([k, span]) => [k, { span }]));
  const wires = toPlaces(result.map.wires);
  for (const w of result.diagram.wires) {
    const p = wires.get(w.id);
    if (p) (p as PlaceOf).name = wireName(w);
  }
  const checked = issuesToDiagnostics(issues, { wires, devices: toPlaces(result.map.devices), expects: toPlaces(result.map.expects) });
  return { ...result, diagnostics: [...diagnostics, ...checked], issues, checked: true };
}

const SEVERITY_NAMES = { error: 'error', warning: 'warning', info: 'info' } as const;

/** 画面上の幅（全角は 2 桁と数える。^ の位置を合わせるため） */
function displayWidth(s: string): number {
  let w = 0;
  for (const c of s) w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(c) ? 2 : 1;
  return w;
}

/**
 * コンパイラ風の表示にする。
 *
 *   conveyor.cnk:12:3: error[unknown-terminal]: ELB1（NV32-SV）に端子 7 はありません…
 *      12 |   ELB1.7 -- MC1.1/L1
 *         |   ^^^^^^
 */
export function formatDiagnostic(d: Diagnostic, source: string, file = ''): string {
  const head = `${SEVERITY_NAMES[d.severity]}[${d.code}]: ${d.message}${d.estimated ? '（機器の仕様に推定の値を含む）' : ''}`;
  if (!d.span) return `${file ? `${file}: ` : ''}${head}${d.path ? `（${d.path}）` : ''}`;
  const { start, end } = d.span;
  const lines = source.split('\n');
  const text = (lines[start.line - 1] ?? '').replace(/\r$/, '').replace(/\t/g, ' ');
  const chars = [...text];
  const lead = displayWidth(chars.slice(0, start.col - 1).join(''));
  const until = end.line === start.line ? end.col - 1 : chars.length;
  const width = Math.max(1, displayWidth(chars.slice(start.col - 1, until).join('')));
  const gutter = String(start.line).padStart(5);
  const out = [`${file ? `${file}:` : ''}${start.line}:${start.col}: ${head}`, `${gutter} | ${text}`, `${' '.repeat(5)} | ${' '.repeat(lead)}${'^'.repeat(width)}`];
  if (d.path) out.push(`${' '.repeat(5)} = 場所: ${d.path}`);
  for (const r of d.related ?? []) out.push(`${' '.repeat(5)} = 関連: ${r.label}（${r.span.start.line} 行目）`);
  return out.join('\n');
}

/** 診断の件数のまとめ（例: 「エラー 2 件、警告 1 件」） */
export function summarize(diagnostics: Diagnostic[]): string {
  const n = (s: Diagnostic['severity']) => diagnostics.filter((d) => d.severity === s).length;
  const parts = [n('error') ? `エラー ${n('error')} 件` : '', n('warning') ? `警告 ${n('warning')} 件` : '', n('info') ? `注意 ${n('info')} 件` : ''].filter(Boolean);
  return parts.length ? parts.join('、') : '指摘なし';
}

/** 電気的なチェックで確かめる項目（「指摘なし」のときに、何を確かめたかを示す） */
export const CHECKED_ITEMS = ['未接続', '短絡・混触', '電圧・極性', '保護機器', '電線の太さ', '接点・出力の定格', '信号の種類', '安全回路', 'PLC', 'エア', '線番'];

/**
 * まとめに添える 1 行。構文・名前のエラーで電気的なチェックを行わなかったときはそのこと、
 * 指摘がなかったときは確かめた項目。どちらでもなければ undefined
 */
export function checkNote(result: { checked: boolean; diagnostics: Diagnostic[] }): string | undefined {
  if (!result.checked) return '構文・名前のエラーがあるため、電気的なチェックはまだ行っていません';
  if (!result.diagnostics.length) return `確認した項目: ${CHECKED_ITEMS.join('、')}`;
  return undefined;
}

/** まとめと添える 1 行（例: 「エラー 2 件（構文・名前のエラーがあるため、…）」） */
export function summarizeResult(result: { checked: boolean; diagnostics: Diagnostic[] }): string {
  const note = checkNote(result);
  return note ? `${summarize(result.diagnostics)}。${note}` : summarize(result.diagnostics);
}
