/**
 * 配線言語（.cnk）のコマンドライン。
 *
 *   npm run cnk -- check <ファイル.cnk|図面.json>        構文・名前の解決・電気的なチェックをして、指摘をコンパイラ風に表示する
 *   npm run cnk -- build <ファイル.cnk|図面.json> [出力先.json]  図面 JSON（conneko-diagram）にする。アプリの「開く」で読み込める
 *   npm run cnk -- print <図面.json> [出力先.cnk]         図面 JSON を配線言語にする（--positions で機器の位置も書く）
 *   npm run cnk -- devices [検索語 …] [--all]             機器カタログから機器種別を探す（画面のパレットと同じ探し方。合う順に、上位だけ。--all で全部）
 *   npm run cnk -- terminals <機器種別> [名前=値 …]        機器の端子・コネクタのピンとパラメータを表示する（`種別(名前=値, …)` とも書ける）
 *   npm run cnk -- guide                                   配線言語の短い書き方ガイドを出す（生成AIのプロンプトに入れるものと同じ）
 *   npm run cnk -- prompt <ファイル> [--json] [--catalog] [--task "依頼文"]  生成AIに貼るプロンプトを出す（既定は配線言語。--json で図面 JSON、--catalog で機器種別の一覧つき）
 *   npm run cnk -- io <ファイル> [--all]                   PLC の入出力の表（入出力番号・端子・線番・コメント・つながる機器。--all で未使用の点も）
 *   npm run cnk -- nets <ファイル> [機器名.端子] [--through] [--pins]  同じ電位でつながる端子のまとまり（線番つき）。--through で機器の中の導通も通す
 *   npm run cnk -- templates                               回路テンプレートの一覧
 *   npm run cnk -- template <id>                           回路テンプレートの配線言語のソース
 *
 * check・build は、配線言語も図面 JSON も同じ経路（src/io/source.ts の readSource）で読む。
 * check は、エラーがあれば終了コード 1 を返す（--strict を付けると警告でも 1）。print は、名前の解決にエラーがあれば指摘を出して 1。
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildModel, key, UnionFind, type Model } from '../src/check/model';
import { buildFamilies } from '../src/devices/familyRules';
import { resolveDevice } from '../src/devices/resolve';
import type { DeviceDefinition, ParamValues } from '../src/devices/types';
import { CATEGORY_NAMES, score, searchEntries, type Entry } from '../src/editor/paletteSearch';
import { buildPrompt } from '../src/io/prompt';
import { readSource, type SourceFormat, type SourceResult } from '../src/io/source';
import { checkNote, formatDiagnostic, summarize } from '../src/lang/check';
import { LANGUAGE_GUIDE } from '../src/lang/guide';
import { printDiagram } from '../src/lang/print';
import { toDiagramFile } from '../src/model/diagram';
import { ioHosts, ioSystem } from '../src/model/io';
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

function usage(): never {
  console.error('使い方: npm run cnk -- <check|build|print|devices|terminals|guide|prompt|io|nets|templates|template> …（scripts/cnk.ts の先頭を参照）');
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
 * 電線がつながっていない端子だけのまとまりは出さない。コネクタのピン（`#` のある端子）は pins のときだけ出す
 */
function netsOf(m: Model, through: boolean, pins: boolean): Net[] {
  const line = new UnionFind();
  for (const w of m.wires) line.union(key(w.from.device, w.from.terminal), key(w.to.device, w.to.terminal));
  for (const [a, b] of m.labelLinks) line.union(a, b);
  for (const [a, b] of m.cablePairs) line.union(a, b);
  for (const { device, def, r } of m.devices.values()) {
    if (def.category !== 'terminal') continue;
    for (const l of r.links) if (!l.switch) line.union(key(device.id, l.from), key(device.id, l.to));
  }
  const groupOf = (k: string): string => (through ? m.fixed.find(k) : line.find(k));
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
  return found.length === 1 ? found[0].key : undefined;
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
    const words = rest.map((w) => w.toLowerCase());
    const results = searchEntries(entries, words);
    const shown = all ? results : results.slice(0, MAX_FAMILIES);
    const paramsText = (d: DeviceDefinition) => {
      const ps = (d.params ?? []).map((p) => `${p.key}=${p.default}`);
      return ps.length ? `  パラメータ ${ps.slice(0, 6).join(', ')}${ps.length > 6 ? ' …' : ''}` : '';
    };
    for (const e of shown) {
      const f = e.family;
      // 合った機種（置く機種を先頭に。ほかは検索語に合う度合いの順）
      const hits = f.members
        .map((d) => ({ d, s: score(d, f, words) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => Number(b.d.type === e.def.type) - Number(a.d.type === e.def.type) || b.s - a.s);
      const list = all ? hits : hits.slice(0, MAX_MEMBERS);
      console.log(`${f.name}（${CATEGORY_NAMES[f.category]}${f.hidden ? '。パレットには出ない' : ''}）`);
      for (const { d } of list) console.log(`  ${d.type}  ${d.name} ${d.model}${paramsText(d)}`);
      if (hits.length > list.length) console.log(`  … ほか ${hits.length - list.length} 機種（--all で全部。型式を語に足すと絞れます）`);
    }
    console.log(`${results.length} 種類${results.length > shown.length ? `（上位 ${shown.length} 種類を表示。--all で全部）` : ''}`);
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
  /** 配線言語の書き方ガイド */
  guide: () => {
    process.stdout.write(LANGUAGE_GUIDE);
  },
  /** 生成AIに貼るプロンプト */
  prompt: () => {
    const file = rest[0] ?? usage();
    const result = load(file);
    if (!result.ok) {
      printDiagnostics(file, { ...result, diagnostics: result.diagnostics.filter((d) => d.phase === 'compile') });
      console.error(`${basename(file)}: 構文・名前の解決にエラーがあるため、プロンプトを作れません（${summarize(result.diagnostics)}）`);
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
    let list = netsOf(m, flags.has('--through'), flags.has('--pins'));
    const target = rest[1];
    if (target) {
      const k = findTerminal(m, target);
      if (!k) {
        console.error(`端子 ${target} が見つかりません（機器名.端子ID の形で、宣言した機器の端子を指定します）`);
        process.exit(1);
      }
      list = list.filter((n) => n.keys.includes(k));
      if (!list.length) {
        console.log(`${target} は、どの電線にもつながっていません`);
        return;
      }
    }
    for (const n of list) {
      console.log(`${n.wireNos.length ? `線番 ${n.wireNos.join('・')}` : '線番なし'}  （${n.names.length} 端子）`);
      console.log(`  ${n.names.join('  ')}`);
    }
    console.log(`${list.length} 件${flags.has('--through') ? '（機器の中の常時導通も通した範囲）' : '（電線・リンク・ケーブル・端子台でつながる範囲）'}`);
  },
  /** 回路テンプレートの一覧 */
  templates: () => {
    for (const t of circuitTemplates) {
      console.log(`${t.id.padEnd(22)} ${t.name}  [${t.category}]`);
      console.log(`  ${t.description}`);
      console.log(`  外から来るリンク: ${t.needs.join(' ') || 'なし'}  出すリンク: ${t.provides.join(' ') || 'なし'}`);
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
