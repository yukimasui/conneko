import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkDiagram } from '../check/checkDiagram';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { LANGUAGE_GUIDE } from '../lang/guide';
import { emptyDiagram } from '../model/diagram';
import { sampleDiagram } from '../model/sample';
import { buildAiPrompt, buildAiPromptCnk } from './aiPrompt';
import { buildPrompt, DEFAULT_TASK } from './prompt';
import { readSource } from './source';

const lookup = getDeviceDefinition;
const options = { lookup, defs: deviceDefinitions };

/** プロンプトの最後の ```cnk のコードブロック（いまの図面） */
const lastCnk = (prompt: string): string => {
  const blocks = [...prompt.matchAll(/^```cnk[^\n]*\n([\s\S]*?)^```/gm)].map((m) => m[1]);
  return blocks[blocks.length - 1] ?? '';
};

describe('プロンプト（配線言語）', () => {
  const issues = checkDiagram(sampleDiagram, lookup);
  const cnk = buildPrompt(sampleDiagram, issues, options);
  const json = buildPrompt(sampleDiagram, issues, { ...options, notation: 'json' });

  it('サンプル図面で作れて、JSON のプロンプトより大幅に短い', () => {
    expect(cnk.length).toBeGreaterThan(5000);
    expect(cnk.length).toBeLessThan(json.length * 0.6);
  });

  it('依頼・返し方・言語ガイド・配線の決まり・機器と端子・チェック結果・いまの図面が順に並ぶ', () => {
    const heads = ['# 依頼', '# 返し方', '# 配線言語（.cnk）の書き方', '# 配線の決まり', '# 機器と端子', '# いまのチェック結果', '# いまの図面'];
    const at = heads.map((h) => cnk.indexOf(h));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(cnk).toContain(LANGUAGE_GUIDE.trimEnd());
    expect(cnk).toContain(DEFAULT_TASK);
    // JSON 固有の話は書かない
    expect(cnk).not.toContain('"wireType"');
    expect(cnk).not.toContain('"CABLE"');
  });

  it('プロンプトの最後の ```cnk を読み込むと、エラー 0 件で、機器・電線が元の図面と同じ', () => {
    const r = readSource(lastCnk(cnk), options);
    expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    // リンクは読み込みのたびに `<名前>` から作り直されるので、リンク以外の機器を比べる
    const noLinks = (ds: typeof sampleDiagram.devices) => ds.filter((d) => !lookup(d.type)?.netLabel).map((d) => d.id).sort();
    expect(noLinks(r.diagram.devices)).toEqual(noLinks(sampleDiagram.devices));
    expect(r.diagram.wires.length).toBeGreaterThan(0);
  });

  it('チェック結果は、下のソースの行番号つき', () => {
    // サンプルの盤用ファン FAN1 は、わざと配線していない
    const part = cnk.slice(cnk.indexOf('# いまのチェック結果'), cnk.indexOf('# いまの図面'));
    expect(part).toMatch(/- \d+ 行目 \[warning\] unconnected: FAN1/);
    const source = lastCnk(cnk).split('\n');
    const line = Number(/- (\d+) 行目 \[warning\] unconnected/.exec(part)![1]);
    expect(source[line - 1]).toContain('FAN1');
  });

  it('依頼文を差し替えられる。catalog なしでは機器種別の一覧を付けない', () => {
    const p = buildPrompt(sampleDiagram, issues, { ...options, task: '漏電遮断器を 1 台足してください。' });
    expect(p).toContain('漏電遮断器を 1 台足してください。');
    expect(p).not.toContain(DEFAULT_TASK);
    expect(p).not.toContain('# よく使う機器種別');
  });

  it('catalog つきなら、ファミリーごとの機種・パラメータ・端子を並べ、コネクタのピンは省く', () => {
    const p = buildPrompt(sampleDiagram, issues, { ...options, catalog: true });
    const part = p.slice(p.indexOf('# よく使う機器種別'), p.indexOf('# いまのチェック結果'));
    expect(part).toContain('mitsubishi.nv32-sv.3p: 漏電遮断器');
    expect(part).toMatch(/ratedCurrent=20\[/);
    expect(part).toContain('端子 1 3 5 2 4 6');
    expect(part).toContain('まず書いて返');
    expect(part).not.toMatch(/CN1#\d/);
    // ファミリーごとに 1 機種（同じ type が 2 回出ない）
    const types = [...part.matchAll(/^- ([\w.-]+):/gm)].map((m) => m[1]);
    expect(new Set(types).size).toBe(types.length);
    expect(types.length).toBeGreaterThan(50);
    // 一覧の機器種別は、そのまま機器の宣言に書ける
    const lines = types.map((t, i) => `X${i + 1} = ${t}`).join('\n');
    expect(readSource(lines, options).diagnostics.filter((d) => d.code === 'unknown-device')).toEqual([]);
  });

  it('入出力ユニットは、入出力番号で書けることが分かる。コネクタのピンの一覧は書かない', () => {
    expect(cnk).toMatch(/入出力番号（IN1\.R000 のように書く/);
    expect(cnk).not.toMatch(/コネクタ CN1 のピン/);
    expect(cnk).not.toMatch(/CN1#\d+=/);
  });

  it('入出力ユニットのコモンは、ピンの ID ではなく名前（COM0）で書けることが分かる', () => {
    const src = 'PLC1 = keyence.kv-8000.cpu {\n  IN1 = keyence.kv-c32xc.input\n  OUT1 = keyence.kv-c32tc.output\n}\n';
    const p = buildPrompt(readSource(src, options).diagram, [], options);
    expect(p).toMatch(/コモン・電源（IN1\.COM0 のように名前で書く[^\n]*: COM0（±共用）、COM1（±共用）/);
    expect(p).toMatch(/コモン・電源（OUT1\.COM0 のように名前で書く[^\n]*: COM0（0V）、COM1（0V）/);
    expect(p).toMatch(/出力（ON で COM0 と導通）: R200,/);
    expect(p).not.toMatch(/ON で CN1#/);
    // 書いた名前は、そのまま端子として解決できる
    const wired = readSource(`${src}TB2 = generic.mil-terminal-block.34p\nPSU1 = generic.psu.dc24v\nOUT1.CN1 -- TB2.CN\nN24: PSU1.-V1 -- OUT1.COM0\n`, options);
    expect(wired.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('配線の決まりに、許容電流の目安・分岐と線番の決まり・出力のコモンのつなぎ先がある', () => {
    expect(cnk).toMatch(/許容電流の目安（KIV）: 0\.5sq \d+A、0\.75sq \d+A、1\.25sq \d+A、2sq \d+A/);
    expect(cnk).toContain('ネジ端子から取る');
    expect(cnk).toContain('電線には色と太さを書く');
    expect(cnk).toContain('分岐した先の電線にも同じ線番を書く');
    expect(cnk).toContain('NPN/シンク出力は 0V へ');
  });

  it('同じ種類の機器は 1 つにまとめる', () => {
    const src = 'PL1 = generic.pilot-lamp.dc24v\nPL2 = generic.pilot-lamp.dc24v\nPL3 = generic.pilot-lamp.dc24v\n';
    const d = readSource(src, options).diagram;
    const p = buildPrompt(d, [], options);
    expect(p).toContain('- PL1・PL2・PL3: 表示灯');
    expect(p.match(/^- PL\d/gm)).toHaveLength(1);
  });

  it('空の図面でも作れて、最後の ```cnk はエラー 0 件', () => {
    const p = buildPrompt(emptyDiagram(), [], options);
    expect(p).toContain('- （機器なし）');
    expect(p).toContain('- なし');
    expect(readSource(lastCnk(p), options).diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('examples の見本でも、最後の ```cnk を読み直せる', () => {
    for (const f of ['motor-starter', 'conveyor', 'plc-io']) {
      const src = readFileSync(resolve(import.meta.dirname, `../../examples/${f}.cnk`), 'utf8');
      const r = readSource(src, options);
      const p = buildPrompt(r.diagram, r.issues, options);
      const again = readSource(lastCnk(p), options);
      expect(again.diagnostics.filter((d) => d.severity === 'error'), f).toEqual([]);
      expect(again.diagram.wires.length, f).toBe(r.diagram.wires.length);
    }
  });
});

describe('プロンプト（図面 JSON）と、アプリから呼ぶ関数', () => {
  const issues = checkDiagram(sampleDiagram, lookup);

  it('buildAiPrompt は JSON のプロンプト。ケーブルの wireType は省いてよいと書く', () => {
    const p = buildAiPrompt(sampleDiagram, issues);
    expect(p).toBe(buildPrompt(sampleDiagram, issues, { ...options, notation: 'json' }));
    expect(p).toContain('## 現在の図面データ');
    expect(p).toContain('```json');
    expect(p).toContain('wireType は省いてよく');
    expect(p).toContain('端子:');
  });

  it('buildAiPromptCnk は配線言語のプロンプト', () => {
    const p = buildAiPromptCnk(sampleDiagram, issues, { task: 'ランプを足して', catalog: true });
    expect(p).toBe(buildPrompt(sampleDiagram, issues, { ...options, task: 'ランプを足して', catalog: true }));
    expect(p).toContain('# よく使う機器種別');
  });

  it('JSON のプロンプトにも依頼文を入れられる', () => {
    const p = buildPrompt(sampleDiagram, issues, { ...options, notation: 'json', task: '表示灯を足してください。' });
    expect(p).toContain('表示灯を足してください。');
  });
});
