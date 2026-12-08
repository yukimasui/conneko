import { describe, expect, it } from 'vitest';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource } from '../io/source';
import { circuitTemplates } from '../templates';
import { buildModel } from './model';
import { createSimulator, operate, startSession, type SimAction, type SimSession } from './simulate';

const options = { lookup: getDeviceDefinition, defs: deviceDefinitions };
const template = (id: string) => circuitTemplates.find((t) => t.id === id)!.source;

/** 図面を読んで、操作を順に行う。戻り値は、操作ごとの文と、最後の状態 */
function run(source: string, ops: string[]) {
  const r = readSource(source, options);
  expect(r.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message)).toEqual([]);
  const sim = createSimulator(buildModel(r.diagram, getDeviceDefinition, () => {}));
  let session: SimSession = startSession(sim);
  const texts: string[] = [];
  for (const op of ops) {
    const sign = op[0] === '+' || op[0] === '-' ? op[0] : '';
    const name = op.slice(sign.length);
    const c = sim.controls.find((x) => x.label === name || x.device === name || x.label.endsWith(`.${name}`));
    expect(c, `操作できるもの ${name}`).toBeDefined();
    const action: SimAction = c!.kind === 'timer' ? 'elapse' : sign === '+' ? 'on' : sign === '-' ? 'off' : 'tap';
    const result = operate(sim, session, c!, action);
    session = result.session;
    texts.push(result.text);
  }
  const on = session.snap.loads.filter((l) => l.on).map((l) => l.name).sort();
  return { sim, session, texts, on };
}

/** 主回路と、停止 → 運転（自己保持）→ サーマルの b 接点 → コイル。補助 2a2b の接触器 */
const starter = (control: string, extra = '') => `PS1 = generic.power-source.3p200v
ELB1 = mitsubishi.nv32-sv.3p(ratedCurrent=20)
CP1 = mitsubishi.cp30-ba.2p(ratedCurrent=3)
MC1 = mitsubishi.s-t21.ac200v
THR1 = mitsubishi.th-t18(heater=3.6)
M1 = generic.motor.3p(ratedCurrent=3.6)
PB1 = fuji.ar22f0r-11(color=R) "停止"
PB2 = fuji.ar22f0r-11(color=G) "運転"
${extra}
wire KIV 3.5sq black {
  PS1.[R, S, T] -- ELB1.[1, 3, 5]
  ELB1.[2, 4, 6] -- MC1.[1/L1, 3/L2, 5/L3]
  MC1.[2/T1, 4/T2, 6/T3] -- THR1.[1/L1, 3/L2, 5/L3]
  THR1.[2/T1, 4/T2, 6/T3] -- M1.[U, V, W]
  ELB1.[2, 4] -- CP1.[1, 3]
}
PS1.PE -- M1.E  green 3.5sq
wire KIV 1.25sq red {
  CP1.4 -- MC1.A2
${control}
}
`;
const selfHold = `  CP1.2 -- PB1.1
  PB1.2 -- PB2.3 -- MC1.13
  PB2.4 -- MC1.14 -- THR1.95
  THR1.96 -- MC1.A1`;

describe('動かして確かめる（シミュレーション）', () => {
  it('自己保持: 運転を押して離しても入ったまま。停止で切れる', () => {
    const { sim, texts, on } = run(starter(selfHold), ['PB2', 'PB1']);
    expect(sim.controls.map((c) => `${c.kind} ${c.label}`)).toEqual(['momentary PB1', 'momentary PB2', 'trip THR1']);
    expect(texts[0]).toBe('PB2 を押して離す → 押している間 入る: MC1・M1、離したあと そのまま');
    expect(texts[1]).toBe('PB1 を押して離す → 押している間 切れる: MC1・M1、離したあと そのまま');
    expect(on).toEqual([]);
  });

  it('サーマルリレーがトリップすると切れ、トリップしている間は運転を押しても入らない。リセットしただけでは動かない', () => {
    const { texts, on } = run(starter(selfHold), ['PB2', '+THR1', 'PB2', '-THR1']);
    expect(texts[1]).toBe('THR1 がトリップする → 切れる: MC1・M1');
    expect(texts[2]).toBe('PB2 を押して離す → 押している間 変わらない、離したあと そのまま');
    expect(texts[3]).toBe('THR1 をリセットする → 変わらない（リセットしただけでは動き出しません）');
    expect(on).toEqual([]);
  });

  it('自己保持の接点を入れ忘れた回路は、運転を離すと切れる（寸動になる）', () => {
    const jog = `  CP1.2 -- PB1.1
  PB1.2 -- PB2.3
  PB2.4 -- THR1.95
  THR1.96 -- MC1.A1`;
    const { texts, on } = run(starter(jog), ['PB2']);
    expect(texts[0]).toBe('PB2 を押して離す → 押している間 入る: MC1・M1、離したあと 切れる: MC1・M1');
    expect(on).toEqual([]);
  });

  it('表示灯: a 接点につないだ運転灯は運転中に、b 接点につないだ停止灯は停止中に点く', () => {
    const lamps = `${selfHold}
  CP1.2 -- MC1.43 -- MC1.21
  MC1.44 -- PL1.X1
  MC1.22 -- PL2.X1
  CP1.4 -- PL1.X2 -- PL2.X2`;
    const extra = 'PL1 = generic.pilot-lamp.ac(voltage=200) "運転中"\nPL2 = generic.pilot-lamp.ac(voltage=200) "停止中"';
    expect(run(starter(lamps, extra), []).on).toEqual(['PL2']);
    expect(run(starter(lamps, extra), ['PB2']).on).toEqual(['M1', 'MC1', 'PL1']);
  });

  it('自分の b 接点を自分のコイルの回路に入れると、落ち着かない（ばたつき）', () => {
    const buzz = `  CP1.2 -- PB2.3
  PB2.4 -- MC1.21
  MC1.22 -- MC1.A1`;
    const { session } = run(starter(buzz), ['+PB2']);
    expect(session.snap.stable).toBe(false);
    expect(session.snap.flutter).toEqual(['MC1']);
  });

  it('正逆転: 正転のあとに逆転を押すと、正転が切れてから逆転が入る（同時には入らない）', () => {
    const source = ['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'reversing-starter'].map(template).join('\n');
    const base = run(source, ['PB6']);
    const buttons = base.sim.controls.filter((c) => c.kind === 'momentary').map((c) => `${c.label}:${c.note}`);
    const fwd = buttons.find((b) => b.includes('正転'))!.split(':')[0];
    const rev = buttons.find((b) => b.includes('逆転'))!.split(':')[0];
    // 主回路を切る接触器 2 台（MC4・MC5）のほかに入っている接触器
    const running = (on: string[]) => on.filter((n) => /^MC\d+$/.test(n) && n !== 'MC4' && n !== 'MC5');
    const forward = run(source, ['PB6', fwd]);
    const reverse = run(source, ['PB6', fwd, rev]);
    expect(running(forward.on)).toHaveLength(1);
    expect(running(reverse.on)).toHaveLength(1);
    expect(running(reverse.on)).not.toEqual(running(forward.on));
    expect(reverse.session.snap.stable).toBe(true);
    // 両方を押したままにしても、2 台が同時に入ることはない
    expect(running(run(source, ['PB6', `+${fwd}`, `+${rev}`]).on).length).toBeLessThan(2);
  });

  it('非常停止（セーフティリレー）: リセットするまで動かない。非常停止で切れ、戻しただけでは動かない', () => {
    const source = ['incoming-3p200v', 'dc24v-supply', 'estop-safety-relay', 'dol-starter'].map(template).join('\n');
    // リセットの前は、運転を押しても動かない
    expect(run(source, ['PB2']).on).not.toContain('M1');
    const { texts, on } = run(source, ['PB6', 'PB2', '+EMG1', '-EMG1', 'PB2']);
    expect(texts[0]).toBe('PB6 を押して離す → 押している間 入る: MC4・MC5、離したあと そのまま');
    expect(texts[1]).toContain('入る: MC1・M1');
    expect(texts[2]).toContain('EMG1 を押す → 切れる: MC4・MC5・MC1・M1');
    expect(texts[3]).toBe('EMG1 を戻す（解除する） → 変わらない（戻しただけでは動き出しません）');
    // リセットしていないので、運転を押しても動かない
    expect(on).not.toContain('M1');
    expect(on).not.toContain('MC4');
  });

  it('PLC の出力: 負荷につながる出力だけを並べ、ON にするとリレーが入る', () => {
    const source = ['incoming-3p200v', 'dc24v-supply', 'plc-kv8000-io', 'relay-output'].map(template).join('\n');
    const { sim, texts } = run(source, ['+R200', '-R200']);
    expect(sim.controls.filter((c) => c.kind === 'output').map((c) => c.label)).toEqual(['OUT1.R200']);
    expect(texts).toEqual(['OUT1.R200 を ON にする → 入る: CR1', 'OUT1.R200 を OFF にする → 切れる: CR1']);
  });

  it('センサーの出力を ON にすると、PLC の入力が入る', () => {
    const source = ['incoming-3p200v', 'dc24v-supply', 'plc-kv8000-io', 'sensor-npn-input'].map(template).join('\n');
    const { sim, session } = run(source, []);
    const sensor = sim.controls.find((c) => c.kind === 'output')!;
    expect(sensor.onText).toBe('が検出する（出力 ON）');
    expect(session.snap.inputs.filter((x) => x.on)).toEqual([]);
    const after = operate(sim, session, sensor, 'on').session.snap;
    expect(after.inputs.filter((x) => x.on).map((x) => x.name)).toEqual(['IN1.R000']);
  });

  it('タイマー（限時動作）: 時間がたつと、スターからデルタへ切り換わる', () => {
    // 主 MC1 の自己保持の先から、タイマー・スター（MCS）・デルタ（MCD）のコイルを取る
    const control = `${selfHold}
  MC1.A1 -- TR1.2 -- TR1.1
  TR1.1 -- TR1.8
  TR1.4 -- MCD.21
  MCD.22 -- MCS.A1
  TR1.6 -- MCS.21
  MCS.22 -- MCD.A1
  CP1.4 -- TR1.7
  CP1.4 -- MCS.A2 -- MCD.A2`;
    const extra = 'MCS = mitsubishi.s-t21.ac200v "スター"\nMCD = mitsubishi.s-t21.ac200v "デルタ"\nTR1 = omron.h3cr-a8.ac100-240 "切替"';
    const { sim, texts, on } = run(starter(control, extra), ['PB2', 'TR1']);
    expect(sim.controls.filter((c) => c.kind === 'timer').map((c) => c.label)).toEqual(['TR1']);
    expect(texts[0]).toContain('入る: MC1・M1・MCS・TR1');
    expect(texts[1]).toBe('TR1 の時間がたつ → 入る: MCD / 切れる: MCS');
    expect(on).toEqual(['M1', 'MC1', 'MCD', 'TR1']);
  });
});
