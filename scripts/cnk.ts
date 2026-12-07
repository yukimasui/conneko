/**
 * 配線言語（.cnk）のコマンドライン。
 *
 *   npm run cnk -- check <ファイル.cnk|図面.json>        構文・名前の解決・電気的なチェックをして、指摘をコンパイラ風に表示する
 *   npm run cnk -- build <ファイル.cnk|図面.json> [出力先.json]  図面 JSON（conneko-diagram）にする。アプリの「開く」で読み込める
 *   npm run cnk -- print <図面.json> [出力先.cnk]         図面 JSON を配線言語にする（--positions で機器の位置も書く）
 *   npm run cnk -- devices [検索語]                       機器カタログの機器種別を一覧する
 *   npm run cnk -- terminals <機器種別> [名前=値 …]        機器の端子・コネクタのピンとパラメータを表示する（`種別(名前=値, …)` とも書ける）
 *
 * check・build は、配線言語も図面 JSON も同じ経路（src/io/source.ts の readSource）で読む。
 * check は、エラーがあれば終了コード 1 を返す（--strict を付けると警告でも 1）。print は、名前の解決にエラーがあれば指摘を出して 1。
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveDevice } from '../src/devices/resolve';
import type { DeviceDefinition, ParamValues } from '../src/devices/types';
import { readSource, type SourceFormat, type SourceResult } from '../src/io/source';
import { checkNote, formatDiagnostic, summarize } from '../src/lang/check';
import { printDiagram } from '../src/lang/print';
import { toDiagramFile } from '../src/model/diagram';

/** 機器カタログを読み込む（アプリは Vite の import.meta.glob で読むが、ここではファイルを直接読む） */
async function loadCatalog(): Promise<DeviceDefinition[]> {
  const dir = resolve(import.meta.dirname, '../src/devices/catalog');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const mods = await Promise.all(files.map((f) => import(pathToFileURL(resolve(dir, f)).href)));
  return mods.map((m) => m.default as DeviceDefinition).filter((d) => !!d && typeof d.type === 'string');
}

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const [command, ...rest] = args.filter((a) => !a.startsWith('--'));

function usage(): never {
  console.error('使い方: npm run cnk -- <check|build|print|devices|terminals> …（scripts/cnk.ts の先頭を参照）');
  process.exit(2);
}
if (!command) usage();

/** ファイルを読む。なければ、スタックではなく 1 行で知らせる */
function read(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch (e) {
    console.error(`${file} を読めません（${(e as NodeJS.ErrnoException).code ?? (e as Error).message}）`);
    process.exit(2);
  }
}

const defs = await loadCatalog();
const byType = new Map(defs.map((d) => [d.type, d]));
const lookup = (type: string) => byType.get(type);

/** 拡張子で表記を決める（ほかは中身で決める） */
const formatOf = (file: string): SourceFormat | undefined => (/\.json$/i.test(file) ? 'json' : /\.cnk$/i.test(file) ? 'cnk' : undefined);

/** ファイルを読んで検査する */
function load(file: string, format = formatOf(file)): SourceResult {
  return readSource(read(file), { lookup, defs, ...(format ? { format } : {}) });
}

/** 指摘をすべて表示する */
function printDiagnostics(file: string, result: SourceResult) {
  for (const d of result.diagnostics) console.log(`${formatDiagnostic(d, result.source, file)}\n`);
}

/** `種別(名前=値, …)` または `種別 名前=値 …` を、機器種別とパラメータに分ける */
function typeAndParams(args: string[]): { type: string; pairs: string[] } {
  const text = args.join(' ');
  const m = /^([^\s(]+)\s*\((.*)\)\s*$/.exec(text);
  if (m) return { type: m[1], pairs: m[2].split(',').map((x) => x.trim()).filter(Boolean) };
  return { type: args[0], pairs: args.slice(1) };
}

const commands: Record<string, () => void> = {
  /** 検査して指摘を表示する */
  check: () => {
    const file = rest[0] ?? usage();
    const result = load(file);
    printDiagnostics(file, result);
    console.log(summaryLine(file, result));
    process.exit(exitCode(result));
  },
  /** 検査して図面 JSON に書き出す */
  build: () => {
    const file = rest[0] ?? usage();
    const result = load(file);
    printDiagnostics(file, result);
    console.log(summaryLine(file, result));
    if (!result.ok) {
      console.error('構文・名前の解決にエラーがあるため、図面 JSON は書き出しません');
      process.exit(1);
    }
    const out = rest[1] ?? file.replace(/\.(cnk|json)$/i, '') + (result.format === 'json' ? '.out.json' : '.json');
    writeFileSync(out, `${JSON.stringify(toDiagramFile(result.diagram), null, 2)}\n`);
    console.log(`${out} に書き出しました`);
    process.exit(exitCode(result));
  },
  /** 図面 JSON を配線言語にする */
  print: () => {
    const file = rest[0] ?? usage();
    const result = load(file, 'json');
    if (!result.ok) {
      printDiagnostics(file, { ...result, diagnostics: result.diagnostics.filter((d) => d.phase === 'compile') });
      console.error(`${basename(file)}: 構文・名前の解決にエラーがあるため、配線言語にしません（${summarize(result.diagnostics)}）`);
      process.exit(1);
    }
    const text = printDiagram(result.diagram, { lookup, positions: flags.has('--positions') });
    if (rest[1]) writeFileSync(rest[1], text);
    else process.stdout.write(text);
  },
  /** 機器カタログから機器種別を探す */
  devices: () => {
    const q = (rest[0] ?? '').toLowerCase();
    const hits = defs.filter((d) => !q || [d.type, d.name, d.model, d.maker ?? '', d.category].some((s) => s.toLowerCase().includes(q)));
    for (const d of hits.sort((a, b) => (a.type < b.type ? -1 : 1))) console.log(`${d.type.padEnd(40)} ${d.name}（${d.model}）`);
    console.log(`${hits.length} 機種`);
  },
  /** 機器の端子・ピン・パラメータを見る */
  terminals: () => {
    if (!rest.length) usage();
    const { type, pairs } = typeAndParams(rest);
    const def = lookup(type);
    if (!def) {
      console.error(`機器種別 "${type}" は機器カタログにありません`);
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
    for (const p of def.params ?? []) {
      console.log(`  パラメータ ${p.key}（${p.label}${p.unit ? ` [${p.unit}]` : ''}） 既定 ${p.default}${p.input === 'text' ? '' : `  選択肢: ${p.options.map((o) => o.value).join(', ')}`}`);
    }
    for (const t of r.terminals) {
      const spec = t.supply ? `電源出力 ${t.supply.system}` : t.connector ? `コネクタ ${t.connector.kind}（${t.connector.pins} ピン）` : t.air ? `エア ${t.air.kind}` : t.signal ? `信号 ${t.signal.dir} ${t.signal.kind}` : '';
      console.log(`  ${t.id.padEnd(12)} ${t.role.padEnd(9)} ${[t.label && t.label !== t.id ? t.label : '', t.note ?? '', spec].filter(Boolean).join(' / ')}`);
    }
    if (r.pins.length) {
      // コネクタのピン（電線は直接つながず、コネクタをケーブルで変換端子台へつなぐ。入出力番号で書けば変換端子台の端子になる）
      console.log(`  ピン（${r.pins.length} 本。電線はコネクタにケーブルでつないだ変換端子台の端子へ。入出力番号で書くと、その端子になります）:`);
      for (const p of r.pins) console.log(`    ${p.id.padEnd(10)} ${(p.label ?? '').padEnd(20)} ${p.role}${p.signal ? ` ${p.signal.dir} ${p.signal.kind}` : ''}`);
    }
  },
};

function summaryLine(file: string, result: SourceResult): string {
  const note = checkNote(result);
  return `${basename(file)}: ${summarize(result.diagnostics)}（機器 ${result.diagram.devices.length} 台、電線 ${result.diagram.wires.length} 本）${note ? `。${note}` : ''}`;
}

function exitCode(result: SourceResult): number {
  const errors = result.diagnostics.some((d) => d.severity === 'error');
  const warnings = result.diagnostics.some((d) => d.severity === 'warning');
  return errors || (flags.has('--strict') && warnings) ? 1 : 0;
}

const run = commands[command];
if (!run) usage();
run();
