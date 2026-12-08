import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { complete } from '../lang/complete';
import { circuitTemplates } from '../templates';
import { buildModel } from './model';
import { createSimulator, operate, startSession, type SimSession } from './simulate';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const template = (id: string) => circuitTemplates.find((t) => t.id === id)!.source;
/** 受電 + 始動の回路（非常停止の回路なし: R3/S3/T3・R4/S4 を R1/S1/T1・R2/S2 へ。線番も合わせる） */
const unlink = (source: string) =>
  source
    .replace(/<([RST])3>/g, '<$11>')
    .replace(/<([RS])4>/g, '<$12>')
    .replace(/^(\s*)([RST])3:/gm, '$1$21:')
    .replace(/^(\s*)([RS])4:/gm, '$1$22:');
const reversing = unlink(`${template('incoming-3p200v')}\n${template('reversing-starter')}`);
const direct = unlink(`${template('incoming-3p200v')}\n${template('dol-starter')}`);
const read = (source: string) => {
  const r = readSource(source, options);
  expect(r.diagnostics.filter((d) => d.severity === 'error' && !d.code.startsWith('expect-')).map((d) => d.message)).toEqual([]);
  return r;
};
const rules = (source: string, severity = ['error', 'warning']) => read(source).issues.filter((i) => severity.includes(i.severity)).map((i) => i.rule);
const issue = (source: string, rule: string) => read(source).issues.find((i) => i.rule === rule);
const swap = (source: string, from: string, to: string) => {
  expect(source.split(from).length - 1, from).toBe(1);
  return source.replace(from, to);
};
/** 操作を順に行い、操作ごとの文と、最後の電動機の状態を返す */
const run = (source: string, ops: string[], motor: string) => {
  const sim = createSimulator(buildModel(read(source).diagram, getDeviceDefinition, () => {}));
  let session: SimSession = startSession(sim);
  const texts: string[] = [];
  for (const op of ops) {
    const c = sim.controls.find((x) => x.device === op)!;
    expect(c, op).toBeDefined();
    const r = operate(sim, session, c, 'tap');
    session = r.session;
    texts.push(r.text);
  }
  const load = session.snap.loads.find((l) => l.device === motor)!;
  return { texts, on: load.on, mode: load.mode, direction: load.direction };
};
/** 逆転用の電磁接触器 MC3 が、相を入れ替えていない（正転用と並列） */
const notSwapped = swap(reversing, '  W2: MC3.4/T2 -- THR2.5/L3\n  V2: MC3.6/T3 -- THR2.3/L2\n', '  V2: MC3.4/T2 -- THR2.3/L2\n  W2: MC3.6/T3 -- THR2.5/L3\n');

describe('三相の電動機の回る向き（正転・逆転）', () => {
  it('正逆転の回路: 正転のボタンで正転、逆転のボタンで逆転と出す（U・V・W に来ている相の順から求める）', () => {
    expect(rules(reversing)).toEqual([]);
    const forward = run(reversing, ['PB4'], 'M2');
    expect(forward.texts[0]).toBe('PB4 を押して離す → 押している間 入る: MC2・M2（正転）、離したあと そのまま');
    expect(forward).toMatchObject({ on: true, mode: 'forward', direction: 'forward' });
    const reverse = run(reversing, ['PB5'], 'M2');
    expect(reverse.texts[0]).toBe('PB5 を押して離す → 押している間 入る: MC3・M2（逆転）、離したあと そのまま');
    expect(reverse).toMatchObject({ on: true, mode: 'reverse', direction: 'reverse' });
    // 逆転で回っているときに正転のボタンを押すと（相手のボタンの b 接点で切れて）、向きが切り換わる
    expect(run(reversing, ['PB5', 'PB4'], 'M2').texts[1]).toContain('切り換わる: M2（逆転 → 正転）');
    expect(run(reversing, ['PB4', 'PB3'], 'M2')).toMatchObject({ on: false, mode: undefined, direction: undefined });
  });

  it('向きを切り換えない電動機（直入れ始動）には、表示に向きを添えない（向きそのものは求める）', () => {
    const r = run(direct, ['PB2'], 'M1');
    expect(r.texts[0]).toBe('PB2 を押して離す → 押している間 入る: MC1・M1・PL2、離したあと そのまま');
    expect(r).toMatchObject({ on: true, mode: undefined, direction: 'forward' });
    // 2 相を入れ替えてつなぐと、逆転
    const crossed = swap(swap(direct, '  V: THR1.4/T2 -- M1.V', '  V: THR1.4/T2 -- M1.W'), '  W: THR1.6/T3 -- M1.W', '  W: THR1.6/T3 -- M1.V');
    expect(run(crossed, ['PB2'], 'M1')).toMatchObject({ on: true, mode: undefined, direction: 'reverse' });
  });

  it('動きの期待に、forward・reverse と書ける。合わなければ、いまの向きを添えて知らせる', () => {
    const want = '\nexpect "正転と逆転" {\n  PB4 => MC2 on, M2 forward\n  PB3 => M2 off\n  PB5 => MC3 on, M2 reverse\n}\n';
    expect(rules(reversing + want)).toEqual([]);
    expect(rules(notSwapped + want)).toEqual(['expect-failed', 'reverse-not-swapped']);
    expect(issue(notSwapped + want, 'expect-failed')!.message).toContain('M2 は reverse（逆転の向きで電圧がかかる）のはずですが、電圧がかかっています（正転）');
    // 向きを切り換えない電動機にも書ける
    expect(rules(`${direct}\nexpect "向き" {\n  PB2 => M1 forward\n}\n`)).toEqual([]);
    expect(issue(`${direct}\nexpect "向き" {\n  PB2 => M1 reverse\n}\n`, 'expect-failed')!.message).toContain('電圧がかかっています（正転）');
  });

  it('三相の電動機でないもの（コイル・表示灯）に forward・reverse を書くと、expect-invalid', () => {
    const text = issue(`${direct}\nexpect "向き" {\n  PB2 => MC1 forward\n}\n`, 'expect-invalid')!.message;
    expect(text).toContain('MC1 は三相の電動機（端子 U・V・W）ではないので、forward は書けません');
  });

  it('図面 JSON の settings.expect でも、同じに読む', () => {
    const d = read(reversing).diagram;
    const json = JSON.stringify({ ...d, settings: { ...d.settings, expect: [{ name: '逆転', steps: [{ do: ['PB5'], see: { M2: 'reverse' } }] }] } });
    const r = readSource(json, options);
    expect(r.issues.filter((i) => i.severity !== 'info').map((i) => i.rule)).toEqual([]);
    const bad = readSource(json.replace('"reverse"', '"forward"'), options);
    expect(bad.issues.filter((i) => i.severity !== 'info').map((i) => i.rule)).toEqual(['expect-failed']);
  });

  it('入力候補: 三相の電動機には forward・reverse、ほかには出さない', () => {
    const at = (line: string) => {
      const source = `${reversing}\nexpect "向き" {\n  ${line}`;
      return complete(source, source.length, options)!.items.map((x) => x.label);
    };
    expect(at('PB4 => M2 ')).toEqual(['on', 'off', 'forward', 'reverse']);
    expect(at('PB4 => MC2 ')).toEqual(['on', 'off']);
  });
});

describe('逆転用の電磁接触器が相を入れ替えていない（reverse-not-swapped）', () => {
  it('互いの b 接点でインタロックした 2 台が、主回路で並列になっていると警告する', () => {
    expect(rules(notSwapped)).toEqual(['reverse-not-swapped']);
    const i = issue(notSwapped, 'reverse-not-swapped')!;
    expect(i.message).toContain('MC2・MC3: 互いの b 接点でインタロックしてありますが、主回路は 3 極とも同じ線どうしをつないでいます');
    expect(i.devices).toEqual(['MC2', 'MC3']);
    // 動かしても、向きは出ない（どちらも同じ向き）
    expect(run(notSwapped, ['PB5'], 'M2')).toMatchObject({ on: true, mode: undefined, direction: 'forward' });
  });

  it('正しい正逆転・スターデルタ始動には出さない', () => {
    expect(rules(reversing, ['error', 'warning', 'info'])).not.toContain('reverse-not-swapped');
    const starDelta = unlink(`${template('incoming-3p200v')}\n${template('star-delta-starter')}`);
    expect(rules(starDelta, ['error', 'warning', 'info'])).not.toContain('reverse-not-swapped');
  });
});
