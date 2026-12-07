import { useMemo } from 'react';
import { loadName, logicReport, type LoadLogic } from '../check/logic';
import { buildModel } from '../check/model';
import { getDeviceDefinition } from '../devices/registry';
import type { Diagram } from '../model/diagram';

/**
 * 動きの確認（動きの読み返し）: コイル・表示灯・電磁弁・モーターごとに、どの接点・出力が閉じたときに電圧がかかるかを並べる。
 * 配線チェックは「意図した動きかどうか」を見ないので、書いた人がここで読んで確かめる（コマンドの `logic` と同じ内容）。
 */
export function LogicList({ diagram, errors = 0, onJump }: { diagram: Diagram; /** 配線チェックのエラーの件数 */ errors?: number; onJump: (deviceId: string) => void }) {
  const { rows, quiet, inputs } = useMemo(() => {
    const m = buildModel(diagram, getDeviceDefinition, () => {});
    const report = logicReport(m);
    const all = report.loads;
    const rank = (l: LoadLogic) => (l.kind === 'never' ? 3 : l.kind === 'always' ? 2 : l.actuator ? 0 : 1);
    const shown = all
      .filter((l) => l.kind !== 'always' || l.actuator)
      .sort((a, b) => rank(a) - rank(b) || a.device.localeCompare(b.device, 'ja', { numeric: true }))
      .map((l) => {
        const info = m.devices.get(l.device);
        return { l, name: loadName(l), what: info?.device.note || info?.def.name || '' };
      });
    return { rows: shown, quiet: [...new Set(all.filter((l) => l.kind === 'always' && !l.actuator).map((l) => l.device))], inputs: report.inputs };
  }, [diagram]);

  if (!rows.length && !quiet.length && !inputs.length) return <div className="conn-list logic-list muted small">電線をつないだ負荷（コイル・表示灯・電磁弁・モーターなど）がありません</div>;
  return (
    <div className="conn-list logic-list">
      {errors > 0 && (
        <div className="logic-list__caveat small">
          配線チェックにエラーが {errors} 件あります。ここは接点のつながりだけを見るので、極性・電圧・短絡などの誤りは出ません。先に「配線チェック」のエラーを直してから、動きを確かめます。
        </div>
      )}
      <table className="conn-table">
        <thead>
          <tr>
            <th>機器</th>
            <th>名称・コメント</th>
            <th>電圧がかかる条件（接点・出力の組み合わせ）</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ l, name, what }) => (
            <tr key={`${l.device}:${l.part ?? ''}:${l.terminals.join(',')}`} onClick={() => onJump(l.device)} className={l.kind === 'always' || l.kind === 'never' ? 'is-fixed' : undefined}>
              <td className="conn-table__no">{name}</td>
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
        のとき。意図した動きと合っているかを確かめます（例: 運転表示灯の条件に、接触器の (a) が入っているか。安全入力の 2 チャンネルは、非常停止の b 接点を 1 つずつ通っているか）。タイマーの時間、PLC のプログラム、機械的な連動は見ていません。
      </div>
    </div>
  );
}
