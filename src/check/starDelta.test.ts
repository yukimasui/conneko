import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { circuitTemplates } from '../templates';
import { loadLogic } from './logic';
import { buildModel } from './model';
import { createSimulator, operate, startSession, type SimSession } from './simulate';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const template = (id: string) => circuitTemplates.find((t) => t.id === id)!.source;
/** 受電 + スターデルタ始動（非常停止の回路なし: R3/S3/T3・R4/S4 を R1/S1/T1・R2/S2 へ。線番も合わせる） */
const unlink = (source: string) =>
  source
    .replace(/<([RST])3>/g, '<$11>')
    .replace(/<([RS])4>/g, '<$12>')
    .replace(/^(\s*)([RST])3:/gm, '$1$21:')
    .replace(/^(\s*)([RS])4:/gm, '$1$22:');
const base = unlink(`${template('incoming-3p200v')}\n${template('star-delta-starter')}`);
const read = (source: string) => {
  const r = readSource(source, options);
  expect(r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
  return r;
};
const rules = (source: string, severity = ['error', 'warning']) => read(source).issues.filter((i) => severity.includes(i.severity)).map((i) => i.rule);
const issue = (source: string, rule: string) => read(source).issues.find((i) => i.rule === rule);
/** 書き換え（元の文字列が 1 か所にあることを確かめる） */
const swap = (source: string, from: string, to: string) => {
  expect(source.split(from).length - 1, from).toBe(1);
  return source.replace(from, to);
};
const model = (source: string) => buildModel(read(source).diagram, getDeviceDefinition, () => {});
/** 操作を順に行い、操作ごとの文と、最後に電圧がかかっている負荷を返す */
const run = (source: string, ops: string[]) => {
  const sim = createSimulator(model(source));
  let session: SimSession = startSession(sim);
  const texts: string[] = [];
  for (const op of ops) {
    const c = sim.controls.find((x) => x.device === op)!;
    expect(c, op).toBeDefined();
    const r = operate(sim, session, c, c.kind === 'timer' ? 'elapse' : 'tap');
    session = r.session;
    texts.push(r.text);
  }
  return { texts, on: session.snap.loads.filter((l) => l.on).map((l) => (l.mode ? `${l.name}:${l.mode}` : l.name)) };
};
const motorRow = (source: string) => loadLogic(model(source)).find((l) => l.device === 'M3')!;

describe('6 本出しの電動機とスターデルタ始動', () => {
  it('テンプレート（受電 + スターデルタ始動）は、エラー・警告なし', () => {
    expect(rules(base)).toEqual([]);
  });

  it('読み返し: 電動機は、主の電磁接触器と、スター用かデルタ用のどちらかが入ったときに電圧がかかる', () => {
    const row = motorRow(base);
    expect(row.kind).toBe('when');
    expect(row.load).toBe('motor');
    expect(row.text).toBe('MC6(a) かつ（MC8(a) または MC7(a)）');
  });

  it('動かして確かめる: 起動でスター結線、タイマーの時間がたつとデルタ結線、停止で止まる', () => {
    const r = run(base, ['PB8', 'TR1', 'PB7']);
    expect(r.texts[0]).toContain('M3（スター結線）');
    expect(r.texts[1]).toBe('TR1 の時間がたつ → 入る: MC8 / 切れる: MC7 / 切り換わる: M3（スター結線 → デルタ結線）');
    expect(r.on).toEqual([]);
    expect(run(base, ['PB8']).on).toContain('M3:star');
    expect(run(base, ['PB8', 'TR1']).on).toContain('M3:delta');
  });

  it('主の電磁接触器だけでは、巻線に電圧がかからない（スター用・デルタ用の主接点をつないでいない）', () => {
    const open = base
      .split('\n')
      .filter((l) => !/^\s*(Z5|X5|Y5|N5):/.test(l))
      .join('\n');
    const row = motorRow(open);
    expect(row.kind).toBe('never');
    expect(row.text).toContain('スター結線・デルタ結線のどちらにもなりません');
    expect(run(open, ['PB8']).on).not.toContain('M3');
    expect(rules(open).filter((r) => r === 'unconnected').length).toBeGreaterThanOrEqual(3);
  });

  it('タイマーの限時 a 接点と b 接点を取り違えると、デルタ結線で直接回り始めることを警告する', () => {
    const wrong = swap(swap(base, '304: TR1.4 -- MC8.21', '304: TR1.3 -- MC8.21'), '306: TR1.3 -- MC8.44 -- MC7.21', '306: TR1.4 -- MC8.44 -- MC7.21');
    expect(rules(wrong)).toEqual(['star-delta-direct']);
    const i = issue(wrong, 'star-delta-direct')!;
    expect(i.message).toContain('M3: 「PB8 を押す」と操作すると、スター結線を通らずに、いきなりデルタ結線で回り始めます');
    expect(i.message).toContain('スター用の電磁接触器 MC7');
    expect(i.devices).toEqual(['M3', 'MC7']);
    expect(run(wrong, ['PB8']).on).toContain('M3:delta');
  });

  it('デルタ用の電磁接触器が入らない回路は、スター結線のまま切り換わらないことを警告する', () => {
    // タイマーの限時 a 接点（1-3）からデルタ用のコイルへの線を外す
    const stuck = swap(base, '306: TR1.3 -- MC8.44 -- MC7.21', '306: MC8.44 -- MC7.21');
    expect(rules(stuck)).toContain('star-delta-stuck');
    expect(issue(stuck, 'star-delta-stuck')!.message).toContain('M3: スター結線で回り始めますが、どの操作・タイマーの時間がたっても、デルタ結線に切り換わりません');
    expect(rules(stuck)).not.toContain('star-delta-direct');
  });

  it('スター用とデルタ用のインタロック（互いの b 接点）がないと警告する', () => {
    const unlocked = swap(swap(swap(swap(base, '304: TR1.4 -- MC8.21', '304: TR1.4 -- MC7.A1'), '305: MC8.22 -- MC7.A1\n', ''), '306: TR1.3 -- MC8.44 -- MC7.21', '306: TR1.3 -- MC8.44 -- MC8.A1'), '307: MC7.22 -- MC8.A1\n', '');
    // デルタ用の一次側を電源から取っているので、主の電磁接触器が入っていなくても、スター用とデルタ用が同時に入ると短絡する
    const i = issue(unlocked, 'interlock-missing')!;
    expect(i.severity).toBe('warning');
    expect(i.message).toContain('MC8 と MC7 が同時に動作すると短絡します');
    expect(issue(base, 'interlock-missing')).toBeUndefined();
  });

  it('デルタ用の一次側を主の電磁接触器の二次側から取った回路でも、インタロックがないと警告する（3 台が入ったときにだけ短絡する）', () => {
    let source = swap(swap(swap(swap(base, '304: TR1.4 -- MC8.21', '304: TR1.4 -- MC7.A1'), '305: MC8.22 -- MC7.A1\n', ''), '306: TR1.3 -- MC8.44 -- MC7.21', '306: TR1.3 -- MC8.44 -- MC8.A1'), '307: MC7.22 -- MC8.A1\n', '');
    source = swap(source, 'R7: MCCB3.2 -- MC6.1/L1 -- MC8.1/L1', 'R7: MCCB3.2 -- MC6.1/L1\n  U5: M3.U1 -- MC8.1/L1');
    source = swap(source, 'S7: MCCB3.4 -- MC6.3/L2 -- MC8.3/L2', 'S7: MCCB3.4 -- MC6.3/L2\n  V5: M3.V1 -- MC8.3/L2');
    source = swap(source, 'T7: MCCB3.6 -- MC6.5/L3 -- MC8.5/L3', 'T7: MCCB3.6 -- MC6.5/L3\n  W5: M3.W1 -- MC8.5/L3');
    const i = issue(source, 'interlock-missing')!;
    expect(i.severity).toBe('warning');
    expect(i.message).toContain('MC6 が入っているときに、MC7 と MC8 が同時に動作すると短絡します');
    expect(i.message).toContain('スター用とデルタ用の電磁接触器を、互いの b 接点でインタロックします');
    expect(i.devices).toEqual(['MC7', 'MC8', 'MC6']);
  });

  it('デルタの結線で、巻線の両端に同じ相をつなぐとエラーにする', () => {
    const same = swap(swap(swap(base, 'Z5: MC8.2/T1 -- M3.W2 -- MC7.5/L3', 'Z5: MC8.2/T1 -- M3.U2 -- MC7.1/L1'), 'X5: MC8.4/T2 -- M3.U2 -- MC7.1/L1', 'X5: MC8.4/T2 -- M3.V2 -- MC7.3/L2'), 'Y5: MC8.6/T3 -- M3.V2 -- MC7.3/L2', 'Y5: MC8.6/T3 -- M3.W2 -- MC7.5/L3');
    const errors = readSource(same, options).issues.filter((i) => i.rule === 'same-phase');
    expect(errors.map((i) => i.message)).toEqual([
      'M3: 端子 U1 と U2 に同じ R相 が来ています（電圧がかかりません）',
      'M3: 端子 V1 と V2 に同じ S相 が来ています（電圧がかかりません）',
      'M3: 端子 W1 と W2 に同じ T相 が来ています（電圧がかかりません）',
    ]);
    // 読み返しでも、デルタ用では電圧がかからない（スター用だけ）
    expect(loadLogic(buildModel(readSource(same, options).diagram, getDeviceDefinition, () => {})).find((l) => l.device === 'M3')!.text).toBe('MC6(a) かつ MC7(a)');
  });

  it('巻線の回路に入れたサーマルリレーは、定格電流の 1/√3 で見る（線電流で選ぶと警告する）', () => {
    // 3.7kW 15.4A: 巻線の電流は 8.89A。呼び 9A（7〜11A）は合う。呼び 15A（12〜18A）は、線電流で選んだもの
    expect(issue(base, 'overload-setting')).toBeUndefined();
    const line = swap(base, 'mitsubishi.th-t25(heater=9)', 'mitsubishi.th-t25(heater=15)');
    const i = issue(line, 'overload-setting')!;
    expect(i.severity).toBe('warning');
    expect(i.message).toContain('THR3: ヒーター呼び 15A は、M3 の巻線の電流 8.89A（定格電流 15.4A の 1/√3。');
    expect(i.message).toContain('9A が合います');
  });

  it('デルタ用の電磁接触器を、サーマルリレーの二次側（巻線の端子）から分けると、サーマルリレーには線電流が流れるとみなす', () => {
    // デルタ用 MC8 の一次側を、ブレーカーの二次側からではなく、モーターの U1・V1・W1 から取る
    let source = base;
    source = swap(source, 'R7: MCCB3.2 -- MC6.1/L1 -- MC8.1/L1', 'R7: MCCB3.2 -- MC6.1/L1\n  U5: M3.U1 -- MC8.1/L1');
    source = swap(source, 'S7: MCCB3.4 -- MC6.3/L2 -- MC8.3/L2', 'S7: MCCB3.4 -- MC6.3/L2\n  V5: M3.V1 -- MC8.3/L2');
    source = swap(source, 'T7: MCCB3.6 -- MC6.5/L3 -- MC8.5/L3', 'T7: MCCB3.6 -- MC6.5/L3\n  W5: M3.W1 -- MC8.5/L3');
    const i = issue(source, 'overload-setting')!;
    expect(i.message).toContain('THR3: ヒーター呼び 9A は、M3 の定格電流 15.4A に合っていません');
    expect(motorRow(source).text).toBe('MC6(a) かつ（MC8(a) または MC7(a)）');
  });

  it('電磁接触器の定格は、巻線の電流（1/√3）・スター結線の電流（1/3）と比べる', () => {
    const overload = (amp: number) => read(swap(base, 'generic.motor.3p-6lead(ratedCurrent=15.4)', `generic.motor.3p-6lead(ratedCurrent=${amp})`)).issues.filter((i) => i.rule === 'contact-overload');
    // S-T21 の主接点の定格は 25A。11kW 42A: 巻線の電流 24.25A、スター結線の電流 14A で、どれも足りる（線電流 42A では比べない）
    expect(overload(42)).toEqual([]);
    // 15kW 56A: 巻線の電流 32.33A は、主・デルタ用には足りない。スター結線の電流 18.67A は、スター用には足りる
    const over = overload(56);
    expect([...new Set(over.map((i) => i.devices[0]))].sort()).toEqual(['MC6', 'MC8']);
    expect(over).toHaveLength(6);
    expect(over[0].message).toContain('定格電流の合計 32.33A が接点の定格 25A を超えています。M3 は巻線の電流（定格の 1/√3）で数えています');
  });

  it('電線の太さは、スターデルタの主回路でも三相とも確かめる（接点をすべて閉じると相がつながる回路でも、検査を省かない）', () => {
    const thin = swap(base, '// 巻線の終わり（U2・V2・W2）: デルタ用 MC8 で次の相へ（U2 → S 相、V2 → T 相、W2 → R 相）、スター用 MC7 で 3 本を短絡する\nwire KIV 3.5sq black {', 'wire KIV 1.25sq black {');
    const wires = read(thin).issues.filter((i) => i.rule === 'wire-too-thin');
    // MC8 → モーター 3 本、モーター → MC7 3 本、スター用の中性点の渡り 2 本
    expect(wires).toHaveLength(8);
  });

  it('短絡片でスター結線にした 6 本出しの電動機（電磁接触器 1 台）: 中性点に「電源が来ていません」と言わない', () => {
    const star = `${template('incoming-3p200v')}
MC1 = mitsubishi.s-t21.ac200v
THR1 = mitsubishi.th-t25(heater=15)
M1 = generic.motor.3p-6lead(ratedCurrent=15.4)
PB1 = fuji.ar22f0r-11(color=R) "停止"
PB2 = fuji.ar22f0r-11(color=G) "運転"
wire KIV 3.5sq black {
  <R1> -- MC1.1/L1
  <S1> -- MC1.3/L2
  <T1> -- MC1.5/L3
  MC1.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]
  THR1.[2/T1, 4/T2, 6/T3] -- M1.[U1, V1, W1]
  M1.U2 -- M1.V2 -- M1.W2
}
<E> -- M1.E  green 3.5sq
wire KIV 1.25sq red {
  <R2> -- THR1.95
  THR1.96 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- MC1.A1
  <S2> -- MC1.A2
}`;
    expect(rules(star)).toEqual([]);
    const row = loadLogic(model(star)).find((l) => l.device === 'M1')!;
    expect(row.text).toBe('MC1(a)');
    expect(run(star, ['PB2']).on).toContain('M1:star');
    // 短絡片でデルタ結線にすると、デルタ結線で回る（始動順の警告は出さない。スター用の電磁接触器がない）
    const delta = swap(star, '  M1.U2 -- M1.V2 -- M1.W2', '  M1.U1 -- M1.W2\n  M1.V1 -- M1.U2\n  M1.W1 -- M1.V2');
    expect(rules(delta)).toEqual([]);
    expect(run(delta, ['PB2']).on).toContain('M1:delta');
  });
});

describe('接点をすべて閉じると相がつながる主回路（正逆転）の検査', () => {
  it('正逆転の主回路の細すぎる電線を、R 相だけでなく S・T 相も知らせる', () => {
    const source = unlink(`${template('incoming-3p200v')}\n${template('reversing-starter')}`);
    expect(rules(source)).toEqual([]);
    const thin = swap(source, 'wire KIV 2sq black {\n  R6:', 'wire KIV 0.5sq black {\n  R6:');
    const numbers = new Set(read(thin).issues.filter((i) => i.rule === 'wire-too-thin').map((i) => /電線 (\S+?)（/.exec(i.message)?.[1]));
    // サーマルリレーの二次側（U3・V3・W3）は、サーマルリレーの保護電流で見るので、ここでは出ない
    expect([...numbers].sort()).toEqual(['R6', 'S6', 'T6', 'U2', 'V2', 'W2']);
  });
});
