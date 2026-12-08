import type { EditorView } from '@codemirror/view';
import { useEffect, useMemo, useRef, useState } from 'react';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { checkNote, checkSource, summarize, type CheckResult } from '../lang/check';
import { LANGUAGE_GUIDE } from '../lang/guide';
import type { Diagnostic } from '../lang/compile';
import { printDiagram } from '../lang/print';
import type { Diagram } from '../model/diagram';
import { createCnkEditor, replaceDoc, revealSpan, showDiagnostics } from './cnkEditor';
import { diagnosticsReport } from './importText';

interface Props {
  /** いま開いている図面（言語に書かない配置は、ここから引き継ぐ） */
  diagram: Diagram;
  /** 「図面に反映」で、コンパイルした図面を渡す */
  onApply: (diagram: Diagram) => void;
  onClose: () => void;
}

const SEVERITY_LABEL = { error: 'エラー', warning: '警告', info: '注意' } as const;

/**
 * 配線言語（.cnk）のエディタ。いまの図面を言語のソースにして見せ、書き換えるたびにコンパイルとチェックをして、
 * 指摘を行番号つきで出す。「図面に反映」で図面を入れ替える（機器の位置などの配置は、同じ名前の機器・同じ端子の電線から引き継ぐ）。
 */
export function LangDialog({ diagram, onApply, onClose }: Props) {
  const initial = useMemo(() => printDiagram(diagram, { lookup: getDeviceDefinition }), [diagram]);
  const [text, setText] = useState(initial);
  /** コンパイルの結果と、そのときのソース（書き換えた直後は、いまのソースとずれている） */
  const [compiled, setCompiled] = useState<{ source: string; result: CheckResult | null; failure?: string } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  /** 枠の外（背景）でマウスを押したか。文字をドラッグで選んで枠の外で離したときに閉じないようにする */
  const pressedBackdrop = useRef(false);

  const run = (source: string) => {
    try {
      return { source, result: checkSource(source, { lookup: getDeviceDefinition, defs: deviceDefinitions, base: diagram }) };
    } catch (e) {
      // コンパイラの不具合で落ちても、エディタは使い続けられるようにする
      return { source, result: null, failure: (e as Error).message };
    }
  };

  // エディタ（CodeMirror）を作る。ソースはエディタが持ち、変わるたびに text に写す
  useEffect(() => {
    if (!host.current) return;
    const v = createCnkEditor(host.current, { doc: initial, lookup: getDeviceDefinition, defs: deviceDefinitions, onChange: setText });
    view.current = v;
    v.focus();
    return () => {
      v.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 入力が止まってからコンパイルする
  useEffect(() => {
    const timer = window.setTimeout(() => setCompiled(run(text)), compiled ? 250 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, diagram]);

  const result = compiled?.result ?? null;
  /** いまのソースをコンパイルし終えている */
  const fresh = compiled?.source === text;

  const close = () => {
    if (text !== initial && !window.confirm('書き換えたソースは図面に反映されていません。破棄して閉じますか？')) return;
    onClose();
  };

  const apply = () => {
    // 書き換えた直後（コンパイル待ち）に押しても、いまのソースをコンパイルしたものを反映する
    const now = fresh && compiled ? compiled : run(text);
    setCompiled(now);
    if (now.result?.ok) onApply(now.result.diagram);
  };

  // 指摘をエディタの下線・行の印にする（コンパイルしたソースが、いまのソースと同じときだけ。ずれた位置に出さない）
  useEffect(() => {
    if (view.current && fresh) showDiagnostics(view.current, compiled?.result?.diagnostics ?? []);
  }, [compiled, fresh]);

  const jump = (d: Diagnostic) => {
    if (view.current && d.span) revealSpan(view.current, d.span);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      view.current?.dispatch({ selection: { anchor: 0, head: view.current.state.doc.length } });
      view.current?.focus();
    }
  };

  const diagnostics = result?.diagnostics ?? [];

  /** 指摘をコピー（読み込みの窓と同じ形。AI に貼り戻して直してもらう用） */
  const [reportCopied, setReportCopied] = useState(false);
  const copyReport = async () => {
    if (!result || !fresh) return;
    try {
      await navigator.clipboard.writeText(diagnosticsReport(diagnostics, compiled!.source));
      setReportCopied(true);
      window.setTimeout(() => setReportCopied(false), 2000);
    } catch {
      setReportCopied(false);
    }
  };
  const compileErrors = diagnostics.filter((d) => d.phase === 'compile' && d.severity === 'error').length;

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onMouseUp={(e) => {
        // 背景で押して、背景で離したときだけ閉じる
        pressedBackdrop.current &&= e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressedBackdrop.current) close();
      }}
    >
      <div
        className="modal lang"
        onKeyDown={(e) => {
          // Ctrl+Z / Ctrl+Y は、ダイアログのボタンにフォーカスがあっても裏の図面の取り消しにしない（エディタの中ではエディタの取り消し）
          if ((e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key)) e.stopPropagation();
          // Esc で閉じる（入力候補が出ているときは、エディタが先に候補を閉じて preventDefault する）
          if (e.key === 'Escape' && !e.defaultPrevented) close();
        }}
      >
        <h2>配線言語</h2>
        <p className="muted">
          いまの図面を、機器と電線を文字で書いた形にしたものです。書き換えるとその場でコンパイルし、誤りを行番号つきで示します。
          機器の位置などの配置は書きません（「図面に反映」で、同じ名前の機器・同じ端子の電線の配置を引き継ぎます）。
        </p>
        <div className="lang__body">
          <div className="lang__editor" ref={host} />
          <div className="lang__side">
            <div className="lang__summary">{compiled?.failure ? 'コンパイラの内部エラー' : result ? summarize(diagnostics) : 'コンパイル中…'}</div>
            {result && checkNote(result) && <div className="import__summary muted">{checkNote(result)}</div>}
            {compiled?.failure && <p className="lang__failure">コンパイルの途中で問題が起きました（{compiled.failure}）。ソースを見直すか、「元に戻す」を試してください。</p>}
            <ul className="lang__issues">
              {diagnostics.map((d, i) => (
                <li key={i} className={`is-${d.severity}`}>
                  <button type="button" onClick={() => jump(d)} disabled={!d.span} title={d.span ? 'クリックすると、その行を選びます' : undefined}>
                    <span className="lang__where">
                      {SEVERITY_LABEL[d.severity]}
                      {d.span ? ` ${d.span.start.line}:${d.span.start.col}` : ''}
                    </span>
                    <span className="lang__rule">{d.code}</span>
                    <span className="lang__message">
                      {d.message}
                      {d.estimated ? '（推定を含む）' : ''}
                      {d.related?.length ? `〔関連: ${d.related.map((r) => `${r.span.start.line} 行目`).join('、')}〕` : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <details className="lang__help">
              <summary>書き方（Ctrl+Space で入力候補）</summary>
              <pre>{LANGUAGE_GUIDE}</pre>
            </details>
          </div>
        </div>
        <div className="modal__actions">
          <span className="lang__note muted">
            {compileErrors ? `構文・名前のエラーが ${compileErrors} 件あるため、図面に反映できません` : text === initial ? '' : '変更があります'}
          </span>
          <button type="button" onClick={copyReport} disabled={!diagnostics.length || !fresh} title="指摘を行番号つきの文にしてコピーします（AI に貼り戻して直してもらう用）">
            {reportCopied ? 'コピーしました' : '指摘をコピー'}
          </button>
          <button type="button" onClick={copy} title="ソースをクリップボードにコピーします">ソースをコピー</button>
          <button type="button" onClick={() => view.current && replaceDoc(view.current, initial)} disabled={text === initial} title="いまの図面から作ったソースに戻します">元に戻す</button>
          <button type="button" onClick={close}>閉じる</button>
          <button type="button" className="primary" onClick={apply} disabled={fresh && (!result?.ok || !!compileErrors)}>
            図面に反映
          </button>
        </div>
      </div>
    </div>
  );
}
