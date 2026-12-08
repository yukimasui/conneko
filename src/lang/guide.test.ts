import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { checkSource, formatDiagnostic } from './check';
import { LANGUAGE_GUIDE } from './guide';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };

/** ガイドの中の ```cnk のコードブロックを取り出す */
export function cnkBlocks(markdown: string): string[] {
  return [...markdown.matchAll(/^```cnk[^\n]*\n([\s\S]*?)^```/gm)].map((m) => m[1]);
}

/**
 * ガイドの例は断片（機器を宣言していない文）を含むので、足りない機器の宣言をここで補う。
 * 同じ組の名前（PLC1 と IN1・OUT1 など）は、どれかを宣言していれば補わない。
 */
const PRELUDE: { names: string[]; text: string }[] = [
  { names: ['PS1'], text: 'PS1 = generic.power-source.3p200v' },
  { names: ['ELB1'], text: 'ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)' },
  { names: ['MC1'], text: 'MC1 = mitsubishi.s-t10.ac200v' },
  { names: ['THR1'], text: 'THR1 = mitsubishi.th-t18(heater=3.6)' },
  { names: ['M1'], text: 'M1 = generic.motor.3p(ratedCurrent=3.6)' },
  { names: ['CP1'], text: 'CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)' },
  { names: ['PB1'], text: 'PB1 = fuji.ar22f0r-11' },
  { names: ['PSU1'], text: 'PSU1 = generic.psu.dc24v' },
  { names: ['PL1'], text: 'PL1 = generic.pilot-lamp.dc24v' },
  { names: ['PL2'], text: 'PL2 = generic.pilot-lamp.dc24v' },
  { names: ['PH1'], text: 'PH1 = keyence.pz-g41' },
  { names: ['PH2'], text: 'PH2 = keyence.pz-g41' },
  { names: ['TB1'], text: 'TB1 = generic.mil-terminal-block.34p' },
  { names: ['CR1'], text: 'CR1 = omron.my2n.dc24' },
  { names: ['PLC1', 'IN1', 'OUT1'], text: 'PLC1 = keyence.kv-8000.cpu {\n  IN1 = keyence.kv-c32xc.input\n  OUT1 = keyence.kv-c32tc.output\n}' },
];

/** ブロックの中で使っていて、宣言のない機器名（`名前.端子` の形で出てくるもの）に、補う宣言を足す */
export function withPrelude(block: string): string {
  // 動きの期待（expect）の例は、動く回路がないと確かめられないので、見本の自己保持回路（examples/motor-starter.cnk）に続けて書いたものとして確かめる
  if (/^expect\b/m.test(block)) return `${readFileSync(resolve(import.meta.dirname, '../../examples/motor-starter.cnk'), 'utf8')}\n${block}`;
  const body = block.replace(/\/\/.*$/gm, '');
  const declared = new Set([...body.matchAll(/^\s*([A-Za-z][\w-]*)\s*=/gm)].map((m) => m[1]));
  const used = new Set([...body.matchAll(/(?<![\w.<"])([A-Z][A-Za-z0-9_]*)\.(?=[\w\[+\-])/g)].map((m) => m[1]));
  const lines: string[] = [];
  for (const name of used) {
    if (declared.has(name)) continue;
    const group = PRELUDE.find((g) => g.names.includes(name));
    if (!group) throw new Error(`ガイドの例で使っている機器 ${name} の宣言が、テストの補う宣言（PRELUDE）にありません`);
    if (group.names.some((n) => declared.has(n))) continue;
    if (!lines.includes(group.text)) lines.push(group.text);
  }
  return `${lines.join('\n')}\n${block}`;
}

describe('言語ガイド', () => {
  const blocks = cnkBlocks(LANGUAGE_GUIDE);

  it('長さは 60〜125 行', () => {
    const n = LANGUAGE_GUIDE.trimEnd().split('\n').length;
    expect(n).toBeGreaterThanOrEqual(60);
    expect(n).toBeLessThanOrEqual(125);
  });

  it('説明書（docs/wiring-language.md）の「5 分で分かる」は、このガイドと同じ文（食い違わせない）', () => {
    const doc = new Set(readFileSync(resolve(import.meta.dirname, '../../docs/wiring-language.md'), 'utf8').split('\n'));
    // 見出しは説明書の中で 1 段下げているので、本文と例の行だけを比べる
    const missing = LANGUAGE_GUIDE.split('\n').filter((l) => l.trim() && !l.startsWith('#') && !doc.has(l));
    expect(missing).toEqual([]);
  });

  it('コードブロックがある', () => {
    expect(blocks.length).toBeGreaterThanOrEqual(6);
  });

  blocks.forEach((block, i) => {
    it(`コードブロック ${i + 1} はコンパイルエラー 0 件（先頭: ${block.split('\n')[0].slice(0, 30)}）`, () => {
      const source = withPrelude(block);
      const result = checkSource(source, options);
      const errors = result.diagnostics.filter((d) => d.severity === 'error');
      expect(errors.map((d) => formatDiagnostic(d, source, 'guide.cnk'))).toEqual([]);
    });
  });

  it('よくある誤りに書いたコードは、本当にその指摘になる', () => {
    const codeOf = (text: string) => checkSource(withPrelude(text), options).diagnostics.map((d) => d.code);
    expect(codeOf('R1: PS1.R -> ELB1.1')).toContain('syntax');
    expect(codeOf('PS1.[R, S, T] -- ELB1.[1, 3]')).toContain('width-mismatch');
    expect(checkSource('PS1 = generic.power-source.3p200v\nR1: PS1.R -- XX1.1', options).diagnostics.map((d) => d.code)).toContain('unknown-device');
    expect(codeOf('R1: PS1.R -- ELB1.9')).toContain('unknown-terminal');
    expect(codeOf('PLC1 = keyence.kv-8000.cpu {\n IN1 = keyence.kv-c32xc.input\n}\nTB1 = generic.mil-terminal-block.34p\nR1: PS1.R -- IN1.CN1#1')).toContain('pin-wire');
    expect(codeOf('R1: PS1.R -- ELB1.1 kiv')).toContain('invalid-attr');
    expect(codeOf('PSU1.+V1 -- <A>')).toContain('link-alone');
    expect(codeOf('ELB1 = mitsubishi.nv32-sv.3p(rated=20)')).toContain('unknown-param');
    expect(codeOf('wire KIV 2sq\n R1: PS1.R -- ELB1.1')).toContain('syntax');
  });
});
