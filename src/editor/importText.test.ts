import { describe, expect, it } from 'vitest';
import type { Diagnostic } from '../lang/compile';
import type { Diagram } from '../model/diagram';
import { approxChars, diagnosticsReport, diagramDiff, diffLines, diffText, FIX_REQUEST, looksLikeDiagram, offsetIn, sortBySeverity, spanRange } from './importText';

const dev = (id: string) => ({ id, type: 'x', x: 0, y: 0 });
const wire = (id: string, a: string, b: string) => {
  const [ad, at] = a.split('.');
  const [bd, bt] = b.split('.');
  return { id, from: { device: ad, terminal: at }, to: { device: bd, terminal: bt }, color: 'black', sizeSq: 2, wireType: 'KIV' };
};

describe('図面らしい文字か', () => {
  it('JSON・コードブロックは図面らしい', () => {
    expect(looksLikeDiagram('{ "devices": [] ')).toBe(true);
    expect(looksLikeDiagram('```cnk\nA = b\n```')).toBe(true);
  });
  it('= か -- を含む行が 2 行以上あれば配線言語らしい', () => {
    expect(looksLikeDiagram('ELB1 = mitsubishi.nv32\nELB1.2 -- MC1.1')).toBe(true);
    expect(looksLikeDiagram('A = b')).toBe(false);
    expect(looksLikeDiagram('// A = b\n// c = d')).toBe(false);
  });
  it('ふつうの文は図面らしくない', () => {
    expect(looksLikeDiagram('こんにちは\nよろしく')).toBe(false);
    expect(looksLikeDiagram('')).toBe(false);
    expect(looksLikeDiagram('https://example.com/?a=1')).toBe(false);
  });
});

describe('いまの図面との違い', () => {
  const before: Pick<Diagram, 'devices' | 'wires'> = {
    devices: [dev('A'), dev('B'), dev('C')],
    wires: [wire('W1', 'A.1', 'B.1'), wire('W2', 'B.2', 'C.2')],
  };
  it('機器は名前、電線は両端の端子の組（向きによらない）で比べる', () => {
    const after = {
      devices: [dev('A'), dev('B'), dev('D'), dev('E')],
      // W1 は向きが逆でも同じ電線。ID が違っても同じ組なら同じ
      wires: [wire('X1', 'B.1', 'A.1'), wire('X2', 'A.2', 'D.1'), wire('X3', 'D.2', 'E.1')],
    };
    const d = diagramDiff(before, after);
    expect(d.devices).toEqual({ added: ['D', 'E'], removed: ['C'] });
    expect(d.wires).toEqual({ added: 2, removed: 1 });
    expect(diffText(d)).toBe('機器 +2 −1、電線 +2 −1');
  });
  it('同じ組の電線の重なりは違いに数えない（配線言語では 1 本に書くため）', () => {
    const after = { devices: before.devices, wires: [...before.wires, wire('W3', 'A.1', 'B.1')] };
    expect(diagramDiff(before, after).wires).toEqual({ added: 0, removed: 0 });
    expect(diagramDiff(after, before).wires).toEqual({ added: 0, removed: 0 });
  });
  it('違いがなければそう書く', () => {
    expect(diffText(diagramDiff(before, before))).toContain('同じ');
    expect(diffLines(diagramDiff(before, before))).toEqual([]);
  });
  it('増える・なくなる機器と電線を、名前で並べる（なくなるものが先。線番があれば添える）', () => {
    const after = {
      devices: [dev('A'), dev('B'), dev('D')],
      wires: [wire('X1', 'B.1', 'A.1'), { ...wire('X2', 'A.2', 'D.1'), wireNo: 'R1' }],
    };
    const d = diagramDiff(before, after);
    expect(d.wireNames).toEqual({ added: ['A.2 — D.1（R1）'], removed: ['B.2 — C.2'] });
    expect(diffLines(d)).toEqual([
      { sign: '-', text: '機器 C' },
      { sign: '-', text: '電線 B.2 — C.2' },
      { sign: '+', text: '機器 D' },
      { sign: '+', text: '電線 A.2 — D.1（R1）' },
    ]);
  });
  it('多いときは途中までにして、残りの数を書く', () => {
    const after = { devices: before.devices, wires: [...before.wires, ...Array.from({ length: 20 }, (_, i) => wire(`N${i}`, `A.${i + 10}`, `B.${i + 10}`))] };
    const lines = diffLines(diagramDiff(before, after), 5);
    expect(lines).toHaveLength(5);
    expect(lines[4]).toEqual({ sign: '+', text: 'ほか 16 件（増える 16・なくなる 0）' });
  });
  it('リンクの名前を渡すと、リンクは機器に数えず、電線の端を <名前> で比べる（リンクの機器名が変わっても同じ電線）', () => {
    const link = (id: string, name: string) => ({ ...dev(id), type: 'link', params: { name } });
    const nameOf = (x: { type: string; params?: Record<string, unknown> }) => (x.type === 'link' ? String(x.params?.name) : undefined);
    const a = { devices: [dev('A'), link('LK1', 'P24')], wires: [wire('W1', 'A.1', 'LK1.T')] };
    const b = { devices: [dev('A'), dev('F'), link('LK7', 'P24'), link('LK8', 'S3')], wires: [wire('W1', 'A.1', 'LK7.T'), wire('W2', 'F.L1', 'LK8.T')] };
    const d = diagramDiff(a, b, nameOf);
    expect(d.devices).toEqual({ added: ['F'], removed: [] });
    expect(d.wireNames).toEqual({ added: ['F.L1 — <S3>'], removed: [] });
  });
});

describe('指摘のコピー', () => {
  const source = 'A = x\nA.1 -- B.2\n';
  const diags: Diagnostic[] = [
    { severity: 'warning', code: 'w', message: '警告です', phase: 'check' },
    { severity: 'error', code: 'unknown-device', message: 'B はありません', phase: 'compile', span: { start: { line: 2, col: 8 }, end: { line: 2, col: 9 } } },
  ];
  it('先頭に依頼の 1 行、重い順に行番号つきで並ぶ', () => {
    const text = diagnosticsReport(diags, source);
    expect(text.startsWith(`${FIX_REQUEST}\n\n`)).toBe(true);
    expect(text.indexOf('error[unknown-device]')).toBeLessThan(text.indexOf('warning[w]'));
    expect(text).toContain('2:8: error[unknown-device]: B はありません');
    expect(text).toContain('    2 | A.1 -- B.2');
  });
  it('重い順に並べる（同じ重さは元の順）', () => {
    const list = sortBySeverity([diags[0], diags[1], { ...diags[0], code: 'w2' }]);
    expect(list.map((d) => d.code)).toEqual(['unknown-device', 'w', 'w2']);
  });
});

describe('指摘の位置を文字の欄の位置にする', () => {
  it('行・桁（文字数）から UTF-16 の位置を求める', () => {
    const text = 'ab\n𠀋𠀋x\n';
    expect(offsetIn(text, 2, 3)).toBe(3 + 4);
    expect(text.slice(offsetIn(text, 2, 3), offsetIn(text, 2, 4))).toBe('x');
    expect(offsetIn(text, 99, 1)).toBe(text.length);
  });
  it('空の範囲は行の終わりまで選ぶ', () => {
    const text = 'abc\ndef';
    expect(spanRange(text, { start: { line: 2, col: 1 }, end: { line: 2, col: 1 } })).toEqual({ start: 4, end: 7 });
    expect(spanRange(text, { start: { line: 1, col: 2 }, end: { line: 1, col: 3 } })).toEqual({ start: 1, end: 2 });
  });
});

describe('文字数の目安', () => {
  it('100 文字単位で丸める', () => {
    expect(approxChars(13456)).toBe('約 13,500 文字');
    expect(approxChars(250)).toBe('約 250 文字');
  });
});
