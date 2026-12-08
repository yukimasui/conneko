/**
 * 配線言語（.cnk）のコマンドライン。
 *
 *   npm run cnk -- check <ファイル.cnk|図面.json|->      構文・名前の解決・電気的なチェックをして、指摘をコンパイラ風に表示する
 *   npm run cnk -- fix <ファイル.cnk|-> [出力先.cnk]       色・太さの指摘を、電線を書いた行の色・太さを書き換えて直す（src/lang/fix.ts）。直したあとの検査の結果も出す
 *   npm run cnk -- build <ファイル.cnk|図面.json|-> [出力先.json]  図面 JSON（conneko-diagram）にする。アプリの「開く」で読み込める
 *   npm run cnk -- print <図面.json|-> [出力先.cnk]       図面 JSON を配線言語にする（--positions で機器の位置も書く。配線言語を渡すと整えて出し直す）
 *   （ファイル名の代わりに - と書くと標準入力から読む。形式は中身で決まる。build - で出力先を省くと、JSON を標準出力へ、指摘は標準エラーへ出す）
 *   npm run cnk -- devices [検索語 …] [--all]             機器カタログから機器種別を探す（画面のパレットと同じ探し方。合う順に、上位だけ。--all で全部）
 *   npm run cnk -- terminals <機器種別> [名前=値 …]        機器の端子・コネクタのピンとパラメータを表示する（`種別(名前=値, …)` とも書ける）
 *   npm run cnk -- values                                  電線の色・太さ・種類、端末処理、ケーブルなど、書ける値の一覧
 *   npm run cnk -- guide                                   配線言語の短い書き方ガイドを出す（生成AIのプロンプトに入れるものと同じ）
 *   npm run cnk -- prompt <ファイル> [--json] [--catalog] [--task "依頼文"]  生成AIに貼るプロンプトを出す（既定は配線言語。--json で図面 JSON、--catalog で機器種別の一覧つき）
 *   npm run cnk -- io <ファイル> [--all]                   PLC の入出力の表（入出力番号・端子・線番・コメント・つながる機器。--all で未使用の点も）
 *   npm run cnk -- nets <ファイル> [機器名.端子] [--through] [--closed] [--pins]  同じ電位でつながる端子のまとまり（線番つき）。--through で機器の中の導通も通す。
 *                                                              --closed で接点・開閉器も閉じたとして通す（直列の接点の先まで）
 *   npm run cnk -- templates                               回路テンプレートの一覧
 *   npm run cnk -- template <id>                           回路テンプレートの配線言語のソース
 *
 * check・build は、配線言語も図面 JSON も同じ経路（src/io/source.ts の readSource）で読む。
 * check は、エラーがあれば終了コード 1 を返す（--strict を付けると警告でも 1）。print は、名前の解決にエラーがあれば指摘を出して 1。
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadLogic, loadName, logicReport, windingsOf } from '../src/check/logic';
import { isAdjustableOverload, SETTING_RANGE } from '../src/check/protection';
import { controlName, createSimulator, MODE_NAMES, operate, parseOperation, safetyHints, startSession, type SimControl, type SimSession, type Simulator } from '../src/check/simulate';
import { hasEstimates } from '../src/devices/estimates';
import { expectSummary, runExpect } from '../src/check/expect';
import { coilSurgeSuppressed, hasInductiveCoil } from '../src/devices/surge';
import { buildModel, key, UnionFind, type Model } from '../src/check/model';
import { CABLE_SPECS } from '../src/data/cables';
import { TERMINATIONS } from '../src/data/terminations';
import { TUBE_COLORS, TUBE_ODS, TUBE_TYPES } from '../src/data/tubes';
import { WIRE_COLORS, WIRE_TYPES } from '../src/data/wires';
import { buildFamilies } from '../src/devices/familyRules';
import { ampParam, ampPick, fitsAmp, mainRating, splitAmp } from '../src/devices/rating';
import { resolveDevice } from '../src/devices/resolve';
import type { DeviceDefinition, ParamValues } from '../src/devices/types';
import { CATEGORY_NAMES, isFamilyWord, onlyInDescription, score, searchEntries, type Entry } from '../src/editor/paletteSearch';
import { buildPrompt, WIRING_RULES } from '../src/io/prompt';
import { detectFormat, readSource, stripFence, type SourceFormat, type SourceResult } from '../src/io/source';
import { checkNote, formatDiagnostic, summarize } from '../src/lang/check';
import { fixSource } from '../src/lang/fix';
import { LANGUAGE_GUIDE } from '../src/lang/guide';
import { resolveTerminal, unknownTypeMessage, type NameScope } from '../src/lang/names';
import { printDiagram } from '../src/lang/print';
import { toDiagramFile } from '../src/model/diagram';
import { hasIo, ioHosts, ioSystem } from '../src/model/io';
import { suggest } from '../src/lang/suggest';
import { circuitTemplates, getCircuitTemplate } from '../src/templates';

/** 機器カタログを読み込む（アプリは Vite の import.meta.glob で読むが、ここではファイルを直接読む） */
async function loadCatalog(): Promise<DeviceDefinition[]> {
  const dir = resolve(import.meta.dirname, '../src/devices/catalog');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const mods = await Promise.all(files.map((f) => import(pathToFileURL(resolve(dir, f)).href)));
  return mods.map((m) => m.default as DeviceDefinition).filter((d) => !!d && typeof d.type === 'string');
}

/** `--task "依頼文"` は値を取るので、先に取り出す（ほかの引数と混ぜない） */
let task: string | undefined;
const args = process.argv.slice(2).filter((a, i, all) => {
  if (a.startsWith('--task=')) {
    task = a.slice('--task='.length);
    return false;
  }
  if (a === '--task') return false;
  if (all[i - 1] === '--task') {
    task = a;
    return false;
  }
  return true;
});
const flags = new Set(args.filter((a) => a.startsWith('--')));
const [command, ...rest] = args.filter((a) => !a.startsWith('--'));

const USAGE = `使い方: npm run cnk -- <コマンド> …
  check <ファイル|->          構文・名前・配線を検査して指摘を出す（--strict で警告も失敗扱い）。図面に書いた動きの期待（expect "名前" { PB2 => MC1 on }）も、そのとおりに動くか確かめる
  fix <ファイル|-> [出力]     色・太さの指摘を自動で直す（電線を書いた行の色・太さだけを書き換え、直したあとの検査の結果も出す）
  build <入力|-> [出力.json]  図面 JSON に書き出す（入力の次が出力。例: build in.cnk out.json）
  print <図面.json|->         図面 JSON を配線言語にする（--positions で位置も。配線言語を渡すと整えて出し直す）
  devices [検索語 …] [--all]  機器種別を探す（1 語ずつ探すのが確実。複数の語は「すべてに合う」で絞り込む）
  terminals <機器種別> [名前=値 …]  端子・ピン・パラメータを見る
  values                      電線の色・太さ・種類、端末処理など、書ける値の一覧
  guide                       配線言語の書き方と、配線の決まり（最初に読む。これ 1 つで書き始められる）
  rules                       配線の決まりだけ（保護・接地・線番・インタロック・PLC のコモンなど、電気的な約束事）
  prompt <ファイル> [--json] [--catalog] [--task "依頼文"]  生成AIに貼るプロンプト
  io <ファイル> [--all]       PLC の入出力の表
  nets <ファイル> [機器名.端子] [--through] [--closed] [--pins]  同じ電位でつながる端子のまとまり（--closed は接点を閉じたとして、直列の先まで）
  logic <ファイル> [機器名]   動きの読み返し（コイル・表示灯・電磁弁・モーターごとに、どの接点・出力が閉じたときに電圧がかかるか）
  sim <ファイル> [操作 …]     動かして確かめる（操作を順に行い、そのたびに電圧がかかるものを出す。操作を書かなければ、操作できるものの一覧）
                              操作: PB2（押して離す。押しボタン以外は入・切の切り替え）、+PB2（押したまま・ON）、-PB2（離す・OFF）、COS1=2（切り換えスイッチを位置 2 にする。機器名=位置）、TR1（タイマーの時間がたつ）、+THR1（サーマルリレーがトリップ。-THR1 でリセット）
  templates / template <id>   回路テンプレート（よくある回路の見本）の一覧 / ソース。書き方の手本になる
ファイル名の代わりに - と書くと標準入力から読む（check・build・print）。詳しくは scripts/cnk.ts の先頭と docs/wiring-language.md`;

function usage(): never {
  console.error(USAGE);
  process.exit(2);
}
if (command === '-h' || command === 'help' || (command === undefined && (flags.has('--help') || process.argv.length <= 2))) {
  console.log(USAGE);
  process.exit(0);
}
if (!command) usage();

/** ファイルを読む。なければ、スタックではなく 1 行で知らせる */
function read(file: string): string {
  try {
    return readFileSync(file === '-' ? 0 : file, 'utf8');
  } catch (e) {
    console.error(`${file} を読めません（${(e as NodeJS.ErrnoException).code ?? (e as Error).message}）`);
    process.exit(2);
  }
}

const defs = await loadCatalog();
const byType = new Map(defs.map((d) => [d.type, d]));
const lookup = (type: string) => byType.get(type);

/** 拡張子で表記を決める（ほかは中身で決める） */
// head などで出力が途中で閉じられても、スタックを出さずに終わる
process.stdout.on('error', (e: NodeJS.ErrnoException) => process.exit(e.code === 'EPIPE' ? 0 : 1));
const STDIN = '-';
const formatOf = (file: string): SourceFormat | undefined => (/\.json$/i.test(file) ? 'json' : /\.cnk$/i.test(file) ? 'cnk' : undefined);

/** ファイルを読んで検査する */
function load(file: string, format = formatOf(file)): SourceResult {
  return readSource(read(file), { lookup, defs, ...(format ? { format } : {}) });
}

/** 表示する名前（標準入力は「標準入力」） */
const shown = (file: string) => (file === STDIN ? '標準入力' : file);
const nameOf = (file: string) => (file === STDIN ? '標準入力' : basename(file));

/** 指摘をすべて表示する */
/** sim の「はじめ」の行（切り換えスイッチがあれば、はじめの位置も言う） */
function startLine(sim: Simulator): string {
  const selectors = sim.controls.filter((c) => c.kind === 'selector').map((c) => `${c.label}=${c.home}`);
  return `はじめ（何も操作していない${selectors.length ? `。切り換えスイッチの位置は ${selectors.join('・')}` : ''}）:`;
}

function printDiagnostics(file: string, result: SourceResult, out: (text: string) => void = console.log) {
  for (const d of result.diagnostics) out(`${formatDiagnostic(d, result.source, shown(file))}\n`);
}

/** `種別(名前=値, …)` または `種別 名前=値 …` を、機器種別とパラメータに分ける */
function typeAndParams(args: string[]): { type: string; pairs: string[] } {
  const text = args.join(' ');
  const m = /^([^\s(]+)\s*\((.*)\)\s*$/.exec(text);
  if (m) return { type: m[1], pairs: m[2].split(',').map((x) => x.trim()).filter(Boolean) };
  return { type: args[0], pairs: args.slice(1) };
}

/** devices で出す、ファミリーの数と、ファミリーごとの機種の数 */
const MAX_FAMILIES = 8;
const MAX_MEMBERS = 4;

/** 表示上の幅（全角は 2 桁） */
function width(s: string): number {
  let w = 0;
  for (const c of s) w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(c) ? 2 : 1;
  return w;
}
const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - width(s)));

interface Net {
  keys: string[];
  /** 表示する端子（機器名.端子ID） */
  names: string[];
  wireNos: string[];
}

/**
 * 同じ電位でつながる端子のまとまり。既定は、電線・リンク・ケーブル・端子台（分類 terminal）の中の導通でつながる範囲
 * （電線の線番の単位。checkWireNoMismatch と同じ）。through なら、機器の中の常時導通（ブレーカーの極など）も通す。
 * through が 'closed' なら、接点・開閉器（a 接点・b 接点・接触器の主接点・出力）も閉じたとして通す。
 * 電線がつながっていない端子だけのまとまりは出さない。コネクタのピン（`#` のある端子）は pins のときだけ出す
 */
function netsOf(m: Model, through: boolean | 'closed', pins: boolean): Net[] {
  const line = new UnionFind();
  for (const w of m.wires) line.union(key(w.from.device, w.from.terminal), key(w.to.device, w.to.terminal));
  for (const [a, b] of m.labelLinks) line.union(a, b);
  for (const [a, b] of m.cablePairs) line.union(a, b);
  for (const { device, def, r } of m.devices.values()) {
    if (def.category !== 'terminal') continue;
    for (const l of r.links) if (!l.switch) line.union(key(device.id, l.from), key(device.id, l.to));
  }
  // closed: 接点・開閉器をすべて閉じたとしてつながる範囲（m.all）。直列に入れた接点の先まで、ひとつながりで確かめられる
  const groupOf = (k: string): string => (through === 'closed' ? m.all.find(k) : through ? m.fixed.find(k) : line.find(k));
  const wired = new Set<string>();
  const nos = new Map<string, Set<string>>();
  for (const w of m.wires) {
    for (const e of [w.from, w.to]) wired.add(key(e.device, e.terminal));
    const g = groupOf(key(w.from.device, w.from.terminal));
    if (w.wireNo) nos.set(g, (nos.get(g) ?? new Set()).add(w.wireNo));
  }
  const groups = new Map<string, string[]>();
  for (const k of m.terminals.keys()) {
    if (!pins && k.slice(k.indexOf(':') + 1).includes('#')) continue;
    const g = groupOf(k);
    groups.set(g, [...(groups.get(g) ?? []), k]);
  }
  const out: Net[] = [];
  for (const [g, keys] of groups) {
    if (!keys.some((k) => wired.has(k))) continue;
    // リンクは `<名前>` と書く（同じ名前は 1 つにまとめる）
    const names = keys.map((k) => {
      const info = m.terminals.get(k)!;
      return info.def.netLabel ? `<${String(info.device.params?.[info.def.netLabel.param] ?? '')}>` : k.replace(':', '.');
    });
    out.push({ keys, names: [...new Set(names)], wireNos: [...(nos.get(g) ?? [])] });
  }
  return out.sort((a, b) => a.names[0].localeCompare(b.names[0], 'ja', { numeric: true }));
}

/** `機器名.端子` から端子のキーを探す（端子 ID、なければ印字・`/` で区切った一部。1 つに決まるときだけ） */
function findTerminal(m: Model, text: string): string | undefined {
  const dot = text.indexOf('.');
  if (dot <= 0) return undefined;
  const device = text.slice(0, dot);
  const term = text.slice(dot + 1);
  if (m.terminals.has(key(device, term))) return key(device, term);
  const found = [...m.terminals.values()].filter((t) => t.device.id === device && (t.terminal.label === term || t.terminal.id.split('/').includes(term)));
  if (found.length === 1) return found[0].key;
  // 配線言語と同じ書き方（印字、入出力番号 IN1.R000 → 変換端子台の端子）でも探す
  const scope: NameScope = {
    byId: new Map(m.diagram.devices.map((d) => [d.id, d])),
    resolved: new Map([...m.devices].map(([id, d]) => [id, d.r])),
    cables: m.diagram.wires.filter((w) => [w.from, w.to].every((r) => m.devices.get(r.device)?.r.terminal(r.terminal)?.role === 'connector')),
  };
  const r = resolveTerminal(scope, device, term);
  return r.kind === 'ok' && m.terminals.has(key(r.ref.device, r.ref.terminal)) ? key(r.ref.device, r.ref.terminal) : undefined;
}

const commands: Record<string, () => void> = {
  /** 検査して指摘を表示する */
  check: () => {
    const file = rest[0] ?? usage();
    const result = load(file);
    printDiagnostics(file, result);
    console.log(summaryLine(file, result));
    // 「（機器の仕様に推定の値を含む）」の印の意味と、どの機器種別のことかを 1 度だけ言う
    if (result.diagnostics.some((d) => d.estimated)) {
      const types = [...new Set(result.diagram.devices.filter((d) => { const def = lookup(d.type); return !!def && hasEstimates(def); }).map((d) => d.type))];
      console.log(`指摘の「（機器の仕様に推定の値を含む）」は、関わる機器のデータに、資料で確かめきれていない値があるという印です（この図面では ${types.slice(0, 4).join('、')}${types.length > 4 ? ' など' : ''}。どの値かは npm run cnk -- terminals <機器種別>）。指摘の内容は変わりません。実物を選ぶときに、その機器の資料で確かめます`);
    }
    const fixable = result.issues.filter((i) => i.fix).length;
    if (fixable && result.format === 'cnk' && file !== STDIN) console.log(`色・太さの指摘 ${fixable} 件は、npm run cnk -- fix ${file} で自動で直せます（電線を書いた行の色・太さだけを書き換えます）`);
    // 動きの期待（expect）を書いた図面: 確かめた結果のまとめ（合わない所は、上の指摘に出ている）
    const cases = result.diagram.settings?.expect ?? [];
    if (result.checked && cases.length) {
      const m = buildModel(result.diagram, lookup, () => {});
      console.log(expectSummary(runExpect(m, cases)));
    }
    // エラーがなくなったら、動きの読み返しを勧める（チェックは、書いていない動きが意図どおりかまでは見ないため）
    if (result.ok && file !== STDIN && !result.diagnostics.some((d) => d.severity === 'error')) {
      const loads = loadLogic(buildModel(result.diagram, lookup, () => {})).filter((l) => l.actuator && l.kind !== 'always');
      if (loads.length)
        console.log(
          cases.length
            ? `配線チェックが動きを確かめるのは、expect に書いた操作と状態だけです。ほかの動き（非常停止・サーマルリレーのトリップ・切り換えの位置ごとの動きなど）は、expect に足すか、npm run cnk -- sim ${file} で操作して確かめます（どの接点・出力が閉じたときに電圧がかかるかは npm run cnk -- logic ${file}）`
            : `配線チェックは、動きが意図どおりか（自己保持・順序・切り換えの位置ごとの動き）までは判定しません。意図した動きを expect "運転と停止" { PB2 => MC1 on } のように図面に書いておくと、そのとおりに動くかを check が確かめます（書き方は npm run cnk -- guide の「動きの期待」）。押しボタン・切り換えスイッチなどを操作して動きを見るには npm run cnk -- sim ${file}、どの接点・出力が閉じたときに電圧がかかるかを式で読み返すには npm run cnk -- logic ${file}`,
        );
    }
    process.exit(exitCode(result));
  },
  /** 色・太さの指摘を、ソースに書き込んで直す。直したあとの検査の結果も出す */
  fix: () => {
    const file = rest[0] ?? usage();
    const text = read(file);
    if ((formatOf(file) ?? detectFormat(text)) === 'json') {
      console.error('fix は配線言語（.cnk）を直します。図面 JSON は、print で配線言語にしてから fix するか、アプリで開いて配線チェックの「直す」を使います');
      process.exit(2);
    }
    const source = stripFence(text);
    const fixed = fixSource(source, { lookup, defs });
    const toStdout = file === STDIN && !rest[1];
    const log = toStdout ? console.error : console.log;
    const out = rest[1] ?? file;
    if (fixed.changes.length) {
      if (toStdout) process.stdout.write(fixed.source);
      else writeFileSync(out, fixed.source);
      log(`${toStdout ? '標準入力' : out}: ${fixed.changes.length} 行を直しました`);
      for (const c of fixed.changes) log(`  ${String(c.line).padStart(4)} | ${c.text.trim()}    ← ${c.what.join('、')}`);
    } else {
      if (toStdout) process.stdout.write(source);
      log(`${nameOf(file)}: 自動で直せる色・太さの指摘はありません`);
    }
    if (fixed.skipped) log(`自動では直さなかった指摘が ${fixed.skipped} 件あります（1 つの文で引いた電線の一部だけ色が違うとき。文を分けて色を書きます）`);
    // 直したあとの検査の結果（check をもう一度打たなくてよいように）
    const result = readSource(fixed.source, { lookup, defs, format: 'cnk' });
    log('');
    printDiagnostics(fixed.changes.length && !toStdout ? out : file, result, log);
    log(summaryLine(fixed.changes.length && !toStdout ? out : file, result));
    process.exit(exitCode(result));
  },
  /** 検査して図面 JSON に書き出す */
  build: () => {
    const file = rest[0] ?? usage();
    const given = rest[1];
    // 引数の順は「入力 出力」。出力に .cnk を書いた、入力が無くて出力がある、のは逆に書いたとき
    if (given && (/\.cnk$/i.test(given) || (file !== STDIN && !existsSync(file) && existsSync(given)))) {
      console.error(`build の引数は「入力 [出力.json]」の順です（入力: .cnk か図面 JSON、出力: 書き出す .json）。`);
      console.error(`  正しい書き方: npm run cnk -- build ${/\.cnk$/i.test(given) ? given : 'in.cnk'} ${/\.json$/i.test(file) ? file : 'out.json'}`);
      console.error(`  標準入力から読むなら: cat in.cnk | npm run cnk -- build - out.json`);
      process.exit(2);
    }
    const toStdout = file === STDIN && !given;
    const result = load(file);
    // 標準出力に JSON を出すときは、指摘は標準エラーへ
    const log = toStdout ? console.error : console.log;
    printDiagnostics(file, result, log);
    log(summaryLine(file, result));
    if (!result.ok) {
      console.error('構文・名前の解決にエラーがあるため、図面 JSON は書き出しません');
      process.exit(1);
    }
    const json = `${JSON.stringify(toDiagramFile(result.diagram), null, 2)}\n`;
    if (toStdout) process.stdout.write(json);
    else {
      const out = given ?? file.replace(/\.(cnk|json)$/i, '') + (result.format === 'json' ? '.out.json' : '.json');
      writeFileSync(out, json);
      console.log(`${out} に書き出しました`);
    }
    process.exit(exitCode(result));
  },
  /** 図面 JSON を配線言語にする */
  print: () => {
    const file = rest[0] ?? usage();
    // 図面 JSON でも配線言語でも読む（配線言語を渡すと、整えた書き方で出し直す）
    const result = load(file);
    if (!result.ok) {
      printDiagnostics(file, { ...result, diagnostics: result.diagnostics.filter((d) => d.phase === 'compile') });
      console.error(`${nameOf(file)}: 構文・名前の解決にエラーがあるため、配線言語にしません（${summarize(result.diagnostics)}）`);
      process.exit(1);
    }
    const text = printDiagram(result.diagram, { lookup, positions: flags.has('--positions') });
    if (rest[1]) writeFileSync(rest[1], text);
    else process.stdout.write(text);
  },
  /** 機器カタログから機器種別を探す（画面のパレットと同じ探し方） */
  devices: () => {
    const all = flags.has('--all');
    // 検索語がなければ、今までどおり全機種を 1 行ずつ
    if (!rest.length) {
      for (const d of [...defs].sort((a, b) => (a.type < b.type ? -1 : 1))) console.log(`${d.type.padEnd(40)} ${d.name}（${d.model}）`);
      console.log(`${defs.length} 機種`);
      return;
    }
    const entries: Entry[] = buildFamilies(defs).map((family) => ({ family, members: family.members, def: family.members.find((m) => m.type === family.defaultType) ?? family.members[0] }));
    // 「50A」のような語は、定格で絞る（単位が A の数値のパラメータ＝定格電流・ヒーター呼びなどで、その値を選べる機種だけ。
    // パラメータのない電磁接触器は、主接点の定格がその値以上の機種）。アプリの検索と同じ処理（src/devices/rating.ts）
    const { amp, words: plain } = splitAmp(rest);
    const words = plain.map((w) => w.toLowerCase());
    // 種別（keyence.pz-g41 や pz-g41）や型式に完全一致する機種は、検索の点数にかかわらず先頭に出す
    const query = words.join('');
    // 2: 種別（そのもの、またはメーカー名を除いたもの）、1: 型式（型式全体、または / などで区切った 1 つ）が完全に一致
    const squash = (x: string) => x.toLowerCase().replace(/\s/g, '');
    const exactOf = (d: DeviceDefinition): number => {
      const is = (x: string) => squash(x) === query;
      if (is(d.type) || is(d.type.slice(d.type.indexOf('.') + 1))) return 2;
      // 2 文字以下の語（CR・MC など）は略号。型式の中の 1 語（サージキラーの「CR」）に合っても、型式で引いたとはみなさない
      return is(d.model) || (query.length > 2 && d.model.split(/[\s/／,、]+/).some(is)) ? 1 : 0;
    };
    // 機器の種類の名前（電磁接触器・サーマルリレーなど）で引いたときは、説明文でその種類に触れているだけの別の種類を出さない
    // （「電磁接触器 19A」で、説明に電磁接触器と書いた 6 本出しのモーターなど。ほかに合う種類がないときは、そのまま出す）
    const familyWords = words.filter((w) => isFamilyWord(entries, w));
    const named = (e: Entry) => familyWords.every((w) => e.family.members.some((d) => !onlyInDescription(d, e.family, w)));
    const found = words.length ? searchEntries(entries, words) : entries.filter((e) => !e.family.hidden);
    const results = (familyWords.length && found.some(named) ? found.filter(named) : found)
      // 定格で絞るときは、その定格を選べる機種のあるファミリーだけ
      .filter((e) => e.family.members.some((d) => fitsAmp(d, amp) && (amp === undefined || !words.length || score(d, e.family, words) > 0)))
      .map((e, i) => ({ e, i, exact: Math.max(...e.family.members.map(exactOf)) }))
      .sort((a, b) => b.exact - a.exact || a.i - b.i)
      .map((x) => x.e);
    // 「接地」で探す人は、接地用の機器を探している。機器ではなく電線でつなぐことを、結果の有無にかかわらず伝える
    const groundHint = () => {
      if (words.some((w) => /接地|アース|^pe$|ground|earth/.test(w))) console.log('  接地は、電源（受電）の PE 端子へ電線でつなぎます（例: PS1.PE -- M1.E  green 2sq）。接地用の機器を置かなくても書けます。接地線が多いときは、接地の端子台（phoenix.pt-2.5-pe）で中継します。');
    };
    if (!results.length && amp !== undefined && (words.length ? searchEntries(entries, words) : entries).length) {
      // 語には合うが、その定格を選べる機種がない: 選べる範囲を出す
      const found = (words.length ? searchEntries(entries, words) : entries).flatMap((e) => e.family.members).flatMap((d) => (ampParam(d) ? [ampParam(d)!.values] : []));
      const max = Math.max(0, ...found.flat());
      console.log(`「${rest.join(' ')}」: ${amp}A を選べる機種はありません${found.length ? `（この語に合う機種で選べるのは ${Math.min(...found.flat())}〜${max}A）` : '（この語に合う機種には、電流で選ぶパラメータがありません）'}。`);
      return;
    }
    if (!results.length) {
      // 語は「すべてに合う」で絞り込む。合うものがなければ、1 語ずつの結果を出して手がかりにする
      console.log(words.length > 1 ? `「${rest.join(' ')}」のすべてに合う機器はありません（複数の語は絞り込みです）。1 語ずつ探すと:` : `「${rest[0]}」に合う機器はありません。機器の呼び名（下の一覧）・型式・メーカー名で探せます。`);
      for (const w of words.length > 1 ? words : []) {
        const found = searchEntries(entries, [w]).slice(0, 3);
        console.log(`  ${w}: ${found.length ? found.map((e) => `${e.family.name}（${e.def.type}）`).join('、') : 'なし'}`);
      }
      if (words.length === 1 || words.every((w) => !searchEntries(entries, [w]).length)) {
        // 手がかりのない語のときは、探せる呼び名を分類ごとに出す（別の語を当てずっぽうに試さなくて済むように）
        console.log('機器の呼び名（この語で探せます）:');
        const byCategory = new Map<string, string[]>();
        for (const e of entries) {
          if (e.family.hidden) continue;
          const c = CATEGORY_NAMES[e.family.category];
          byCategory.set(c, [...(byCategory.get(c) ?? []), e.family.name]);
        }
        for (const [c, names] of byCategory) console.log(`  ${c}: ${names.join('、')}`);
        console.log('全機種の一覧は、語なしの `devices` で出せます。');
      }
      groundHint();
      return;
    }
    const shown = all ? results : results.slice(0, MAX_FAMILIES);
    const paramsText = (d: DeviceDefinition) => {
      // 定格で絞ったときは、その定格（以上でいちばん小さい選択肢）を書いた形で出す
      const pick = ampPick(d, amp);
      const ps = (d.params ?? []).map((p) => `${p.key}=${pick?.key === p.key ? pick.value : p.default}`);
      // そのまま宣言に書ける形（種別の後ろに括弧）で出す
      return ps.length ? `(${ps.slice(0, 6).join(', ')}${ps.length > 6 ? ', …' : ''})` : '';
    };
    // 数値の選択肢のあるパラメータ（定格電流・ヒーター呼びなど）は、選べる範囲を添える（一覧の段階で、合う機種を選べるように）
    const rangeText = (d: DeviceDefinition) => {
      const ranges = (d.params ?? []).flatMap((p) => {
        const nums = p.options.map((o) => o.value).filter((v): v is number => typeof v === 'number');
        if (p.input === 'text' || nums.length < 3 || nums.length !== p.options.length) return [];
        // ヒーター呼び: 呼びの値の幅だけ見ると、整定できる電流の上限（呼びのおおよそ 1.2 倍）を小さく読み違える
        const upTo = p.key === 'heater' && isAdjustableOverload(d) ? `。整定できるのは ${Math.round(Math.max(...nums) * SETTING_RANGE.max * 10) / 10}A まで` : '';
        return [`${p.key} ${Math.min(...nums)}〜${Math.max(...nums)}${p.unit ?? ''}${upTo}`];
      });
      return ranges.length ? `  [${ranges.slice(0, 2).join('、')}]` : '';
    };
    // 操作スイッチ・リレーの接点の構成（1a1b など）。名前や型式だけでは a 接点・b 接点の別が分からないため
    const contactText = (d: DeviceDefinition) => {
      if (d.category !== 'control') return '';
      const links = resolveDevice(d, undefined).links;
      // 切り換えスイッチ（位置で閉じる接点）は、a・b ではなく、閉じる位置を出す
      const byPos = links.filter((l) => l.positions?.length);
      if (byPos.length) return `  [切り換えの接点: ${byPos.map((l) => `位置 ${l.positions!.join('・')} で閉`).join('、')}]`;
      const a = links.filter((l) => l.switch === 'NO').length;
      const b = links.filter((l) => l.switch === 'NC').length;
      return a + b ? `  [接点 ${a ? `${a}a` : ''}${b ? `${b}b` : ''}]` : '';
    };
    /** 組み合わせる相手（サーマルリレーには直結できる電磁接触器、電磁接触器には合うサーマルリレー）。選ぶ前に分かるように、一覧に出す */
    const fitsOf = new Map<string, string[]>();
    for (const t of defs) for (const c of t.mountsOn ?? []) fitsOf.set(`${t.maker}|${c}`, [...(fitsOf.get(`${t.maker}|${c}`) ?? []), t.model.split(/\s/)[0]]);
    const pairText = (d: DeviceDefinition) => {
      if (d.mountsOn?.length) return `  [直結できる電磁接触器: ${d.mountsOn.join('・')}]`;
      // 電磁開閉器（サーマルリレー付き）には出さない
      const fit = d.protectionCurrent === undefined ? fitsOf.get(`${d.maker}|${d.model.split(/\s/)[0]}`) : undefined;
      return fit?.length ? `  [合うサーマルリレー: ${fit.join('・')}]` : '';
    };
    const mainText = (d: DeviceDefinition) => {
      const a = mainRating(d);
      return a === undefined ? '' : `  [主接点 ${a}A（AC-3）]`;
    };
    const leadOf = (f: Entry['family'], d: DeviceDefinition) => {
      const i = f.lead.indexOf(d.type);
      return i < 0 ? f.lead.length : i;
    };
    for (const e of shown) {
      const f = e.family;
      // 合った機種（置く機種を先頭に。ほかは検索語に合う度合いの順）
      const hits = f.members
        .map((d) => ({ d, s: words.length ? score(d, f, words) : 1 }))
        .filter((x) => x.s > 0 && fitsAmp(x.d, amp))
        // 並び: 型式がそのまま合った機種、語によく合う機種（「出力」と打ったときの出力ユニットなど）、置く機種、その次に出すと決めた機種（lead）
        .sort(
          (a, b) =>
            exactOf(b.d) - exactOf(a.d) ||
            // 定格で絞ったときは、主接点の定格の小さい（その定格にいちばん近い）機種から
            (amp === undefined ? 0 : (mainRating(a.d) ?? 0) - (mainRating(b.d) ?? 0)) ||
            b.s - a.s ||
            Number(b.d.type === e.def.type) - Number(a.d.type === e.def.type) ||
            leadOf(f, a.d) - leadOf(f, b.d),
        );
      const list = all ? hits : hits.slice(0, MAX_MEMBERS);
      console.log(`${f.name}（${CATEGORY_NAMES[f.category]}${f.hidden ? '。パレットには出ない' : ''}）`);
      for (const { d } of list) console.log(`  ${d.type}${paramsText(d)}  ${d.name} ${d.model}${rangeText(d)}${contactText(d)}${mainText(d)}${pairText(d)}`);
      if (hits.length > list.length) {
        // 絞り込みの観点（入力・出力など）があれば、その内訳を添える（語に足すと、その機種が先に出る）
        const facet = f.facets.find((x) => x.label !== 'メーカー');
        const counts = new Map<string, number>();
        if (facet) {
          for (const { d } of hits) {
            const v = facet.value(d);
            if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
          }
        }
        const breakdown = facet && counts.size > 1 && counts.size <= 6 ? `。${facet.label}で分けると: ${[...counts].map(([v, n]) => `${v} ${n}`).join('・')}（この語を足しても絞れます）` : '';
        // 省いた機種のほうが定格の大きいとき（NF125-SV など）は、そのことと、定格での絞り方を添える
        const maxOf = (ds: DeviceDefinition[]) => Math.max(0, ...ds.flatMap((d) => ampParam(d)?.values ?? []));
        const shownMax = maxOf(list.map((x) => x.d));
        const hiddenMax = maxOf(hits.slice(list.length).map((x) => x.d));
        const bigger = amp === undefined && shownMax > 0 && hiddenMax > shownMax ? `。${hiddenMax}A までの機種があります。定格で絞るには、語に電流を足します（例: devices ${rest.join(' ')} ${Math.min(hiddenMax, shownMax * 2)}A）` : '';
        console.log(`  … ほか ${hits.length - list.length} 機種（--all で全部。型式を語に足すと絞れます${breakdown}${bigger}）`);
      }
    }
    console.log(`${results.length} 種類${results.length > shown.length ? `（上位 ${shown.length} 種類を表示。--all で全部）` : ''}`);
    console.log('書き方: 機器名 = 種別(名前=値)  例: CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)。括弧の中は既定の値で、省けます。選べる値は terminals <種別> で見られます');
    groundHint();
  },
  /** 機器の端子・ピン・パラメータを見る */
  terminals: () => {
    if (!rest.length) usage();
    const { type, pairs } = typeAndParams(rest);
    const def = lookup(type);
    if (!def) {
      console.error(`${unknownTypeMessage(type, defs)}。種別は \`devices <語>\` で探せます`);
      process.exit(1);
    }
    const params: ParamValues = {};
    for (const kv of pairs) {
      const [k, v = ''] = kv.split('=').map((x) => x.trim());
      const opt = def.params?.find((p) => p.key === k)?.options.find((o) => String(o.value) === v);
      params[k] = opt ? opt.value : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
    }
    const r = resolveDevice(def, params);
    console.log(`${def.type}  ${def.name}（${def.model}）  機器名の接頭辞 ${def.labelPrefix}`);
    // 推定の値を含む機器（check の指摘に「機器の仕様に推定の値を含む」と付く）: どの値が推定かを出す
    if (typeof def.estimated === 'string') console.log(`  ※ 推定の値（資料で確かめきれていない値。実機の資料で確かめてから使います）: ${def.estimated}`);
    else if (hasEstimates(def)) console.log('  ※ この機器のデータには、推定の値を含みます（資料で確かめきれていない値。下の説明・端子の注記に「推定」と書いた所。実機の資料で確かめてから使います）');
    if (hasIo(def, params)) {
      console.log('  ※ 下の入出力番号（R000 など）は 1 台目に装着したときのもの。装着位置で変わります（出力ユニットは R200〜 など）。実際の番号は `io <ファイル>` で確かめられます。');
    }
    for (const p of def.params ?? []) {
      console.log(`  パラメータ ${p.key}（${p.label}${p.unit ? ` [${p.unit}]` : ''}） 既定 ${p.default}${p.input === 'text' ? '' : `  選択肢: ${p.options.map((o) => o.value).join(', ')}`}`);
    }
    {
      // 宣言の書き方（パラメータは種別の後ろの括弧に書く）
      const ps = (def.params ?? []).slice(0, 3).map((p) => `${p.key}=${params[p.key] ?? p.default}`);
      console.log(`  書き方: ${def.labelPrefix}1 = ${def.type}${ps.length ? `(${ps.join(', ')})` : ''}${(def.params?.length ?? 0) > 3 ? '  ← ほかのパラメータも同じ括弧の中に書けます' : ''}`);
    }
    // サーマルリレーのヒーター呼びの選び方（選択肢だけでは、どれを選ぶか分からない）
    const heaterParam = def.params?.find((p) => p.key === 'heater');
    if (heaterParam) {
      // 例は、この機種の選択肢から作る（選択肢にない値を例に出さない）
      const values = (heaterParam.options ?? []).map((o) => Number(typeof o === 'object' ? o.value : o)).filter((v) => Number.isFinite(v));
      const range = (v: number) => `${Math.round(v * SETTING_RANGE.min * 100) / 100}〜${Math.round(v * SETTING_RANGE.max * 100) / 100}A`;
      const sample = 3.6;
      const fits = values.filter((v) => sample >= v * SETTING_RANGE.min && sample <= v * SETTING_RANGE.max).sort((x, y) => Math.abs(x - sample) - Math.abs(y - sample));
      const example = fits.length
        ? `例: 定格 ${sample}A の電動機なら ${fits[0]}（整定できる範囲 ${range(fits[0])}）`
        : values.length
          ? `例: ${values[Math.floor(values.length / 2)]} なら、定格 ${range(values[Math.floor(values.length / 2)])} の電動機`
          : '';
      console.log(`  ※ heater（ヒーター呼び）は、つなぐ電動機の定格電流が「呼びのおおよそ 0.8〜1.2 倍」に入るものを選びます（定格電流にいちばん近い呼び。${example}${example ? '。' : ''}合わないと警告 overload-setting。スターデルタ始動で、巻線 1 つ分の電流しか流れない位置（デルタ用の電磁接触器を分岐のブレーカーの二次側から取り、サーマルリレーを主の電磁接触器の二次側に入れる形）では、定格電流の 1/√3（0.58 倍）で選びます。デルタ用へ分かれる前の位置に入れるときは、定格電流そのままで選びます。例: 29A のモーターなら 16.7A が整定できる範囲に入る呼び）`);
    }
    // 6 本出しの電動機: スターデルタ始動で組む機器の電流（定格電流ごとの早見）
    {
      const rated = windingsOf(def).length ? ampParam(def) : undefined;
      if (rated) {
        const r1 = (v: number) => Math.round(v * 10) / 10;
        console.log('  ※ スターデルタ始動での機器の選び方（デルタ用の電磁接触器の一次側を、分岐のブレーカーの二次側から取る形。回路テンプレート star-delta-starter と同じ形）:');
        console.log('      定格電流 → 主・デルタ用の電磁接触器とサーマルリレーに流れる電流（1/√3） ／ スター用の電磁接触器（1/3） ／ 分岐のブレーカーの目安（1.5〜2 倍）');
        for (const v of rated.values) console.log(`      ${String(v).padStart(5)}A → ${r1(v / Math.sqrt(3))}A ／ ${r1(v / 3)}A ／ ${Math.ceil(v * 1.5)}〜${Math.floor(v * 2)}A`);
        console.log('      この電流に合う機器は、語に電流を足して探せます（例: devices 電磁接触器 25A、devices サーマル 24A、devices ブレーカー 63A）。サーマルリレーは、ヒーター呼びの 0.8〜1.2 倍に入れば合います');
      }
    }
    // DC のコイルのサージ吸収素子（内蔵かどうか。内蔵でなければ、接点・出力で切るときに外付けのサージキラーが要る）
    {
      const dcCoil = (def.category === 'contactor' || def.category === 'valve') && hasInductiveCoil(def, r.links) && r.terminals.some((t) => t.role === 'input' && [t.accepts ?? []].flat().some((a) => a.system === 'DC'));
      if (dcCoil) {
        console.log(
          coilSurgeSuppressed(def)
            ? `  コイルのサージ吸収素子: 内蔵${def.estimated?.includes('サージ') ? '（推定）' : ''}。外付けのサージキラーは要りません`
            : `  コイルのサージ吸収素子: ${def.coilSurgeSuppressed === false ? '内蔵していません' : '内蔵かどうか分かりません'}。DC のコイルを接点・PLC の出力で切るときは、ダイオード形のサージキラー（generic.surge-killer.diode）をコイルと並列に付けます（付けないと注意 surge-missing${def.coilSurgeSuppressed === false ? '' : '。内蔵の機種なら不要'}）`,
        );
      }
    }
    // エアのポート: 種類と、つなぐチューブの外径（合わないチューブをつなぐと tube-od-mismatch になる）
    const airText = (id: string) => {
      const a = r.air.get(id);
      if (!a) return 'エア';
      return `エア ${a.kind}${a.tubeOD !== undefined ? `（チューブ φ${a.tubeOD}mm）` : a.male ? `（おねじ${a.thread ? ` ${a.thread}` : ''}。相手のポートへ直接ねじ込む）` : ''}`;
    };
    for (const t of r.terminals) {
      const spec = t.supply ? `電源出力 ${t.supply.system}` : t.connector ? `コネクタ ${t.connector.kind}（${t.connector.pins} ピン）` : t.air ? airText(t.id) : t.signal ? `信号 ${t.signal.dir} ${t.signal.kind}` : '';
      console.log(`  ${t.id.padEnd(12)} ${t.role.padEnd(9)} ${[t.label && t.label !== t.id ? t.label : '', t.note ?? '', spec].filter(Boolean).join(' / ')}`);
    }
    // パラメータの値で端子が増える機器（オートスイッチ付きのシリンダなど）: どの値で何が増えるかを出す
    {
      const have = new Set(r.terminals.map((t) => t.id));
      for (const p of def.params ?? []) {
        if (p.input === 'text') continue;
        const adds = p.options.flatMap((o) => {
          if (o.value === r.params[p.key]) return [];
          const more = resolveDevice(def, { ...r.params, [p.key]: o.value }).terminals.filter((t) => !have.has(t.id));
          return more.length ? [{ value: o.value, ids: more.map((t) => t.id) }] : [];
        });
        if (!adds.length) continue;
        const [first, ...others] = adds;
        const ids = first.ids.length > 6 ? `${first.ids.slice(0, 6).join('、')} など ${first.ids.length} 個` : first.ids.join('、');
        // 端子 ID に「.」を含むもの（オートスイッチ SW1.BN など）は、機器名を前に付けた書き方も示す（SW1 を機器名と取り違えないように）
        const dotted = first.ids.find((id) => id.includes('.'));
        const how = dotted ? `（書くときは機器名を前に付ける: ${def.labelPrefix}1.${dotted}）` : '';
        console.log(`  ※ ${p.key}=${first.value}${others.length ? `（${others.slice(0, 5).map((x) => x.value).join('・')}${others.length > 5 ? ' など' : ''} も）` : ''} にすると端子が増えます: ${ids}${how}`);
      }
    }
    // 接点: どの端子の間が、何で開閉するか（補助接点とサーマルの接点を取り違えないように）
    const contacts = r.links.filter((l) => (l.switch === 'NO' || l.switch === 'NC') && !l.from.includes('#') && !l.to.includes('#'));
    if (contacts.length) {
      const loads = typeof def.internalLoads === 'function' ? def.internalLoads(r.params) : (def.internalLoads ?? []);
      console.log('  接点（端子の間が開閉する）:');
      for (const l of contacts.slice(0, 40)) {
        const by = l.actor ? `${loads.find((x) => x.id === l.actor)?.label ?? l.actor}で動く（この機器のコイルでは動かない）` : l.safetyContact ? '機器の外のもので開く' : l.positions ? `位置 ${l.positions.join('・')} で閉じる` : '';
        // 切り換えスイッチの接点は、どの位置で閉じるかだけを言う（a 接点・b 接点の別は、端子の説明にある）
        const kind = l.positions
          ? '切り換えの接点'
          : l.timed === 'on-delay'
            ? l.switch === 'NO'
              ? '限時 a 接点（電圧がかかってから、時間がたつと閉じる）'
              : '限時 b 接点（電圧がかかってから、時間がたつと開く）'
            : l.timed === 'interval'
              ? '計時中だけ閉じる a 接点（電圧がかかると閉じ、時間がたつと開く。スター用）'
              : l.switch === 'NO'
              ? 'a 接点（動作で閉じる）'
              : 'b 接点（動作で開く）';
        console.log(`    ${`${l.from} – ${l.to}`.padEnd(14)} ${kind}${by ? `  ${by}` : ''}`);
      }
      if (contacts.length > 40) console.log(`    … ほか ${contacts.length - 40} 組`);
      // タイマー: 配線チェック・sim での扱い（どのモードとして動かすか、時間がたったことにする書き方）
      if (contacts.some((l) => l.timed === 'on-delay')) {
        const start = r.terminals.find((t) => /スタート入力/.test(t.note ?? ''));
        console.log(
          (contacts.some((l) => l.timed === 'interval')
            ? `  ※ スターデルタ用のタイマー: 電源の端子に電圧がかかるとスター用の接点が閉じ、設定の時間がたつとスター用が開いてデルタ用が閉じます（電圧が切れると、どちらも開く）`
            : `  ※ タイマーは、オンディレー（電源の端子に電圧がかかってから、設定の時間がたつと限時接点が切り換わる。電圧が切れると、すぐ戻る）として扱います`) +
            `${start ? `。スタート入力 ${start.id} はつながなくてかまいません（電源を入れたときから時間を数えるモードで使う）` : ''}。` +
            `動かして確かめるとき（sim）は、機器名だけを書くと、時間がたったことにします（例: ${def.labelPrefix}1）`,
        );
      }
      // 切り換えスイッチ: 位置の並びと、はじめの位置（sim で選ぶときの書き方も）
      const all = def.schematic?.positions;
      if (all?.length && contacts.some((l) => l.positions)) {
        const open = all.filter((p) => !contacts.some((l) => l.positions?.includes(p)));
        const home = def.schematic?.home ?? all[0];
        console.log(
          `  位置（切り換わる順）: ${all.join(' → ')}（はじめは ${home}${open.length ? `。位置 ${open.join('・')} では、どの接点も閉じません（「切」に使えます）` : ''}）。動かして確かめるとき（sim）は「機器名=位置」と書きます（例: COS1=${all.find((p) => p !== home) ?? home}）`,
        );
      }
    }
    // 中で常時つながっている端子の組（遮断器・サーキットプロテクタの極の一次側と二次側、端子台の両側など）
    {
      const ids = new Set(r.terminals.map((t) => t.id));
      const through = r.links.filter((l) => !l.switch && ids.has(l.from) && ids.has(l.to));
      if (through.length && through.length <= 16) {
        const protects = through.some((l) => l.protects);
        console.log(`  中でつながる端子${protects ? '（極ごとの一次側 – 二次側。保護はこの間に入る）' : '（常時導通）'}: ${through.map((l) => `${l.from} – ${l.to}`).join('、')}`);
      }
    }
    // コネクタのピンとネジ端子が常時導通している機器（MIL 変換端子台など）は、ピン ↔ ネジ端子の対応を出す
    const pinIds = new Set(r.pins.map((p) => p.id));
    const screws = new Map(r.terminals.filter((t) => t.role !== 'connector').map((t) => [t.id, t]));
    const pinPairs = r.links
      .filter((l) => !l.switch)
      .flatMap((l) => (pinIds.has(l.from) && screws.has(l.to) ? [[l.from, l.to]] : pinIds.has(l.to) && screws.has(l.from) ? [[l.to, l.from]] : []));
    if (pinPairs.length) {
      const same = pinPairs.every(([pin, screw]) => pin.slice(pin.indexOf('#') + 1) === screw);
      console.log(`  ピンとネジ端子の対応（常時導通。入出力番号で書くと、ピンと導通するネジ端子になります）:`);
      if (same) console.log(`    コネクタのピン n ↔ ネジ端子 n（n = ${pinPairs[0][1]}〜${pinPairs[pinPairs.length - 1][1]}、${pinPairs.length} 本）`);
      else for (const [pin, screw] of pinPairs) console.log(`    ${pin} ↔ ${screw}`);
    }
    if (r.pins.length) {
      // コネクタのピン（電線は直接つながず、コネクタをケーブルで変換端子台へつなぐ。入出力番号で書けば変換端子台の端子になる）
      console.log(`  ピン（${r.pins.length} 本。電線はコネクタにケーブルでつないだ変換端子台の端子へ。入出力番号で書くと、その端子になります）:`);
      for (const p of r.pins) console.log(`    ${p.id.padEnd(10)} ${(p.label ?? '').padEnd(20)} ${p.role}${p.signal ? ` ${p.signal.dir} ${p.signal.kind}` : ''}`);
    }
    if (hasIo(def, params)) {
      console.log('  ※ 入出力番号（R000 など）は装着位置で変わります（2 台目の出力ユニットは R200〜 など）。実際の番号は `npm run cnk -- io <ファイル>` で確かめられます。');
    }
  },
  /** 書ける値の一覧（電線の色・太さ・種類、端末処理、ケーブルなど。定義から取る） */
  values: () => {
    const list = (items: string[]) => items.join('、');
    console.log('# 書ける値の一覧（配線言語と図面 JSON で同じ値。配線言語では属性を順不同で書き、JSON ではキーに入れる）');
    console.log(`\n電線の色（color。ID か日本語名）\n  ${list(WIRE_COLORS.map((c) => `${c.id}（${c.name}）`))}`);
    console.log('\n電線の種類（wireType）と、その太さ（sizeSq。配線言語では 3.5sq）');
    for (const t of WIRE_TYPES) console.log(`  ${t.id.padEnd(8)} ${t.sizes.join(', ')} sq  ${t.name}`);
    console.log(`\n端末処理（fromTermination・toTermination。配線言語では属性として書く）\n  ${list(TERMINATIONS.map((t) => `${t.id}（${t.name}）`))}`);
    console.log(`\nチューブ（エアのポートどうし）\n  種類 ${list(TUBE_TYPES.map((t) => `${t.id}（${t.name}）`))}\n  外径 ${TUBE_ODS.join(', ')} mm（配線言語では 6mm）\n  色 ${list(TUBE_COLORS.map((c) => `${c.id}（${c.name}）`))}`);
    console.log(`\nコネクタどうしの変換ケーブル（cable）\n  ${list(CABLE_SPECS.map((c) => c.id))}`);
    console.log('\n図面の設定\n  requiredPL: a、b、c、d、e / tubeRoll: 20、100');
    console.log('\n機器ごとのパラメータの選択肢は `npm run cnk -- terminals <機器種別>` で見られます。');
  },
  /** 配線言語の書き方ガイド */
  guide: () => {
    process.stdout.write(LANGUAGE_GUIDE);
    // 書き方に続けて、配線の決まり（色・太さ・接地・分岐など）も出す。最初の 1 回で両方読めるように
    process.stdout.write(`\n${WIRING_RULES}`);
    // ガイドの末尾に、コマンドの案内を足す（プロンプトに入れるガイド本体には含めない）
    console.log(
      '\n---\n（コマンド: 書いたら `npm run cnk -- check <ファイル>` で確かめる。色・太さの指摘は `fix <ファイル>` で自動で直せる。書ける値の一覧は `values`、機器探しは `devices <語>`、機器の端子と接点は `terminals <種別>`、よくある回路の見本は `templates` と `template <id>`。配線の決まりだけを見るなら `rules`。書いたあと、PLC の入出力番号の割り付けは `io <ファイル>`、ある端子がどこへつながっているかは `nets <ファイル> <機器.端子>`（直列に入れた接点の先までたどるなら `--closed` を付ける）で確かめられる。コイル・表示灯・電磁弁・モーターが、どの接点・出力が閉じたときに動くかは `logic <ファイル>` で読み返せる。`sim <ファイル> PB2 PB1 +EMG1` のように操作を並べると、押しボタン・非常停止・PLC の出力を順に操作したときに、何に電圧がかかるかを確かめられる。意図した動きは、同じ操作の書き方で `expect "名前" { PB2 => MC1 on }` と図面に書いておくと、`check` が毎回確かめる（書いていない動きは、チェックは判定しない））',
    );
  },
  /** 配線の決まり（生成AI に渡す文面と同じもの） */
  rules: () => {
    process.stdout.write(WIRING_RULES);
  },
  /** 生成AIに貼るプロンプト */
  prompt: () => {
    const file = rest[0] ?? usage();
    const result = load(file);
    if (!result.ok) {
      printDiagnostics(file, { ...result, diagnostics: result.diagnostics.filter((d) => d.phase === 'compile') });
      console.error(`${nameOf(file)}: 構文・名前の解決にエラーがあるため、プロンプトを作れません（${summarize(result.diagnostics)}）`);
      process.exit(1);
    }
    process.stdout.write(
      buildPrompt(result.diagram, result.issues, { lookup, defs, notation: flags.has('--json') ? 'json' : 'cnk', catalog: flags.has('--catalog'), ...(task ? { task } : {}) }),
    );
  },
  /** PLC の入出力の表 */
  io: () => {
    const file = rest[0] ?? usage();
    const result = load(file);
    if (!result.ok) {
      printDiagnostics(file, { ...result, diagnostics: result.diagnostics.filter((d) => d.phase === 'compile') });
      process.exit(1);
    }
    const d = result.diagram;
    const hosts = ioHosts(d, lookup);
    if (!hosts.length) {
      console.log('入出力を持つ PLC がありません');
      return;
    }
    for (const host of hosts) {
      const sys = ioSystem(d, host, lookup);
      if (!sys) continue;
      for (const u of sys.units) {
        const rows = u.points.map((p) => {
          const at = p.endpoint;
          // 電線をつなぐ端子に、電線でつないだ線番
          const touches = (w: (typeof d.wires)[number]) => !!at && ((w.from.device === at.device && w.from.terminal === at.terminal) || (w.to.device === at.device && w.to.terminal === at.terminal));
          const nos = [...new Set(d.wires.filter((w) => w.wireType !== 'CABLE' && touches(w)).map((w) => w.wireNo ?? ''))].filter(Boolean);
          return {
            address: p.address,
            dir: p.dir === 'in' ? '入力' : '出力',
            terminal: at ? `${at.device}.${at.terminal}` : '（変換端子台なし）',
            wireNo: nos.join('・'),
            comment: p.comment,
            peer: p.connections.map((c) => c.name).join('、'),
            used: p.connections.length > 0 || !!p.comment || nos.length > 0,
          };
        });
        const shown = flags.has('--all') ? rows : rows.filter((r) => r.used);
        console.log(`${sys.host.id} / ${u.device.id}（${u.def.name} ${u.def.model}）  ${u.points.length} 点${u.bareConnectors.length ? `  ケーブル未接続のコネクタ: ${u.bareConnectors.join('、')}` : ''}`);
        if (!shown.length) {
          console.log('  使っている点はありません（--all で全部）');
          continue;
        }
        const w = (f: (r: (typeof rows)[number]) => string, min: number) => Math.max(min, ...shown.map((r) => width(f(r))));
        const [wa, wt, wn, wc] = [w((r) => r.address, 10), w((r) => r.terminal, 16), w((r) => r.wireNo, 4), w((r) => r.comment, 8)];
        console.log(`  ${pad('入出力番号', wa)}  ${pad('方向', 4)}  ${pad('電線をつなぐ端子', wt)}  ${pad('線番', wn)}  ${pad('コメント', wc)}  つながる機器`);
        for (const r of shown) console.log(`  ${pad(r.address, wa)}  ${pad(r.dir, 4)}  ${pad(r.terminal, wt)}  ${pad(r.wireNo, wn)}  ${pad(r.comment, wc)}  ${r.peer}`);
        if (shown.length < rows.length) console.log(`  （使っていない ${rows.length - shown.length} 点は省きました。--all で全部）`);
      }
    }
  },
  /** 同じ電位でつながる端子のまとまり */
  nets: () => {
    const file = rest[0] ?? usage();
    const result = load(file);
    if (!result.ok) {
      printDiagnostics(file, { ...result, diagnostics: result.diagnostics.filter((d) => d.phase === 'compile') });
      process.exit(1);
    }
    const m = buildModel(result.diagram, lookup, () => {});
    const closed = flags.has('--closed');
    let list = netsOf(m, closed ? 'closed' : flags.has('--through'), flags.has('--pins'));
    const target = rest[1];
    if (target) {
      const k = findTerminal(m, target);
      if (!k) {
        console.error(`端子 ${target} が見つかりません（機器名.端子ID の形で、宣言した機器の端子を指定します）`);
        process.exit(1);
      }
      list = list.filter((n) => n.keys.includes(k));
      if (!list.length) {
        // エアのポートは、チューブのつながりを出す（nets は電気のつながりだけを見る）
        const tubes = m.tubes.filter((w) => key(w.from.device, w.from.terminal) === k || key(w.to.device, w.to.terminal) === k);
        if (tubes.length) {
          const other = (w: (typeof tubes)[number]) => (key(w.from.device, w.from.terminal) === k ? w.to : w.from);
          console.log(`${target} はエアのポートです。チューブで ${tubes.map((w) => `${other(w).device}.${other(w).terminal}${w.tubeOD ? `（φ${w.tubeOD}）` : ''}`).join('、')} につながっています（nets が出すのは電気のつながりだけです）`);
        } else console.log(`${target} は、どの電線にもつながっていません`);
        return;
      }
    }
    for (const n of list) {
      console.log(`${n.wireNos.length ? `線番 ${n.wireNos.join('・')}` : '線番なし'}  （${n.names.length} 端子）`);
      console.log(`  ${n.names.join('  ')}`);
    }
    console.log(
      `${list.length} 件${
        closed
          ? '（接点・開閉器をすべて閉じ、PLC・センサーの出力もすべて ON としたときに、つながる範囲。直列に入れた接点の先まで出ます。出力のコモンを通じて、同じユニットの出力点もまとめて出ます。コイル・ランプなどの負荷は通りません。インタロックで同時には閉じない接点（正転と逆転の主接点など）も、すべて閉じたものとして通すので、実際には同時につながらない端子が 1 つにまとまることがあります。動く条件は logic で確かめます）'
          : flags.has('--through')
            ? '（機器の中の常時導通も通した範囲。接点・開閉器は通りません。接点を閉じたとして先までたどるには --closed）'
            : '（電線・リンク・ケーブル・端子台でつながる範囲。遮断器の極なども通すには --through、接点も閉じたとして通すには --closed）'
      }`,
    );
  },
  /** 動きの読み返し: 負荷ごとの、電圧のかかる条件 */
  logic: () => {
    const file = rest[0] ?? usage();
    const result = load(file);
    if (!result.ok) {
      printDiagnostics(file, { ...result, diagnostics: result.diagnostics.filter((d) => d.phase === 'compile') });
      process.exit(1);
    }
    const m = buildModel(result.diagram, lookup, () => {});
    const only = rest[1];
    if (only && !m.devices.has(only)) {
      console.error(`機器 ${only} が見つかりません（宣言した機器名を指定します）`);
      process.exit(1);
    }
    const report = logicReport(m);
    const all = report.loads.filter((l) => !only || l.device === only);
    const inputs = report.inputs.filter((x) => !only || x.device === only);
    const label = (l: (typeof all)[number]) => {
      const info = m.devices.get(l.device)!;
      return `${loadName(l)}（${info.device.note ?? info.def.name}）`;
    };
    // 読み返しは接点のつながりだけを見る。電圧・極性・短絡などの誤りがあるときは、先に言う
    const errors = result.issues.filter((i) => i.severity === 'error').length;
    if (errors && (all.length || inputs.length))
      console.log(`※ 配線チェックにエラーが ${errors} 件あります（npm run cnk -- check ${shown(file)}）。読み返しは接点のつながりだけを見るので、極性・電圧・短絡などの誤りは、ここには出ません。先にエラーを直してから、動きを確かめます。\n`);
    const when = all.filter((l) => l.kind === 'when' || l.kind === 'complex');
    // 動かす・表示する負荷を先に、名前の順で
    when.sort((a, b) => Number(b.actuator) - Number(a.actuator) || a.device.localeCompare(b.device, 'ja', { numeric: true }));
    if (when.length) console.log('電圧がかかる条件（接点・出力の組み合わせ）:');
    for (const l of when) {
      console.log(`  ${label(l)}: ${l.text}`);
      // 条件に出てくるリレー・接触器が、どの条件で動くか（1 段だけ）
      for (const v of l.via.slice(0, 4)) console.log(`      └ ${v.device} が動く条件: ${v.text}`);
    }
    const always = all.filter((l) => l.kind === 'always');
    const visible = always.filter((l) => l.actuator);
    if (visible.length) {
      console.log('常時（接点を通らずに、電源につながっている。電源表示灯などでなければ、つなぐ端子を確かめる）:');
      for (const l of visible) console.log(`  ${label(l)}`);
    }
    const quiet = always.filter((l) => !l.actuator);
    if (quiet.length) console.log(`常時（電源装置・PLC・センサーなどの電源）: ${[...new Set(quiet.map((l) => l.device))].join('、')}`);
    const never = all.filter((l) => l.kind === 'never');
    if (never.length) {
      console.log('電圧がかからない:');
      for (const l of never) console.log(`  ${label(l)}: ${l.text}`);
    }
    if (inputs.length) {
      console.log('安全機器の入力（どの接点が閉じているときに、入力が入る・ループがつながるか）:');
      for (const x of inputs) console.log(`  ${x.device} ${x.label}: ${x.text}`);
    }
    if (!all.length && !inputs.length) console.log(only ? `${only} には、電線をつないだ負荷（コイル・表示灯など）がありません` : '電線をつないだ負荷（コイル・表示灯・電磁弁・モーターなど）がありません');
    else
      console.log(
        '読み方: (a) は a 接点（その機器が動作したとき・押したときに閉じる）、(b) は b 接点（動作していない間・押していない間は閉じている）、(出力) は PLC・センサーの出力が ON のとき。\n' +
          '意図した動きと合っているかを確かめます（例: 運転表示灯は、接触器の (a) が条件に入っているか。自己保持は「（運転ボタン(a) または 接触器(a)）」になっているか。安全入力の 2 チャンネルは、非常停止の b 接点を 1 つずつ通っているか）。\n' +
          'タイマーの時間、PLC のプログラム、機械的な連動は見ていません。',
      );
  },
  /** 動かして確かめる: 操作を順に行い、電圧がかかるものの変化を出す */
  sim: () => {
    const file = rest[0] ?? usage();
    const result = load(file);
    if (!result.ok) {
      printDiagnostics(file, { ...result, diagnostics: result.diagnostics.filter((d) => d.phase === 'compile') });
      process.exit(1);
    }
    const m = buildModel(result.diagram, lookup, () => {});
    const sim = createSimulator(m);
    const KIND: Record<SimControl['kind'], string> = { momentary: '押しボタン', toggle: 'スイッチ・検出', selector: '切り換え', output: '出力', trip: 'サーマル', timer: 'タイマー' };
    // 動きの期待が合わない（expect-failed）は、ここで動きを見て直すものなので、数えない
    const errors = result.issues.filter((i) => i.severity === 'error' && !i.rule.startsWith('expect-')).length;
    if (errors) console.log(`※ 配線チェックにエラーが ${errors} 件あります（npm run cnk -- check ${shown(file)}）。ここは接点のつながりだけを見るので、先にエラーを直してから、動きを確かめます。\n`);
    const ops = rest.slice(1);
    if (!sim.controls.length) {
      console.log('操作できるもの（電線をつないだ押しボタン・スイッチ・PLC の出力など）がありません');
      return;
    }
    // PLC の入力がある図面では、はじめにも入力の行を出す（どれも OFF でも「なし」と出す）
    let shownInputs: string | undefined;
    let shownHints = '';
    const now = (session: SimSession) => {
      const snap = session.snap;
      const on = snap.loads.filter((l) => l.on);
      console.log(`   いま電圧がかかっているもの: ${on.length ? on.map((l) => `${l.name}${l.note || l.mode ? `（${[l.note, l.mode && MODE_NAMES[l.mode]].filter(Boolean).join('・')}）` : ''}`).join('、') : 'なし'}`);
      // PLC の入力は、変わったときだけ出す
      const ins = snap.inputs.filter((x) => x.on).map((x) => x.name).join('、');
      if (snap.inputs.length && ins !== shownInputs) console.log(`   PLC の入力で ON のもの: ${ins || 'なし'}`);
      shownInputs = ins;
      // 入っていない安全機器と、そのリセット（変わったときだけ出す）
      const hints = safetyHints(sim, session).map((h) => h.text).join('。');
      if (hints && hints !== shownHints) console.log(`   ${hints}`);
      shownHints = hints;
      if (snap.shorts.length) console.log(`   ※ この状態では短絡します: ${snap.shorts.join('、')} がつながっています（同時に入ってはいけない電磁接触器が、両方入っていないかを確かめます。相手の b 接点でインタロックします）`);
      if (!snap.stable) console.log(`   ※ 落ち着きません: ${snap.flutter.join('・')} が入り切りを繰り返します（ばたつき。自分の b 接点が自分のコイルの回路に入っていないかなどを確かめます）`);
    };
    let session = startSession(sim);
    if (!ops.length) {
      console.log('操作できるもの（sim の後ろに、操作を順に書きます）:');
      for (const c of sim.controls) {
        const how =
          c.kind === 'momentary'
            ? `${c.label}（押して離す）  +${c.label}（押したまま）  -${c.label}（離す）`
            : c.kind === 'selector'
              ? `${c.positions!.map((x) => `${c.label}=${x}`).join('  ')}（はじめは ${c.home}）`
              : c.kind === 'timer'
                ? `${c.label}（時間がたつ）`
                : `+${c.kind === 'trip' ? c.device : c.label}（${c.onText.replace(/^[をが]\s?/, '')}）  -${c.kind === 'trip' ? c.device : c.label}（${c.offText.replace(/^[をが]\s?/, '')}）`;
        console.log(`  ${KIND[c.kind]}: ${how}${c.note ? `   … ${c.note}` : ''}`);
        // 切り換えスイッチは、位置ごとに閉じる接点（端子の組）を添える（位置の名前だけでは、どの接点が閉じるか分からないため）
        if (c.kind === 'selector') {
          const links = m.devices.get(c.device)?.r.links.filter((l) => l.positions?.length) ?? [];
          const closed = c.positions!.map((x) => {
            const pairs = links.filter((l) => l.positions!.includes(x)).map((l) => `${l.from}–${l.to}`);
            return `位置 ${x}: ${pairs.length ? `${pairs.join('・')} が閉じる` : 'どの接点も閉じない（切）'}`;
          });
          console.log(`      ${closed.join('、')}`);
        }
      }
      console.log(startLine(sim));
      now(session);
      const first = sim.controls.find((c) => c.kind === 'momentary' && /運転|起動|始動|正転|スタート|START|RUN|ON/i.test(c.note)) ?? sim.controls.find((c) => c.kind === 'momentary') ?? sim.controls.find((c) => c.kind === 'output') ?? sim.controls[0];
      // 例: リセットが要るならリセット → 運転 → 非常停止（なければサーマル）を動作させて戻す
      const token = (c: SimControl) => (c.kind === 'momentary' || c.kind === 'timer' ? c.label : c.kind === 'selector' ? `${c.label}=${c.positions!.find((x) => x !== c.home) ?? c.home}` : `+${controlName(c)}`);
      const resets = safetyHints(sim, session).flatMap((h) => h.resets.slice(0, 1));
      const stop = sim.controls.find((c) => c.guard && c.kind === 'toggle') ?? sim.controls.find((c) => c.kind === 'trip');
      const example = [...new Set([...resets.map(token), ...(resets.includes(first) ? [] : [token(first)]), ...(stop && stop !== first ? [token(stop), token(stop).replace(/^\+/, '-')] : [])])];
      console.log(`例: npm run cnk -- sim ${shown(file)} ${example.join(' ')}${example.length > 1 ? '   （左から順に操作します）' : ''}`);
      return;
    }
    console.log(startLine(sim));
    now(session);
    ops.forEach((op, i) => {
      const n = `${i + 1}.`;
      // 操作の書き方は、図面に書く「動きの期待」（expect）と同じ
      const parsed = parseOperation(sim, op);
      if ('error' in parsed) {
        console.error(`${n} ${op}: ${parsed.error}（書き方の一覧は npm run cnk -- sim ${shown(file)}）`);
        process.exit(1);
      }
      const r = operate(sim, session, parsed.control, parsed.action);
      session = r.session;
      console.log(`${n} ${r.text}`);
      now(session);
    });
    console.log(
      '読み方: 操作のたびに、接点の開閉から、電圧がかかる負荷（コイル・表示灯・電磁弁・モーター）を求め直しています（自己保持・インタロックを含む）。\n' +
        '意図した動きと合っているかを確かめます（例: 運転を押して離しても入ったままか。停止・非常停止で切れるか。非常停止を戻しただけで動き出さないか）。\n' +
        'PLC のプログラム（出力は自分で ON / OFF します）、タイマーの時間（「時間がたつ」で進めます）、機械的な連動は見ていません。',
    );
  },
  /** 回路テンプレートの一覧 */
  templates: () => {
    for (const t of circuitTemplates) {
      console.log(`${t.id.padEnd(22)} ${t.name}  [${t.category}]`);
      console.log(`  ${t.description}`);
      console.log(`  外から来るリンク: ${t.needs.join(' ') || 'なし'}  出すリンク: ${t.provides.join(' ') || 'なし'}`);
      if (t.fallback) {
        // 非常停止の回路を使わないときの書き換え（画面では、挿入のときに自動で付け替える）
        const pairs = Object.entries(t.fallback.links).map(([from, to]) => `${from}→${to}`);
        console.log(`  ${Object.keys(t.fallback.links).join(' ')} を出す回路（非常停止）を使わないときは、リンクの名前を書き換える: ${pairs.join(' ')}`);
      }
    }
    console.log(`${circuitTemplates.length} 種類（npm run cnk -- template <id> でソースを表示）`);
  },
  /** 回路テンプレートのソース */
  template: () => {
    const id = rest[0] ?? usage();
    const t = getCircuitTemplate(id);
    if (!t) {
      console.error(`テンプレート "${id}" はありません（${circuitTemplates.map((x) => x.id).join('、')}）`);
      process.exit(1);
    }
    process.stdout.write(t.source.endsWith('\n') ? t.source : `${t.source}\n`);
  },
};

function summaryLine(file: string, result: SourceResult): string {
  const note = checkNote(result);
  // 図面 JSON の形そのものが読めなかったときは、台数は 0 ではなく「読めなかった」
  const unreadable = result.format === 'json' && result.diagnostics.some((d) => d.severity === 'error' && d.code === 'syntax');
  const counts = unreadable ? '（図面を読めませんでした）' : `（機器 ${result.diagram.devices.length} 台、電線 ${result.diagram.wires.length} 本）`;
  return `${nameOf(file)}: ${summarize(result.diagnostics)}${counts}${note ? `。${note}` : ''}`;
}

function exitCode(result: SourceResult): number {
  const errors = result.diagnostics.some((d) => d.severity === 'error');
  const warnings = result.diagnostics.some((d) => d.severity === 'warning');
  return errors || (flags.has('--strict') && warnings) ? 1 : 0;
}

const run = Object.hasOwn(commands, command) ? commands[command] : undefined;
if (!run) {
  const near = Object.keys(commands).filter((c) => c.startsWith(command) || command.startsWith(c) || suggest(command, Object.keys(commands)).includes(c));
  console.error(`コマンド "${command}" はありません${near.length ? `（もしかして: ${[...new Set(near)].join('、')}）` : ''}`);
  usage();
}
run();
