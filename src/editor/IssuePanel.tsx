import { useState } from 'react';
import type { CheckIssue, Severity } from '../check/checkDiagram';
import type { Diagram, ExpectCase } from '../model/diagram';
import { ConnectionList } from './ConnectionList';
import { LogicList } from './LogicList';

const SEVERITY_NAMES: Record<Severity, string> = { error: 'エラー', warning: '警告', info: '情報' };

type Tab = 'issues' | 'connections' | 'logic';

interface Props {
  issues: CheckIssue[];
  diagram: Diagram;
  /** 位置を除いた図面の内容のキー（動きの確認を、機器の移動や選択でやり直さないため） */
  topoKey: string;
  /** 「動きの確認」で動かしているときに、電圧がかかっている機器を知らせる */
  onEnergized: (devices: Set<string>) => void;
  onSelect: (issue: CheckIssue) => void;
  onSelectWire: (id: string) => void;
  onJump: (deviceId: string) => void;
  /** 電線の属性を変えれば直る指摘を、その場で直す（1 件、またはまとめて） */
  onFix: (issues: CheckIssue[]) => void;
  /** 動きの期待（図面の settings.expect）を書き換える */
  onExpect: (next: ExpectCase[] | undefined) => void;
}

/** 画面下のパネル（配線チェックの結果、接続リスト、動きの確認） */
export function IssuePanel({ issues, diagram, topoKey, onEnergized, onSelect, onSelectWire, onJump, onFix, onExpect }: Props) {
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState<Tab>('issues');
  const count = (s: Severity) => issues.filter((i) => i.severity === s).length;
  const fixable = issues.filter((i) => i.fix);
  // 動きの期待: 件数と、合わない（書き方の誤りを含む）期待の件数
  const expects = diagram.settings?.expect?.length ?? 0;
  const expectsBad = new Set(issues.filter((i) => i.expect).map((i) => i.expect!.case)).size;
  /** 合わないのではなく、配線がまだで確かめていないだけの期待 */
  const expectsUnwired = new Set(issues.filter((i) => i.expect && i.rule === 'expect-unwired').map((i) => i.expect!.case)).size;
  const show = (t: Tab) => {
    if (open && tab === t) setOpen(false);
    else {
      setTab(t);
      setOpen(true);
    }
  };

  return (
    <section className={`issues${open ? ' is-open' : ''}`}>
      <div className="issues__header">
        <button type="button" className={`issues__tab${tab === 'issues' && open ? ' is-active' : ''}`} onClick={() => show('issues')}>
          <span className="panel-title">配線チェック</span>
          {issues.length === 0 ? (
            <span className="badge badge--ok">問題なし</span>
          ) : (
            (['error', 'warning', 'info'] as Severity[]).map((s) =>
              count(s) ? (
                <span key={s} className={`badge badge--${s}`}>
                  {SEVERITY_NAMES[s]} {count(s)}
                </span>
              ) : null,
            )
          )}
        </button>
        <button type="button" className={`issues__tab${tab === 'connections' && open ? ' is-active' : ''}`} onClick={() => show('connections')}>
          <span className="panel-title">接続リスト</span>
          <span className="badge">{diagram.wires.length}</span>
        </button>
        <button
          type="button"
          className={`issues__tab${tab === 'logic' && open ? ' is-active' : ''}`}
          title="コイル・表示灯・電磁弁・モーターごとに、どの接点・出力が閉じたときに電圧がかかるかを並べます（意図した動きかどうかを読んで確かめる）"
          onClick={() => show('logic')}
        >
          <span className="panel-title">動きの確認</span>
          {expects > 0 && (
            <span className={`badge ${expectsBad ? 'badge--error' : 'badge--ok'}`} title="図面に書いた動きの期待（この操作をしたら、こうなる）">
              {expectsBad ? (expectsUnwired === expectsBad ? `期待 ${expectsBad} / ${expects} 件は配線がまだ` : `期待 ${expectsBad} / ${expects} 件が合わない`) : `期待 ${expects} 件 OK`}
            </span>
          )}
        </button>
        {fixable.length > 1 && (
          <button
            type="button"
            className="issue__fix issues__fix-all"
            title="電線の色・太さを変えれば直る指摘を、まとめて直します（接地は緑/黄、直流の制御回路は青、保護機器の定格に足りない太さは太く。Ctrl+Z で元に戻せます）"
            onClick={() => onFix(fixable)}
          >
            色・太さをまとめて直す（{fixable.length} 件）
          </button>
        )}
        <button type="button" className="issues__toggle" onClick={() => setOpen(!open)} aria-label={open ? '閉じる' : '開く'}>
          {open ? '▾' : '▴'}
        </button>
      </div>
      {open && tab === 'issues' && issues.length > 0 && (
        <ul className="issues__list">
          {issues.map((i) => (
            <li key={i.key} className={i.fix ? 'has-fix' : undefined}>
              <button type="button" className={`issue sev-${i.severity}`} onClick={() => onSelect(i)}>
                <span className="issue__sev">{SEVERITY_NAMES[i.severity]}</span>
                <span>{i.message}</span>
                {i.estimated && (
                  <span className="issue__est" title="この指摘に関わる機器のデータに、メーカーの資料で確認できなかった推定の値が含まれます">
                    推定を含む
                  </span>
                )}
              </button>
              {i.fix && (
                <button type="button" className="issue__fix" title={`この指摘の電線 ${i.wires.length} 本を直します（Ctrl+Z で元に戻せます）`} onClick={() => onFix([i])}>
                  直す: {i.fix.label}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {open && tab === 'connections' && <ConnectionList diagram={diagram} onSelectWire={onSelectWire} onJump={onJump} />}
      {open && tab === 'logic' && <LogicList diagram={diagram} topoKey={topoKey} errors={issues.filter((i) => i.severity === 'error' && !i.expect).length} onJump={onJump} onEnergized={onEnergized} onExpect={onExpect} />}
    </section>
  );
}
