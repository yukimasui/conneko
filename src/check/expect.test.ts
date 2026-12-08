import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { complete } from '../lang/complete';
import { printDiagram } from '../lang/print';
import { parseDiagram, renameExpectDevice, toDiagramFile } from '../model/diagram';
import { getCircuitTemplate } from '../templates';
import { expectSummary, recordExpect, runExpect, stepText } from './expect';
import { createSimulator, operate, operationText, parseOperation, startSession } from './simulate';
import { buildModel } from './model';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const starter = readFileSync(resolve(import.meta.dirname, '../../examples/motor-starter.cnk'), 'utf8');
const read = (text: string) => readSource(text, options);
const rules = (text: string) => read(text).diagnostics.filter((d) => d.code.startsWith('expect-') || d.severity === 'error');
const lineOf = (text: string, part: string) => text.split('\n').findIndex((l) => l.includes(part)) + 1;

describe('動きの期待（expect）', () => {
  it('書いたとおりに動けば、指摘はない', () => {
    const src = `${starter}
expect "運転と停止" {
  => MC1 off, M1 off
  PB2 => MC1 on, M1 on
  PB1 => MC1 off, M1 off
}
expect "トリップをリセットしただけでは動かない" {
  PB2 +THR1 => M1 off
  -THR1 => M1 off
}
`;
    const r = read(src);
    expect(rules(src)).toEqual([]);
    expect(r.diagram.settings?.expect).toEqual([
      { name: '運転と停止', steps: [{ do: [], see: { MC1: 'off', M1: 'off' } }, { do: ['PB2'], see: { MC1: 'on', M1: 'on' } }, { do: ['PB1'], see: { MC1: 'off', M1: 'off' } }] },
      { name: 'トリップをリセットしただけでは動かない', steps: [{ do: ['PB2', '+THR1'], see: { M1: 'off' } }, { do: ['-THR1'], see: { M1: 'off' } }] },
    ]);
    const results = runExpect(buildModel(r.diagram, getDeviceDefinition, () => {}), r.diagram.settings!.expect!);
    expect(results.every((x) => x.ok)).toBe(true);
    expect(expectSummary(results)).toBe('動きの期待 2 件: すべて書いたとおりに動きます');
  });

  it('合わなければ expect-failed を、その行に出す（後の行は確かめない）', () => {
    const src = `${starter}
expect "寸動" {
  +PB2 => M1 on
  -PB2 => M1 off
  PB1 => M1 on
}
`;
    const d = rules(src);
    expect(d.map((x) => x.code)).toEqual(['expect-failed']);
    expect(d[0].severity).toBe('error');
    expect(d[0].span?.start.line).toBe(lineOf(src, '-PB2 => M1 off'));
    expect(d[0].message).toContain('動きの期待「寸動」の 2 番目（操作 -PB2）: M1 は off（電圧がかからない）のはずですが、電圧がかかっています');
    expect(d[0].message).toContain('このとき電圧がかかっているもの: MC1・M1');
    expect(d[0].message).toContain('はじめからの操作は +PB2 -PB2');
    expect(d[0].message).toContain('この後の 1 行は、ここが合ってから確かめます');
    expect(d[0].related?.map((x) => x.label)).toEqual(['M1']);
  });

  it('自己保持の配線を誤ると、運転の期待が合わない（意図を書いてあれば、配線の誤りが分かる）', () => {
    // 自己保持の補助接点を外す: 押している間しか入らない
    const broken = starter.replace('1:  PB1.2   -- PB2.3 -- MC1.13', '1:  PB1.2   -- PB2.3').replace('2:  PB2.4   -- MC1.14 -- THR1.95', '2:  PB2.4   -- THR1.95');
    expect(broken).not.toBe(starter);
    const src = `${broken}
expect "運転と停止" {
  PB2 => MC1 on, M1 on
}
`;
    const d = rules(src);
    expect(d.map((x) => x.code)).toEqual(['expect-failed']);
    expect(d[0].message).toContain('MC1 は on（電圧がかかる）のはずですが、電圧がかかっていません');
    expect(d[0].message).toContain('PB2 を押して離す → 押している間 入る: MC1・M1、離したあと 切れる: MC1・M1');
  });

  it('名前の誤りは expect-invalid（操作できるもの・状態を見られるものを挙げる）', () => {
    const src = `${starter}
expect "名前の誤り" {
  PB9 => MC1 on
  PB2 => MC7 on, M1 star
  PB2=1 => M1 on
}
`;
    const d = rules(src);
    expect(d.map((x) => x.code)).toEqual(['expect-invalid', 'expect-invalid', 'expect-invalid']);
    expect(d[0].message).toContain('操作できるもの "PB9" が見つかりません。この図面で操作できるもの: PB1・PB2・THR1');
    expect(d[1].message).toContain('"MC7" は、状態を見られるもの');
    expect(d[1].message).toContain('この図面で書けるもの: MC1・M1');
    expect(d[1].message).toContain('M1 は 6 本出しの電動機ではないので、star は書けません');
    expect(d[2].message).toContain('PB2 は切り換えスイッチではないので、位置（=1）は書けません');
    expect(d.map((x) => x.span?.start.line)).toEqual([lineOf(src, 'PB9 =>'), lineOf(src, 'PB2 => MC7'), lineOf(src, 'PB2=1')]);
  });

  it('配線の途中（機器はあるが、電線がまだ）は expect-unwired を、期待 1 つにつき 1 つだけ出す', () => {
    // 操作回路をまだ配線していない図面に、期待だけ書いてある（機器を置いて、AI に配線させるときの形）
    const source = [
      'PS1 = generic.power-source.3p200v',
      'CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=5)',
      'MC1 = mitsubishi.s-t12.ac200v',
      'PB1 = omron.a22nn-bnm-g002(color=NR)',
      'PB2 = omron.a22nn-bnm-g100(color=NG)',
      'PL1 = generic.pilot-lamp.ac(voltage=200, lensColor=green)',
      'PS1.[R, S] -- CP1.[1, 3]',
      'expect "運転と停止" {',
      '  PB2 => MC1 on, PL1 on',
      '  PB1 => MC1 off',
      '}',
    ].join('\n');
    const r = readSource(source, options);
    const issues = r.issues.filter((i) => i.rule.startsWith('expect-'));
    expect(issues.map((i) => i.rule)).toEqual(['expect-unwired']);
    expect(issues[0].severity).toBe('error');
    expect(issues[0].message).toContain('動きの期待「運転と停止」は、まだ確かめられません: PB2・MC1・PL1・PB1 に、まだ電線がつながっていません');
    expect(issues[0].expect).toEqual({ case: 0, step: 0 });
    const d = r.diagnostics.find((x) => x.code === 'expect-unwired')!;
    expect(d.span?.start.line).toBe(lineOf(source, 'PB2 => MC1 on'));
    // 配線すると、ふつうに確かめる（書いたとおりに動けば、指摘なし）
    const wired = source.replace('expect "運転と停止"', 'CP1.2 -- PB1.1\nPB1.2 -- PB2.3\nPB1.2 -- MC1.13\nPB2.4 -- MC1.14\nPB2.4 -- MC1.A1\nMC1.A1 -- PL1.X1\nCP1.4 -- MC1.A2\nCP1.4 -- PL1.X2\nexpect "運転と停止"');
    expect(readSource(wired, options).issues.filter((i) => i.rule.startsWith('expect-'))).toEqual([]);
    // 図面にない名前・操作できない機器（電磁接触器）は、配線の途中でも expect-invalid
    const wrong = source.replace('PB2 => MC1 on, PL1 on', 'MC1 => PL9 on');
    const bad = readSource(wrong, options).issues.filter((i) => i.rule.startsWith('expect-'));
    expect(bad.map((i) => i.rule)).toEqual(['expect-invalid']);
    expect(bad[0].message).toContain('操作できるもの "MC1" が見つかりません');
    expect(bad[0].message).toContain('"PL9" は、状態を見られるもの');
  });

  it('書き方の誤りは、コンパイルのエラー（その行だけを読み飛ばす）', () => {
    const src = `${starter}
expect "書き方" {
  PB2 MC1 on
  PB2 => MC1 入
  PB2 =>
  PB2 => MC1
  PB1 => MC1 off
}
expect "空" {
}
`;
    const d = read(src).diagnostics.filter((x) => x.severity === 'error');
    const top = lineOf(src, 'expect "書き方"');
    expect(d.map((x) => [x.span?.start.line, x.code])).toEqual([
      [top + 1, 'syntax'],
      [top + 2, 'invalid-setting'],
      [top + 3, 'syntax'],
      [top + 4, 'syntax'],
      [lineOf(src, 'expect "空"'), 'invalid-setting'],
    ]);
    expect(d[0].message).toContain('操作のあとに => と、そのあとの状態を書きます');
    expect(d[1].message).toBe('MC1 の状態 入 は書けません（on: 電圧がかかる、off: かからない、star・delta: 6 本出しの電動機の結線、forward・reverse: 三相の電動機の正転・逆転）');
    expect(d[4].message).toContain('動きの期待「空」に、確かめる行がありません');
    expect(read(src).checked).toBe(false);
  });

  it('図面 JSON でも同じ指摘（場所は settings.expect[…].steps[…]）。配線言語に戻せる', () => {
    const src = `${starter}
expect "寸動" {
  +PB2 => M1 on
  -PB2 => M1 off
}
expect "名前の誤り" {
  PB9 => MC1 on
}
`;
    const cnk = read(src);
    const json = JSON.stringify(toDiagramFile(cnk.diagram), null, 2);
    const r = read(json);
    const pick = (x: ReturnType<typeof read>) => x.diagnostics.filter((d) => d.code.startsWith('expect-')).map((d) => [d.code, d.message]);
    expect(pick(r)).toEqual(pick(cnk));
    expect(r.diagnostics.filter((d) => d.code.startsWith('expect-')).map((d) => d.path)).toEqual(['settings.expect[0].steps[1]', 'settings.expect[1].steps[0]']);
    const printed = printDiagram(parseDiagram(JSON.parse(json)), { lookup: getDeviceDefinition });
    expect(printed).toContain('expect "寸動" {\n  +PB2 => M1 on\n  -PB2 => M1 off\n}\n\nexpect "名前の誤り" {\n  PB9 => MC1 on\n}\n');
    expect(read(printed).diagram.settings?.expect).toEqual(cnk.diagram.settings?.expect);
  });

  it('図面 JSON の形の誤りは、場所つきのエラー', () => {
    const base = toDiagramFile(read(starter).diagram);
    const bad = (expectValue: unknown) => read(JSON.stringify({ ...base, settings: { expect: expectValue } }, null, 2)).diagnostics.filter((d) => d.severity === 'error').map((d) => [d.path, d.message]);
    expect(bad({})).toEqual([['settings.expect', expect.stringContaining('expect は動きの期待の配列')]]);
    expect(bad([{ name: '', steps: [] }])).toEqual([
      ['settings.expect[0].name', expect.stringContaining('動きの期待の名前がありません')],
      ['settings.expect[0].steps', expect.stringContaining('確かめる行がありません')],
    ]);
    expect(bad([{ name: 'a', steps: [{ do: [1], see: { MC1: '入' } }] }])).toEqual([
      ['settings.expect[0].steps[0].do', expect.stringContaining('do は、操作の配列')],
      ['settings.expect[0].steps[0].see.MC1', 'MC1 の状態 入 は書けません（on: 電圧がかかる、off: かからない、star・delta: 6 本出しの電動機の結線、forward・reverse: 三相の電動機の正転・逆転）'],
    ]);
    // do は空白で区切った文字列、状態は true / false でも読む
    const ok = read(JSON.stringify({ ...base, settings: { expect: [{ name: 'a', steps: [{ do: 'PB2 PB1', see: { MC1: false } }] }] } }));
    expect(ok.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(ok.diagram.settings?.expect).toEqual([{ name: 'a', steps: [{ do: ['PB2', 'PB1'], see: { MC1: 'off' } }] }]);
  });

  it('スターデルタ始動: タイマーの時間がたつ前はスター、たったらデルタ', () => {
    const t = getCircuitTemplate('star-delta-starter')!;
    const incoming = getCircuitTemplate('incoming-3p200v')!;
    const src = `${incoming.source}\n${t.source}`.replace(/<R3>/g, '<R1>').replace(/<S3>/g, '<S1>').replace(/<T3>/g, '<T1>').replace(/<R4>/g, '<R2>').replace(/<S4>/g, '<S2>').replace(/<\[R3, S3, T3\]>/g, '<[R1, S1, T1]>');
    const base = read(src);
    expect(base.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const m = buildModel(base.diagram, getDeviceDefinition, () => {});
    // テンプレートの機器名: 電動機 M3、起動 PB8、停止 PB7、タイマー TR1
    const [motor, start, stop, timer] = ['M3', 'PB8', 'PB7', 'TR1'];
    const good = [{ name: '始動', steps: [{ do: [start], see: { [motor]: 'star' as const } }, { do: [timer], see: { [motor]: 'delta' as const } }, { do: [stop], see: { [motor]: 'off' as const } }] }];
    expect(runExpect(m, good).map((r) => r.ok)).toEqual([true]);
    const bad = [{ name: '始動', steps: [{ do: [start], see: { [motor]: 'delta' as const } }] }];
    const r = runExpect(m, bad)[0];
    expect(r.ok).toBe(false);
    expect(r.steps[0].failed[0]).toBe(`${motor} は delta（デルタ結線で電圧がかかる）のはずですが、電圧がかかっています（スター結線）`);
  });

  it('機器名を変えると、期待に書いた名前も付け替える', () => {
    const s = renameExpectDevice({ expect: [{ name: 'a', steps: [{ do: ['PB2', '+PB2', '-PB2', 'COS1=2', '+OUT1.R500', 'PB21'], see: { PB2: 'on', 'IN1.R000': 'on', 'MC1（コイル）': 'off' } }] }] }, 'PB2', 'PB7');
    expect(s.expect![0].steps[0]).toEqual({ do: ['PB7', '+PB7', '-PB7', 'COS1=2', '+OUT1.R500', 'PB21'], see: { PB7: 'on', 'IN1.R000': 'on', 'MC1（コイル）': 'off' } });
    const t = renameExpectDevice(s, 'IN1', 'IN2');
    expect(t.expect![0].steps[0].see).toEqual({ PB7: 'on', 'IN2.R000': 'on', 'MC1（コイル）': 'off' });
    expect(renameExpectDevice(t, 'XX', 'YY')).toBe(t);
  });

  it('画面で行った操作を、動きの期待にする（変わったものの状態を、行ごとに書く）', () => {
    const d = read(starter).diagram;
    const m = buildModel(d, getDeviceDefinition, () => {});
    const sim = createSimulator(m);
    const run = (ops: string[]) => {
      let session = startSession(sim);
      const trail = ops.map((op) => {
        const p = parseOperation(sim, op);
        if ('error' in p) throw new Error(p.error);
        session = operate(sim, session, p.control, p.action).session;
        // 画面は、行った操作を書き方に戻して覚える
        return { op: operationText(p.control, p.action), snap: session.snap };
      });
      return recordExpect('a', startSession(sim).snap, trail);
    };
    const c = run(['PB2', '+THR1', '-THR1', 'PB1']);
    expect(c.steps.map(stepText)).toEqual(['PB2 => MC1 on, M1 on', '+THR1 => MC1 off, M1 off', '-THR1 => MC1 off, M1 off', 'PB1 => MC1 off, M1 off']);
    // 残した期待は、同じ図面で必ず合う
    expect(runExpect(m, [c]).map((r) => r.ok)).toEqual([true]);
    // 何も変わらない操作だけのときは、すべての負荷の状態を書く
    expect(run(['PB1']).steps.map(stepText)).toEqual(['PB1 => MC1 off, M1 off']);
  });

  it('入力候補: expect の中では、操作 → => → 名前 → 状態', () => {
    const at = (text: string) => complete(`${starter}\nexpect "a" {\n  ${text}`, `${starter}\nexpect "a" {\n  ${text}`.length, { ...options, explicit: true })?.items.map((x) => x.label) ?? [];
    expect(at('')).toEqual(['PB1', '+PB1', '-PB1', 'PB2', '+PB2', '-PB2', '+THR1', '-THR1', '=>']);
    expect(at('PB2 ')[0]).toBe('=>');
    expect(at('PB2 => ')).toEqual(['MC1', 'M1']);
    expect(at('PB2 => MC1 ')).toEqual(['on', 'off']);
    expect(at('PB2 => MC1 on, ')).toEqual(['MC1', 'M1']);
    // ブロックの外では、ふつうの候補（キーワードに expect がある）
    const outside = complete(`${starter}\nex`, `${starter}\nex`.length, { ...options, explicit: true })?.items.map((x) => x.label) ?? [];
    expect(outside).toContain('expect');
  });
});
