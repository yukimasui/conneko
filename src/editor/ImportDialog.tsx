import { useEffect, useMemo, useRef, useState } from 'react';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import { readSource, type SourceResult } from '../io/source';
import { checkNote, summarize } from '../lang/check';
import type { Diagnostic } from '../lang/compile';
import type { Diagram } from '../model/diagram';
import { diagnosticsReport, diagramDiff, diffLines, diffText, sortBySeverity, spanRange, type LinkNameOf } from './importText';

/** 窓を開いた入口（見出しと説明を変える） */
export type ImportOrigin = 'file' | 'ai' | 'paste';

interface Props {
  /** 文字の欄に最初に入れる中身（ファイルの中身・貼り付けた文字。AI の返答の貼り付けなら空） */
  initialText: string;
  origin: ImportOrigin;
  /** ファイルから開いたときのファイル名 */
  fileName?: string;
  /** いまの図面（配線言語は、ここから機器の位置・電線の曲がりを引き継ぐ。違いの比較にも使う） */
  diagram: Diagram;
  /** 「図面を置き換える」: 読んだ結果 */
  onReplace: (result: SourceResult) => void;
  /** 「いまの図面に追加する」: 文字（読めなければ、窓に出す文を返す） */
  onAppend: (text: string) => string | null;
  onClose: () => void;
}

const SEVERITY_LABEL = { error: 'エラー', warning: '警告', info: '注意' } as const;
/** リンクの名前（違いの一覧で、リンクを機器に数えず <名前> で書くため） */
const linkNameOf: LinkNameOf = (d) => {
  const label = getDeviceDefinition(d.type)?.netLabel;
  return label ? String(d.params?.[label.param] ?? '').trim() : undefined;
};
const FORMAT_LABEL = { json: '図面 JSON として読みました', cnk: '配線言語として読みました' } as const;

/** 読み込む（例外は内部エラーとして返す） */
function read(text: string, base: Diagram | undefined): { result: SourceResult | null; failure?: string } {
  if (!text.trim()) return { result: null };
  try {
    return { result: readSource(text, { lookup: getDeviceDefinition, defs: deviceDefinitions, base }) };
  } catch (e) {
    return { result: null, failure: (e as Error).message };
  }
}

/**
 * 読み込みの窓。図面 JSON でも配線言語でも、同じ窓・同じ指摘で読む（ファイルを開く・AI の返答・貼り付け）。
 * 入力が止まるたびに読み直し、誤りを行・桁つきで示す。指摘を押すと、その行を選ぶ。
 */
export function ImportDialog({ initialText, origin, fileName, diagram, onReplace, onAppend, onClose }: Props) {
  const [text, setText] = useState(initialText);
  // ファイルは別の図面として開くので、いまの図面から配置を引き継がない（貼り付け・AI の返答は引き継ぐ）
  const base = origin === 'file' ? undefined : diagram;
  const [read1, setRead] = useState<{ text: string; result: SourceResult | null; failure?: string }>(() => ({ text: initialText, ...read(initialText, base) }));
  const [copied, setCopied] = useState<'done' | 'failed' | null>(null);
  const [appendError, setAppendError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  /** 枠の外（背景）でマウスを押したか（文字をドラッグで選んで枠の外で離したときに閉じないようにする） */
  const pressedBackdrop = useRef(false);

  // 入力が止まってから読み直す
  useEffect(() => {
    if (read1.text === text) return;
    const t = window.setTimeout(() => setRead({ text, ...read(text, base) }), 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  useEffect(() => {
    area.current?.focus();
    if (!initialText) return;
    area.current?.setSelectionRange(0, 0);
    area.current?.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** いまの文字を読んだ結果（書き換えた直後に押されたら、その場で読み直す） */
  const current = () => (read1.text === text ? read1 : { text, ...read(text, base) });
  const fresh = read1.text === text;
  const result = read1.result;
  const diagnostics = useMemo(() => sortBySeverity(result?.diagnostics ?? []), [result]);
  const diff = useMemo(() => (result ? diagramDiff(diagram, result.diagram, linkNameOf) : null), [result, diagram]);
  const changes = useMemo(() => (diff ? diffLines(diff) : []), [diff]);
  const count = (s: Diagnostic['severity'], phase?: Diagnostic['phase']) => diagnostics.filter((d) => d.severity === s && (!phase || d.phase === phase)).length;
  const compileErrors = count('error', 'compile');
  const checkErrors = count('error', 'check');
  const canReplace = !!result?.ok && result.diagram.devices.length > 0;

  const jump = (d: Diagnostic) => {
    const el = area.current;
    if (!el || !d.span || !fresh) return;
    const { start, end } = spanRange(text, d.span);
    el.focus();
    el.setSelectionRange(start, end);
    // 選んだ行が見えるよう、行の高さから位置を合わせる
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || 16;
    el.scrollTop = Math.max(0, (d.span.start.line - 4) * lineHeight);
  };

  const replace = () => {
    const now = current();
    setRead(now);
    if (now.result?.ok && now.result.diagram.devices.length) onReplace(now.result);
  };

  const append = () => {
    const err = onAppend(text);
    setAppendError(err);
  };

  const copyReport = async () => {
    if (!result) return;
    const report = diagnosticsReport(result.diagnostics, result.source, fileName ?? '');
    try {
      await navigator.clipboard.writeText(report);
      setCopied('done');
      window.setTimeout(() => setCopied((c) => (c === 'done' ? null : c)), 2000);
    } catch {
      setCopied('failed');
    }
  };

  const close = () => {
    if (origin !== 'file' && text.trim() && text !== initialText && !window.confirm('書き換えた文字は読み込まれていません。破棄して閉じますか？')) return;
    onClose();
  };

  const title = origin === 'file' ? `「${fileName ?? 'ファイル'}」を開く` : origin === 'ai' ? 'AI の返答を貼り付けて読み込む' : '貼り付けた文字を読み込む';
  const lead =
    origin === 'ai'
      ? 'AI が返した図面（配線言語でも図面 JSON でも、``` で囲んだままでも読めます）を下に貼り付けてください。誤りがあれば行番号つきで示します。'
      : '図面 JSON・配線言語のどちらでも読めます。誤りを直してから読み込めます（左の欄で書き直せます）。';

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onMouseUp={(e) => {
        pressedBackdrop.current &&= e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressedBackdrop.current) close();
      }}
    >
      <div
        className="modal import"
        role="dialog"
        aria-label={title}
        onKeyDown={(e) => {
          // Ctrl+Z / Ctrl+Y は、ボタンにフォーカスがあっても裏の図面の取り消しにしない
          if ((e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key)) e.stopPropagation();
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
      >
        <h2>{title}</h2>
        <p className="muted import__lead">{lead}</p>
        <div className="import__body">
          <textarea
            ref={area}
            className="import__text"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setAppendError(null);
              setCopied(null);
            }}
            placeholder={'ここに貼り付け（Ctrl+V）\n\n例:\nELB1 = mitsubishi.nv32-sv.3p\nMC1 = mitsubishi.s-t10\nELB1.2 -- MC1.1/L1'}
            spellCheck={false}
            aria-label="読み込む文字"
          />
          <div className="import__side">
            <div className="import__head">
              {read1.failure ? (
                <div className="lang__summary">読み込みの途中で問題が起きました</div>
              ) : result ? (
                <>
                  <div className="lang__summary">{FORMAT_LABEL[result.format]}</div>
                  <div className="import__summary">
                    <b>{summarize(result.diagnostics)}</b>
                    {checkNote(result) && <span className="muted">。{checkNote(result)}</span>}
                  </div>
                  {result.diagram.devices.length > 0 && diff && (
                    <div className="import__diff">
                      いまの図面との違い: {diffText(diff)}
                      {changes.length > 0 && (
                        <ul className="import__changes" aria-label="増える・なくなる機器と電線">
                          {changes.map((c, i) => (
                            <li key={i} className={c.sign === '+' ? 'is-added' : 'is-removed'}>
                              <span aria-hidden="true">{c.sign === '+' ? '＋' : '−'}</span> {c.text}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="import__summary muted">{text.trim() ? '読んでいます…' : '左の欄に貼り付けると、ここに読んだ結果が出ます'}</div>
              )}
              {read1.failure && <p className="lang__failure">{read1.failure}</p>}
            </div>
            {diagnostics.length > 0 && (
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
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {copied === 'failed' && result && (
              <div className="import__fallback">
                <p className="small muted">クリップボードにコピーできませんでした。下の文を選んでコピーしてください。</p>
                <textarea readOnly value={diagnosticsReport(result.diagnostics, result.source, fileName ?? '')} onFocus={(e) => e.target.select()} />
              </div>
            )}
          </div>
        </div>
        <div className="modal__actions import__actions">
          <span className="lang__note muted">
            {compileErrors
              ? `構文・名前のエラーが ${compileErrors} 件あるため、読み込めません。直すか、「指摘をコピー」で AI に直してもらいます`
              : checkErrors
                ? `電気的なチェックのエラーが ${checkErrors} 件あります（読み込んだあとも右の一覧に出ます）`
                : appendError ?? (!text.trim() ? '左の欄に貼り付けると、読み込むボタンが押せるようになります' : '')}
          </span>
          <button type="button" onClick={copyReport} disabled={!diagnostics.length} title="指摘を行番号つきの文にしてコピーします（AI に貼り戻して直してもらう用）">
            {copied === 'done' ? 'コピーしました' : '指摘をコピー'}
          </button>
          <button type="button" onClick={onClose}>
            キャンセル
          </button>
          <button
            type="button"
            onClick={append}
            disabled={!result?.ok || !result.diagram.devices.length}
            title="いまの図面はそのままにして、読んだ機器と電線を空いている場所に足します（名前がぶつかれば付け替えます）"
          >
            いまの図面に追加する
          </button>
          <div className="import__primary">
            <button type="button" className="primary" onClick={replace} disabled={fresh && !canReplace}>
              図面を置き換える
            </button>
            <small className="muted">
              {result?.format === 'json'
                ? '位置・曲がりは JSON に書いたとおり'
                : origin === 'file'
                  ? '配線言語のファイルは配置を含みません。機器は並べて置きます'
                  : '同じ名前の機器の位置・電線の曲がりは引き継ぎます'}
            </small>
          </div>
        </div>
      </div>
    </div>
  );
}
