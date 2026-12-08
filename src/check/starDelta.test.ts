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
    // そのとき入るコイルを添える
    expect(i.message).toContain('このとき入るのは MC6・MC8・TR1 です');
    // 取り違えた接点を、端子つきで名指しする（デルタ用に限時 b、スター用に限時 a）
    expect(i.message).toContain('原因と思われる所: デルタ用 MC8 のコイルの回路に、TR1 の限時 b 接点（端子 1–4。電線 306（TR1.4 – MC8.44））が入っています');
    expect(i.message).toContain('限時 a 接点（端子 1–3）につなぎ替えます（電線の TR1 側を、端子 3 へ）');
    expect(i.message).toContain('スター用 MC7 のコイルの回路に、TR1 の限時 a 接点（端子 1–3。電線 304（TR1.3 – MC8.21））が入っています');
    // つなぎ替える電線 2 本を指摘に入れる（指摘の位置が、その電線を書いた行になる）
    expect(i.wires).toHaveLength(2);
    expect(i.message).not.toContain('よくある原因');
    expect(i.devices).toEqual(['M3', 'MC7']);
    expect(run(wrong, ['PB8']).on).toContain('M3:delta');
  });

  it('タイマーのコイルに起動の前から電圧がかかる回路は、そのタイマーを名指しする', () => {
    // タイマーのコイル（7）を、起動ボタンの手前（線 302）から取る: 止まっている間に時間がたち、そのあと起動するとデルタ結線で始動する
    const wrong = swap(base, '303: PL3.X1 -- PB8.4 -- MC6.14 -- MC6.A1 -- TR1.7 -- TR1.1 -- MC8.43', '303: PL3.X1 -- PB8.4 -- MC6.14 -- MC6.A1 -- TR1.1 -- MC8.43\n  302: PB7.2 -- TR1.7');
    const i = issue(wrong, 'star-delta-direct')!;
    expect(i.message).toContain('M3: 「TR1 の時間がたつ → PB8 を押す」と操作すると、スター結線を通らずに、いきなりデルタ結線で回り始めます');
    expect(i.message).toContain('原因と思われる所: TR1 のコイルに、起動の前から電圧がかかっています');
    expect(i.message).not.toContain('よくある原因');
  });

  it('原因を名指しできないとき（デルタ用の自己保持を、主の電磁接触器の a 接点から取った）は、確かめる所とよくある原因を並べる', () => {
    const wrong = swap(swap(base, '303: PL3.X1 -- PB8.4 -- MC6.14 -- MC6.A1 -- TR1.7 -- TR1.1 -- MC8.43', '303: PL3.X1 -- PB8.4 -- MC6.14 -- MC6.A1 -- TR1.7 -- TR1.1 -- MC6.43'), '306: TR1.3 -- MC8.44 -- MC7.21', '306: TR1.3 -- MC6.44 -- MC7.21');
    const i = issue(wrong, 'star-delta-direct')!;
    expect(i.message).not.toContain('原因と思われる所');
    expect(i.message).toContain('よくある原因: タイマーの限時 a 接点と限時 b 接点（スター用 MC7 のコイルの回路に入れる。時間がたつと開く）の取り違え、デルタ用の自己保持の接点をほかの電磁接触器から取っている');
  });

  it('デルタ用の電磁接触器が入らない回路は、デルタ結線に切り換わらないことを警告する（切り換えで止まる・スター結線のまま、で文を分ける）', () => {
    // タイマーの限時 a 接点（1-3）からデルタ用のコイルへの線を外す: タイマーの時間がたつと、スター用が切れて止まる
    const stops = swap(base, '306: TR1.3 -- MC8.44 -- MC7.21', '306: MC8.44 -- MC7.21');
    expect(rules(stops)).toContain('star-delta-stuck');
    expect(issue(stops, 'star-delta-stuck')!.message).toContain('M3: スター結線で回り始めますが、「PB8 を押す → TR1 の時間がたつ」で、デルタ結線に切り換わらずに止まります');
    expect(rules(stops)).not.toContain('star-delta-direct');
    expect(run(stops, ['PB8', 'TR1']).on).not.toContain('M3:star');
    // タイマーのコイルをつながない: スター結線のまま回り続ける
    const stays = swap(base, '303: PL3.X1 -- PB8.4 -- MC6.14 -- MC6.A1 -- TR1.7 -- TR1.1 -- MC8.43', '303: PL3.X1 -- PB8.4 -- MC6.14 -- MC6.A1 -- TR1.1 -- MC8.43');
    expect(issue(stays, 'star-delta-stuck')!.message).toContain('M3: スター結線で回り始めますが、どの操作・タイマーの時間がたっても、デルタ結線に切り換わりません（スター結線のまま運転を続けると');
  });

  it('スター用の電磁接触器が 2 極しか短絡していないと、欠相（巻線の一部にしか電圧がかからない）を警告する', () => {
    // 中性点の渡りを 1 本外す（MC7 の 6/T3 が浮く）: スターの間、巻線 W に電圧がかからない
    const open = swap(base, 'N5: MC7.2/T1 -- MC7.4/T2 -- MC7.6/T3', 'N5: MC7.2/T1 -- MC7.4/T2');
    const i = issue(open, 'star-delta-open-phase')!;
    expect(i.severity).toBe('warning');
    expect(i.message).toContain('M3: 「PB8 を押す」と操作すると、3 つの巻線の一部にしか電圧がかかりません（欠相。');
    // スター結線のまま切り換わらない、とは重ねて言わない
    expect(rules(open)).not.toContain('star-delta-stuck');
    const r = run(open, ['PB8', 'TR1']);
    expect(r.texts[0]).toContain('M3（欠相: 巻線の一部にしか電圧がかかっていません）');
    expect(r.on).toContain('M3:delta');
    expect(issue(base, 'star-delta-open-phase')).toBeUndefined();
  });

  it('タイマーが自分の接点で戻って数え直す回路は、「動かして確かめる」で繰り返すことを言う', () => {
    // タイマーのコイルを、スター用 MC7 の a 接点（13-14）の先から取る: 時間がたつと MC7 が切れ、タイマーも切れて戻る
    let source = swap(base, '303: PL3.X1 -- PB8.4 -- MC6.14 -- MC6.A1 -- TR1.7 -- TR1.1 -- MC8.43', '303: PL3.X1 -- PB8.4 -- MC6.14 -- MC6.A1 -- TR1.1 -- MC8.43 -- MC7.13\n  308: MC7.14 -- TR1.7');
    source = swap(source, '306: TR1.3 -- MC8.44 -- MC7.21', '306: MC8.44 -- MC7.21');
    const r = run(source, ['PB8', 'TR1']);
    expect(r.texts[1]).toBe('TR1 の時間がたつ → 変わらない（TR1 が切り換わると、MC7 がいったん切り換わって TR1 のコイルが切れて戻り、また時間を数え始めます。時間がたつたびに、これを繰り返します）');
    expect(r.on).toContain('M3:star');
    expect(rules(source)).toContain('star-delta-stuck');
  });

  it('短絡片でスター結線に固定した 6 本出しの電動機は、注意にとどめる（デルタ結線に固定したものには出さない）', () => {
    const fixed = (jumpers: string) => `${template('incoming-3p200v')}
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
${jumpers}
}
<E> -- M1.E  green 3.5sq
wire KIV 1.25sq red {
  <R2> -- THR1.95
  THR1.96 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- MC1.A1
  <S2> -- MC1.A2
}`;
    const star = issue(fixed('  M1.U2 -- M1.V2 -- M1.W2'), 'star-fixed')!;
    expect(star.severity).toBe('info');
    expect(star.message).toContain('M1: 巻線の片側（U2・V2・W2）を短絡して、スター結線に固定してあります');
    expect(issue(fixed('  M1.U1 -- M1.W2\n  M1.V1 -- M1.U2\n  M1.W1 -- M1.V2'), 'star-fixed')).toBeUndefined();
    // スター用の電磁接触器で短絡する回路には出さない
    expect(issue(base, 'star-fixed')).toBeUndefined();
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
    const same = swap(swap(swap(base, 'Y5: MC8.2/T1 -- M3.V2 -- MC7.3/L2', 'X5: MC8.2/T1 -- M3.U2 -- MC7.1/L1'), 'Z5: MC8.4/T2 -- M3.W2 -- MC7.5/L3', 'Y5: MC8.4/T2 -- M3.V2 -- MC7.3/L2'), 'X5: MC8.6/T3 -- M3.U2 -- MC7.1/L1', 'Z5: MC8.6/T3 -- M3.W2 -- MC7.5/L3');
    const errors = readSource(same, options).issues.filter((i) => i.rule === 'same-phase');
    expect(errors.map((i) => i.message)).toEqual([
      'M3: 端子 U1 と U2 に同じ R相 が来ています（電圧がかかりません）',
      'M3: 端子 V1 と V2 に同じ S相 が来ています（電圧がかかりません）',
      'M3: 端子 W1 と W2 に同じ T相 が来ています（電圧がかかりません）',
    ]);
    // 読み返しでも、デルタ用では電圧がかからない（スター用だけ）
    expect(loadLogic(buildModel(readSource(same, options).diagram, getDeviceDefinition, () => {})).find((l) => l.device === 'M3')!.text).toBe('MC6(a) かつ MC7(a)');
  });

  it('デルタの結線の相の順: 巻線の終わりを次の相へつなぐ（30° 進む向き。切り換えの突入が大きい）と、注意で知らせる', () => {
    // テンプレートは、30° 遅れる向き（U1–V2・V1–W2・W1–U2 が同じ相）: 注意なし
    expect(issue(base, 'star-delta-phase')).toBeUndefined();
    // 逆回り: U2 → S 相、V2 → T 相、W2 → R 相（U1–W2・V1–U2・W1–V2 が同じ相）
    let source = base;
    source = swap(source, 'Y5: MC8.2/T1 -- M3.V2 -- MC7.3/L2', 'Z5: MC8.2/T1 -- M3.W2 -- MC7.5/L3');
    source = swap(source, 'Z5: MC8.4/T2 -- M3.W2 -- MC7.5/L3\n  X5:', 'X5: MC8.4/T2 -- M3.U2 -- MC7.1/L1\n  X5:');
    source = swap(source, 'X5: MC8.6/T3 -- M3.U2 -- MC7.1/L1', 'Y5: MC8.6/T3 -- M3.V2 -- MC7.3/L2');
    expect(rules(source)).toEqual([]);
    const i = issue(source, 'star-delta-phase')!;
    expect(i.severity).toBe('info');
    expect(i.devices).toEqual(['M3']);
    expect(i.message).toContain('M3: デルタ結線にしたときの巻線の電圧が、スター結線のときより 30° 進む向きにつないであります（U2 に S相・V2 に T相・W2 に R相）');
    expect(i.message).toContain('U2 を T相へ、V2 を R相へ、W2 を S相へ。U1–V2・V1–W2・W1–U2 が同じ相になる結線');
    // どちらの向きでも、回り方（スター → デルタ → 停止）は同じ
    expect(run(source, ['PB8', 'TR1']).on).toContain('M3:delta');
  });

  it('主の電磁接触器のない 2 台の形（電源を巻線の始まりへ直結）は、止まっている間も巻線に電圧が残ることを注意で知らせる', () => {
    expect(issue(base, 'star-delta-live')).toBeUndefined();
    // 主 MC6 の主接点を通さず、分岐のブレーカーの二次側からサーマルリレーへつなぐ
    let source = base;
    source = swap(source, 'U4: MC6.2/T1 -- THR3.1/L1', 'U4: MC6.1/L1 -- THR3.1/L1');
    source = swap(source, 'V4: MC6.4/T2 -- THR3.3/L2', 'V4: MC6.3/L2 -- THR3.3/L2');
    source = swap(source, 'W4: MC6.6/T3 -- THR3.5/L3', 'W4: MC6.5/L3 -- THR3.5/L3');
    const r = readSource(source, options);
    const i = r.issues.find((x) => x.rule === 'star-delta-live')!;
    expect(i.severity).toBe('info');
    expect(i.devices).toEqual(['M3']);
    expect(i.message).toContain('M3: 止まっている間も、巻線（端子 U1・V1・W1）に電圧がかかったままです');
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
    expect(i.message).toContain('THR3: ヒーター呼び 9A は、M3 の定格電流 15.4A（THR3 には、2 つの巻線へ分かれる前の線電流が流れます。1/√3 では選びません） に合っていません');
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

  it('スター用の電磁接触器の定格は、二次側を短絡する形でも確かめる（短絡した側ではなく、巻線の端につないだ側の負荷で数える）', () => {
    // 11kW 42A: スター用の選定の目安は 14A。S-T12 の主接点の定格は 13A
    let source = swap(base, 'generic.motor.3p-6lead(ratedCurrent=15.4)', 'generic.motor.3p-6lead(ratedCurrent=42)');
    source = swap(source, 'MC7  = mitsubishi.s-t21.ac200v', 'MC7  = mitsubishi.s-t12.ac200v');
    const over = read(source).issues.filter((i) => i.rule === 'contact-overload' && i.devices[0] === 'MC7');
    expect(over).toHaveLength(3);
    expect(over[0].message).toContain('定格電流の合計 14A が接点の定格 13A を超えています。M3 は、スター用の電磁接触器の選定の目安（定格電流の 1/3）で数えています');
  });

  it('モーターの 6 本を端子台で受けても、サーマルリレーは巻線の電流で見る（線電流の呼びを勧めない）', () => {
    let source = swap(base, 'U5: THR3.2/T1 -- M3.U1', 'U5: THR3.2/T1 -- TBM.1a\n  U6: TBM.1b -- M3.U1');
    source = swap(source, 'V5: THR3.4/T2 -- M3.V1', 'V5: THR3.4/T2 -- TBM.2a\n  V6: TBM.2b -- M3.V1');
    source = swap(source, 'W5: THR3.6/T3 -- M3.W1', 'W5: THR3.6/T3 -- TBM.3a\n  W6: TBM.3b -- M3.W1');
    source = swap(source, 'Z5: MC8.4/T2 -- M3.W2 -- MC7.5/L3', 'Z5: MC8.4/T2 -- TBM.6a -- MC7.5/L3\n  Z6: TBM.6b -- M3.W2');
    source = swap(source, 'X5: MC8.6/T3 -- M3.U2 -- MC7.1/L1', 'X5: MC8.6/T3 -- TBM.4a -- MC7.1/L1\n  X6: TBM.4b -- M3.U2');
    source = swap(source, 'Y5: MC8.2/T1 -- M3.V2 -- MC7.3/L2', 'Y5: MC8.2/T1 -- TBM.5a -- MC7.3/L2\n  Y6: TBM.5b -- M3.V2');
    source = `${source}\nTBM = generic.terminal-block.6p "モーター端子台"`;
    expect(rules(source)).toEqual([]);
    // 線電流で選んだ呼びは、端子台を挟んでも「巻線の電流に合っていません」と言う
    const line = swap(source, 'mitsubishi.th-t25(heater=9)', 'mitsubishi.th-t25(heater=15)');
    expect(issue(line, 'overload-setting')!.message).toContain('M3 の巻線の電流 8.89A');
  });

  it('分岐のブレーカーには線電流が流れる: 定格電流より小さいブレーカーを警告する（巻線の電流では比べない）', () => {
    // 15.4A のモーターに 10A のブレーカー（巻線の電流 8.89A なら足りてしまう）
    const small = swap(base, 'mitsubishi.nf32-sv.3p(ratedCurrent=20) at 90,0 "モーター分岐"', 'mitsubishi.nf32-sv.3p(ratedCurrent=10) at 90,0 "モーター分岐"');
    const i = issue(small, 'overload')!;
    expect(i.severity).toBe('warning');
    expect(i.message).toContain('M3: 定格電流 15.4A（MCCB3 には、2 つの巻線へ分かれる前の線電流が流れます） が MCCB3 の保護電流 10A を超えています');
    expect(issue(base, 'overload')).toBeUndefined();
  });

  it('サーマルリレーを分岐のブレーカーの直下（主・デルタ用の一次側）に入れると、線電流で見る', () => {
    let source = base;
    source = swap(source, 'R7: MCCB3.2 -- MC6.1/L1 -- MC8.1/L1', 'R7: MCCB3.2 -- THR3.1/L1\n  R8: THR3.2/T1 -- MC6.1/L1 -- MC8.1/L1');
    source = swap(source, 'S7: MCCB3.4 -- MC6.3/L2 -- MC8.3/L2', 'S7: MCCB3.4 -- THR3.3/L2\n  S8: THR3.4/T2 -- MC6.3/L2 -- MC8.3/L2');
    source = swap(source, 'T7: MCCB3.6 -- MC6.5/L3 -- MC8.5/L3', 'T7: MCCB3.6 -- THR3.5/L3\n  T8: THR3.6/T3 -- MC6.5/L3 -- MC8.5/L3');
    source = swap(source, '  U4: MC6.2/T1 -- THR3.1/L1\n', '');
    source = swap(source, '  V4: MC6.4/T2 -- THR3.3/L2\n', '');
    source = swap(source, '  W4: MC6.6/T3 -- THR3.5/L3\n', '');
    source = swap(source, 'U5: THR3.2/T1 -- M3.U1', 'U5: MC6.2/T1 -- M3.U1');
    source = swap(source, 'V5: THR3.4/T2 -- M3.V1', 'V5: MC6.4/T2 -- M3.V1');
    source = swap(source, 'W5: THR3.6/T3 -- M3.W1', 'W5: MC6.6/T3 -- M3.W1');
    // 巻線の電流で選んだ呼び 9A（7.2〜10.8A）は、線電流 15.4A に合わない
    const wrong = read(source).issues;
    expect(wrong.find((i) => i.rule === 'overload-setting')!.message).toContain('THR3: ヒーター呼び 9A は、M3 の定格電流 15.4A（THR3 には、2 つの巻線へ分かれる前の線電流が流れます。1/√3 では選びません） に合っていません');
    expect(wrong.find((i) => i.rule === 'overload-setting')!.message).toContain('15A が合います');
    // 同じサーマルリレーの overload（保護電流を超える）は、重ねて出さない
    expect(wrong.filter((i) => i.rule === 'overload')).toEqual([]);
    // 線電流で選んだ呼び 15A（12〜18A）なら、指摘なし
    expect(rules(swap(source, 'mitsubishi.th-t25(heater=9)', 'mitsubishi.th-t25(heater=15)'))).toEqual([]);
  });

  it('電線の太さは、スターデルタの主回路でも三相とも確かめる（接点をすべて閉じると相がつながる回路でも、検査を省かない）', () => {
    const thin = swap(base, '// 巻線の終わり（U2・V2・W2）: デルタ用 MC8 で 1 つ前の相へ（V2 → R 相、W2 → S 相、U2 → T 相。切り換えの突入電流が小さい向き）、スター用 MC7 で 3 本を短絡する\nwire KIV 3.5sq black {', 'wire KIV 1.25sq black {');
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

describe('スターデルタ用のタイマー（スター用の接点・デルタ用の接点を持つ）と、大きいサーマルリレー', () => {
  /** テンプレートのタイマーを、スターデルタ用（H3CR-G8L 相当）に替える。スター用は 8-5、デルタ用は 8-6（デルタ用の自己保持は不要） */
  const timer = (source: string) =>
    [
      ['omron.h3cr-a8.ac100-240', 'omron.h3cr-g8l.ac200-240'],
      ['MC6.A1 -- TR1.7 -- TR1.1 -- MC8.43', 'MC6.A1 -- TR1.7 -- TR1.8'],
      ['304: TR1.4 -- MC8.21', '304: TR1.5 -- MC8.21'],
      ['306: TR1.3 -- MC8.44 -- MC7.21', '306: TR1.6 -- MC7.21'],
    ].reduce((s, [from, to]) => swap(s, from, to), source);
  const g8l = timer(base);

  it('スター用の接点は、計時中だけ閉じる（電圧がかかると閉じ、時間がたつと開く）。デルタ用は、時間がたつと閉じる', () => {
    expect(rules(g8l)).toEqual([]);
    const r = run(g8l, ['PB8', 'TR1', 'PB7']);
    expect(r.texts[0]).toBe('PB8 を押して離す → 押している間 入る: MC6・MC7・M3（スター結線）・TR1・PL3、離したあと そのまま');
    expect(r.texts[1]).toBe('TR1 の時間がたつ → 入る: MC8 / 切れる: MC7 / 切り換わる: M3（スター結線 → デルタ結線）');
    expect(r.on).toEqual([]);
    // 止めてから起動し直すと、もう一度スター結線から始まる（計時は、電圧が切れると戻る）
    expect(run(g8l, ['PB8', 'TR1', 'PB7', 'PB8']).on).toContain('M3:star');
  });

  it('読み返し: スター用のコイルには「計時中」、デルタ用のコイルには「限時」の接点として出る', () => {
    const rows = loadLogic(model(g8l));
    expect(rows.find((l) => l.device === 'MC7' && l.load === 'coil')!.text).toContain('TR1(計時中 a)');
    expect(rows.find((l) => l.device === 'MC8' && l.load === 'coil')!.text).toContain('TR1(限時 a)');
  });

  it('スター用とデルタ用の接点を取り違えると、デルタ結線で直接回り始めることを、接点の端子つきで知らせる', () => {
    const swapped = swap(swap(g8l, '304: TR1.5 -- MC8.21', '304: TR1.6 -- MC8.21'), '306: TR1.6 -- MC7.21', '306: TR1.5 -- MC7.21');
    expect(rules(swapped)).toEqual(['star-delta-direct']);
    const text = issue(swapped, 'star-delta-direct')!.message;
    // つなぎ替える電線（線番と両端）と、移す先の端子を言う。指摘の位置は、その電線
    expect(text).toContain('デルタ用 MC8 のコイルの回路に、TR1 のスター用の接点（端子 8–5。電線 306（TR1.5 – MC7.21））が入っています');
    expect(text).toContain('デルタ用の接点（端子 8–6）につなぎ替えます（電線の TR1 側を、端子 6 へ）');
    expect(text).toContain('スター用 MC7 のコイルの回路に、TR1 のデルタ用の接点（端子 8–6。電線 304（TR1.6 – MC8.21））が入っています');
    expect(text).toContain('スター用の接点（端子 8–5）につなぎ替えます（電線の TR1 側を、端子 5 へ）');
    expect(issue(swapped, 'star-delta-direct')!.wires).toHaveLength(2);
    // 限時 a・b 接点の取り違え（ふつうのタイマー）の文は出さない
    expect(text).not.toContain('限時 b 接点');
  });

  it('コイルと並列の運転表示灯を、タイマーの接点の共通の端子から渡しても、「接点を通らない」とは言わない', () => {
    // テンプレートの運転表示灯 PL3 は、主 MC6 のコイルと並列。渡りを、タイマーの接点の共通（端子 8）から取る
    const lamp = swap(g8l, '303: PL3.X1 -- PB8.4 -- MC6.14 -- MC6.A1 -- TR1.7 -- TR1.8', '303: PB8.4 -- MC6.14 -- MC6.A1 -- TR1.7 -- TR1.8 -- PL3.X1');
    expect(rules(lamp, ['error', 'warning', 'info']).filter((r) => r === 'contact-not-switching')).toEqual([]);
    // 接点で入り切りされる負荷と並列でない表示灯（タイマーの接点の共通につなぎ、反対側は別の線）には、これまでどおり言う
    const alone = swap(swap(g8l, '303: PL3.X1 -- PB8.4', '303: PB8.4'), '301: THR3.96 -- PB7.1', '301: THR3.96 -- PB7.1 -- PL3.X1');
    expect(rules(alone, ['error', 'warning', 'info'])).toContain('contact-not-switching');
  });

  /** 15kW（定格 56A）のスターデルタ始動: 巻線の電流 32.3A。主・デルタ用は S-T50、スター用は S-T25、サーマルリレーは TH-T50 の 35A */
  const large = [
    ['ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)', 'ELB1 = mitsubishi.nv125-sv.3p(ratedCurrent=75)'],
    ['MCCB3 = mitsubishi.nf32-sv.3p(ratedCurrent=20)', 'MCCB3 = mitsubishi.nf125-sv.3p(ratedCurrent=75)'],
    ['MC6  = mitsubishi.s-t21.ac200v', 'MC6  = mitsubishi.s-t50.ac200v'],
    ['MC8  = mitsubishi.s-t21.ac200v', 'MC8  = mitsubishi.s-t50.ac200v'],
    ['MC7  = mitsubishi.s-t21.ac200v', 'MC7  = mitsubishi.s-t25.ac200v'],
    ['THR3 = mitsubishi.th-t25(heater=9)', 'THR3 = mitsubishi.th-t50(heater=35)'],
    ['generic.motor.3p-6lead(ratedCurrent=15.4)', 'generic.motor.3p-6lead(ratedCurrent=56)'],
  ]
    .reduce((s, [from, to]) => swap(s, from, to), g8l)
    .replaceAll('wire KIV 3.5sq black {', 'wire KIV 22sq black {')
    .replaceAll('wire KIV 3.5sq green {', 'wire KIV 14sq green {')
    .replace('green 3.5sq', 'green 14sq');

  it('15kW のスターデルタ始動（S-T50・TH-T50・スターデルタ用のタイマー）は、エラー・警告なしで、スター → デルタと動く', () => {
    expect(rules(large)).toEqual([]);
    expect(run(large, ['PB8', 'TR1']).on).toContain('M3:delta');
  });

  it('巻線の電流に合わないヒーター呼び（線電流で選んだ TH-T65 の 54A）は、巻線の電流で選ぶように警告する', () => {
    const line = swap(large, 'THR3 = mitsubishi.th-t50(heater=35)', 'THR3 = mitsubishi.th-t65(heater=54)');
    const text = issue(line, 'overload-setting')!.message;
    expect(text).toContain('M3 の巻線の電流 32.33A（定格電流 56A の 1/√3');
    // 入る呼びを挙げる
    expect(text).toContain('35');
  });

  it('大きいサーマルリレーの呼びは、小さい枠と同じ呼びなら同じ整定範囲（機種ごとに、呼びの選択肢が決まっている）', () => {
    const heaters = (type: string) => (getDeviceDefinition(type)!.params!.find((p) => p.key === 'heater')!.options ?? []).map((o) => Number(typeof o === 'object' ? o.value : o));
    expect(heaters('mitsubishi.th-t50')).toEqual([29, 35, 42]);
    expect(heaters('mitsubishi.th-t65')).toEqual([15, 22, 29, 35, 42, 54]);
    expect(heaters('mitsubishi.th-t100')).toEqual([67, 82]);
    for (const type of ['mitsubishi.th-t50', 'mitsubishi.th-t65', 'mitsubishi.th-t100']) expect(getDeviceDefinition(type)!.estimated, type).toBeTruthy();
  });
});
