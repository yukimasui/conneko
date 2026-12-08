import { useEffect, useMemo, useState } from 'react';
import { recordExpect, runExpect, stepText } from '../check/expect';
import { loadName, logicReport, type LoadLogic } from '../check/logic';
import { buildModel } from '../check/model';
import { createSimulator, MODE_NAMES, operate, operationText, parseOperation, safetyHints, startSession, type SimAction, type SimControl, type SimSession, type SimSnapshot } from '../check/simulate';
import { getDeviceDefinition } from '../devices/registry';
import type { Diagram, ExpectCase } from '../model/diagram';

/**
 * 動きの確認（動きの読み返し）: コイル・表示灯・電磁弁・モーターごとに、どの接点・出力が閉じたときに電圧がかかるかを並べる。
 * 配線チェックは「意図した動きかどうか」を見ないので、書いた人がここで読んで確かめる（コマンドの `logic` と同じ内容）。
 * 動かして確かめた動きは「動きの期待」として図面に残せる（残したものは、配線チェックが毎回確かめる。配線言語の `expect`）。
 */
export function LogicList({
  diagram,
  topoKey,
  errors = 0,
  onJump,
  onEnergized,
  onExpect,
}: {
  diagram: Diagram;
  /** 位置を除いた図面の内容のキー（機器の移動や選択では、読み返しと動かしている状態をやり直さない） */
  topoKey?: string;
  /** 配線チェックのエラーの件数 */
  errors?: number;
  onJump: (deviceId: string) => void;
  /** 動かしているときに、電圧がかかっている機器を知らせる（図面の上で光らせる） */
  onEnergized?: (devices: Set<string>) => void;
  /** 動きの期待（図面の settings.expect）を書き換える。省くと、保存・削除のボタンを出さない */
  onExpect?: (next: ExpectCase[] | undefined) => void;
}) {
  const { rows, quiet, inputs, sim, model, loads } = useMemo(() => {
    const m = buildModel(diagram, getDeviceDefinition, () => {});
    const report = logicReport(m);
    const sim = createSimulator(m, report.loads);
    const all = report.loads;
    const rank = (l: LoadLogic) => (l.kind === 'never' ? 3 : l.kind === 'always' ? 2 : l.actuator ? 0 : 1);
    const shown = all
      .filter((l) => l.kind !== 'always' || l.actuator)
      .sort((a, b) => rank(a) - rank(b) || a.device.localeCompare(b.device, 'ja', { numeric: true }))
      .map((l) => {
        const info = m.devices.get(l.device);
        return { l, name: loadName(l), what: info?.device.note || info?.def.name || '' };
      });
    return { rows: shown, quiet: [...new Set(all.filter((l) => l.kind === 'always' && !l.actuator).map((l) => l.device))], inputs: report.inputs, sim, model: m, loads: all };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topoKey ?? diagram]);

  // --- 動かして確かめる ---
  const [session, setSession] = useState<SimSession>(() => startSession(sim));
  const [last, setLast] = useState('');
  /** はじめに戻してから行った操作（書き方）と、そのあとの状態。「動きの期待」として保存するときに使う */
  const [trail, setTrail] = useState<{ op: string; snap: SimSnapshot }[]>([]);
  /** 保存するときの名前（入力中だけ） */
  const [naming, setNaming] = useState<string | undefined>(undefined);
  const reset = () => {
    setSession(startSession(sim));
    setLast('');
    setTrail([]);
    setNaming(undefined);
  };
  useEffect(reset, [sim]);

  // --- 動きの期待（図面に書いた、操作と状態）---
  const cases = diagram.settings?.expect;
  const casesKey = JSON.stringify(cases ?? []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const results = useMemo(() => runExpect(model, cases ?? [], loads, sim), [sim, casesKey]);
  const lit = useMemo(() => new Map(session.snap.loads.map((l) => [l.name, l.on])), [session]);
  // 6 本出しの電動機の、いまの結線（スター・デルタ）
  const modes = useMemo(() => new Map(session.snap.loads.filter((l) => l.on && l.mode).map((l) => [l.name, MODE_NAMES[l.mode!]])), [session]);
  useEffect(() => {
    onEnergized?.(new Set(session.snap.loads.filter((l) => l.on).map((l) => l.device)));
  }, [session, onEnergized]);
  // タブを閉じたら、図面の上の印を消す
  useEffect(() => () => onEnergized?.(new Set()), [onEnergized]);
  const describe = (text: string, snap: SimSnapshot) => {
    const short = snap.shorts.length ? `（※ この状態では短絡します: ${snap.shorts.join('、')} がつながっています。同時に入ってはいけない電磁接触器が、両方入っています）` : '';
    return `${snap.stable ? text : `${text}（落ち着きません: ${snap.flutter.join('・')} が入り切りを繰り返します）`}${short}`;
  };
  const act = (c: SimControl, action: SimAction) => {
    const r = operate(sim, session, c, action);
    setSession(r.session);
    setLast(describe(r.text, r.session.snap));
    setTrail((t) => [...t, { op: operationText(c, action), snap: r.session.snap }]);
  };
  /** 動きの期待を、はじめから動かして見せる（合わない行があれば、その行まで） */
  const replay = (index: number) => {
    const c = cases?.[index];
    if (!c) return;
    const bad = results[index]?.steps.findIndex((s) => s.failed.length || s.invalid.length || s.unwired.length) ?? -1;
    let s = startSession(sim);
    let text = '';
    const done: { op: string; snap: SimSnapshot }[] = [];
    for (const step of bad >= 0 ? c.steps.slice(0, bad + 1) : c.steps) {
      for (const op of step.do) {
        const parsed = parseOperation(sim, op);
        if ('error' in parsed) continue;
        const r = operate(sim, s, parsed.control, parsed.action);
        s = r.session;
        text = describe(r.text, s.snap);
        done.push({ op, snap: s.snap });
      }
    }
    setSession(s);
    setTrail(done);
    setNaming(undefined);
    setLast(`「${c.name}」を${bad >= 0 ? `、合わない ${bad + 1} 行目まで` : ''}動かしました（${done.map((d) => d.op).join(' → ') || '操作なし'}）。${text}`);
  };
  const save = () => {
    const name = (naming ?? '').trim();
    if (!name || !trail.length || !onExpect) return;
    onExpect([...(cases ?? []), recordExpect(name, startSession(sim).snap, trail)]);
    setNaming(undefined);
  };
  const title = (c: SimControl) => `${c.label}${c.note ? ` ${c.note}` : ''}`;
  const plcOn = session.snap.inputs.filter((x) => x.on).map((x) => x.name);
  // 入っていない安全機器と、押せば入るリセットのボタン（最初の一手が分かるようにする）
  const hints = useMemo(() => safetyHints(sim, session), [sim, session]);

  if (!rows.length && !quiet.length && !inputs.length) return <div className="conn-list logic-list muted small">電線をつないだ負荷（コイル・表示灯・電磁弁・モーターなど）がありません</div>;
  return (
    <div className="conn-list logic-list">
      {errors > 0 && (
        <div className="logic-list__caveat small">
          配線チェックにエラーが {errors} 件あります。ここは接点のつながりだけを見るので、極性・電圧・短絡などの誤りは出ません。先に「配線チェック」のエラーを直してから、動きを確かめます。
        </div>
      )}
      {sim.controls.length > 0 && (
        <div className="sim">
          <div className="sim__head">
            <span className="sim__title">動かして確かめる</span>
            <span className="muted small">押しボタン・スイッチ・出力を操作すると、電圧がかかるものに ● が付き、図面の上でも光ります（自己保持・インタロックを含めて求めます）</span>
            <button type="button" className="sim__reset" onClick={reset}>
              はじめに戻す
            </button>
          </div>
          <div className="sim__controls">
            {sim.controls.map((c) => {
              const on = session.on.has(c.id);
              if (c.kind === 'momentary')
                return (
                  <span key={c.id} className="sim__pair">
                    <button type="button" className="sim__chip" title={`${c.label} を押して離す`} onClick={() => act(c, 'tap')}>
                      {title(c)}
                    </button>
                    <button type="button" className={`sim__chip sim__hold${on ? ' is-on' : ''}`} title={on ? `${c.label} を離す` : `${c.label} を押したままにする`} onClick={() => act(c, on ? 'off' : 'on')}>
                      {on ? '押したまま' : '保持'}
                    </button>
                  </span>
                );
              if (c.kind === 'timer')
                return (
                  <button key={c.id} type="button" className="sim__chip" title={`${c.label} の設定時間がたったことにする`} onClick={() => act(c, 'elapse')}>
                    {title(c)}: 時間がたつ
                  </button>
                );
              if (c.kind === 'selector')
                return (
                  <label key={c.id} className="sim__chip sim__select">
                    {title(c)}
                    <select value={session.positions.get(c.device) ?? c.home ?? c.positions![0]} onChange={(e) => act(c, { position: e.target.value })}>
                      {c.positions!.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              return (
                <button key={c.id} type="button" className={`sim__chip${on ? ' is-on' : ''}`} aria-pressed={on} title={`${c.label} ${on ? c.offText : c.onText}`} onClick={() => act(c, on ? 'off' : 'on')}>
                  {title(c)}
                  {on ? `: ${c.onLabel}` : ''}
                </button>
              );
            })}
          </div>
          {hints.length > 0 && (
            <div className="sim__hint small">
              {hints.map((h) => (
                <span key={h.device}>
                  {h.text}{' '}
                  {h.resets.slice(0, 1).map((c) => (
                    <button key={c.id} type="button" className="sim__chip" onClick={() => act(c, 'tap')}>
                      {c.label} を押す
                    </button>
                  ))}
                </span>
              ))}
            </div>
          )}
          {(last || plcOn.length > 0) && (
            <div className="sim__last small">
              {last}
              {plcOn.length > 0 && <span className="muted">{last ? '　' : ''}PLC の入力で ON: {plcOn.join('、')}</span>}
            </div>
          )}
          {onExpect && trail.length > 0 && (
            <div className="sim__keep small">
              <span className="muted">ここまでの操作: {trail.map((t) => t.op).join(' → ')}</span>
              {naming === undefined ? (
                <button
                  type="button"
                  className="sim__chip"
                  title="この操作と、いまの結果（電圧がかかるもの・かからないもの）を、動きの期待として図面に残します。このあと配線を変えて動きが変わると、配線チェックがエラーで知らせます"
                  onClick={() => setNaming(`${trail.map((t) => t.op).join(' → ')} の動き`)}
                >
                  この動きでよい → 動きの期待に残す
                </button>
              ) : (
                <form
                  className="sim__keep-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    save();
                  }}
                >
                  <input autoFocus aria-label="動きの期待の名前" value={naming} placeholder="名前（例: 運転と停止）" onChange={(e) => setNaming(e.target.value)} />
                  <button type="submit" className="sim__chip is-on" disabled={!naming.trim()}>
                    残す
                  </button>
                  <button type="button" className="sim__chip" onClick={() => setNaming(undefined)}>
                    やめる
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      )}
      {(cases?.length ?? 0) > 0 && (
        <div className="expects">
          <div className="expects__head">
            <span className="sim__title">動きの期待</span>
            <span className="muted small">
              図面に書いた「この操作をしたら、こうなる」。配線を変えるたびに、同じ操作をして確かめます（{results.filter((r) => r.ok).length} / {results.length} 件が書いたとおり）
            </span>
          </div>
          {cases!.map((c, i) => {
            const r = results[i];
            const bad = r?.steps.findIndex((s) => s.failed.length || s.invalid.length || s.unwired.length) ?? -1;
            const mark = r?.ok ? '✓' : r?.unwired ? '…' : '✗';
            const markTitle = r?.ok ? '書いたとおりに動きます' : r?.unwired ? '配線がまだなので、確かめていません' : '合いません';
            return (
              <div key={`${i}:${c.name}`} className={`expects__case${r?.ok ? ' is-ok' : ' is-bad'}`}>
                <span className="expects__mark" title={markTitle}>
                  {mark}
                </span>
                <div className="expects__body">
                  <div className="expects__name">{c.name}</div>
                  {c.steps.map((s, j) => (
                    <div key={j} className={`expects__step${j === bad ? ' is-bad' : bad >= 0 && j > bad ? ' is-skipped' : ''}`}>
                      <code>{stepText(s)}</code>
                      {j === bad && (
                        <div className="expects__why">
                          {r.unwired ? `まだ確かめられません: ${[...new Set(r.steps.flatMap((x) => x.unwired))].join('・')} に、まだ電線がつながっていません` : [...r.steps[j].invalid, ...r.steps[j].failed].join('。')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <span className="expects__buttons">
                  <button type="button" className="sim__chip" title="はじめに戻して、この操作を順に行います（図面の上でも光ります）" onClick={() => replay(i)}>
                    動かす
                  </button>
                  {onExpect && (
                    <button
                      type="button"
                      className="sim__chip"
                      title="この動きの期待を図面から消します（Ctrl+Z で元に戻せます）"
                      onClick={() => {
                        const next = cases!.filter((_, k) => k !== i);
                        onExpect(next.length ? next : undefined);
                      }}
                    >
                      消す
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <table className="conn-table">
        <thead>
          <tr>
            <th className="sim__col" title="動かして確かめる: いま電圧がかかっているもの" />
            <th>機器</th>
            <th>名称・コメント</th>
            <th>電圧がかかる条件（接点・出力の組み合わせ）</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ l, name, what }) => (
            <tr key={`${l.device}:${l.part ?? ''}:${l.terminals.join(',')}`} onClick={() => onJump(l.device)} className={l.kind === 'always' || l.kind === 'never' ? 'is-fixed' : undefined}>
              <td className={`sim__lamp${lit.get(name) ? ' is-on' : ''}`}>{l.actuator ? (lit.get(name) ? '●' : '○') : ''}</td>
              <td className="conn-table__no">
                {name}
                {modes.has(name) && <span className="sim__mode">{modes.get(name)}</span>}
              </td>
              <td className="muted">{what}</td>
              <td className="logic-list__when">
                {l.text}
                {l.via.slice(0, 4).map((v) => (
                  <div key={v.device} className="logic-list__via">
                    └ {v.device} が動く条件: {v.text}
                  </div>
                ))}
              </td>
            </tr>
          ))}
          {inputs.map((x) => (
            <tr key={`in:${x.device}:${x.label}`} onClick={() => onJump(x.device)} className={x.kind === 'always' || x.kind === 'never' ? 'is-fixed' : undefined}>
              <td />
              <td className="conn-table__no">{x.device}</td>
              <td className="muted">{x.label}</td>
              <td className="logic-list__when">{x.text}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {quiet.length > 0 && <div className="muted small logic-list__quiet">常時（電源装置・PLC・センサーなどの電源）: {quiet.join('、')}</div>}
      <div className="muted small logic-list__note">
        (a) は a 接点（その機器が動作したとき・押したときに閉じる）、(b) は b 接点（動作していない間・押していない間は閉じている）、(出力) は PLC・センサーの出力が ON
        のとき。意図した動きと合っているかを確かめます（例: 運転表示灯の条件に、接触器の (a) が入っているか。安全入力の 2 チャンネルは、非常停止の b 接点を 1 つずつ通っているか。上のボタンで、運転を押して離しても入ったままか、停止・非常停止で切れるか）。タイマーの時間（「時間がたつ」で進めます）、PLC のプログラム（出力は自分で ON / OFF します）、機械的な連動は見ていません。
      </div>
    </div>
  );
}
