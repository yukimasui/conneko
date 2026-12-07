import { useMemo, useState } from 'react';
import type { CheckIssue } from '../check/checkDiagram';
import { buildAiPrompt, buildAiPromptCnk } from '../io/aiPrompt';
import { DEFAULT_TASK } from '../io/prompt';
import type { Diagram } from '../model/diagram';
import { approxChars } from './importText';

interface Props {
  diagram: Diagram;
  issues: CheckIssue[];
  /** 手順 3 の「AI の返答を貼り付け…」 */
  onPasteReply: () => void;
  onClose: () => void;
}

/** すぐ選べる依頼の例 */
const EXAMPLES: { label: string; when: string; task: string }[] = [
  { label: '未配線の機器を配線する', when: '機器は置いたが、電線をまだ引いていないとき', task: DEFAULT_TASK },
  {
    label: 'チェックの指摘を直す',
    when: '右下の配線チェックに、エラー・警告が出ているとき',
    task: '図面のチェックの指摘（エラー・警告）を、電気的に正しくなるように直してください。直せないものは、理由をコメント（//）で書いてください。',
  },
  {
    label: '線番を付け直す',
    when: '線番が抜けている・ばらばらのとき（つながりは変えません）',
    task: '電線の線番を付け直してください。同じ線（電気的につながっている電線）には同じ線番を付け、ほかと重ならないようにしてください。',
  },
  {
    label: '足りない機器を足す',
    when: '保護の遮断器・端子台などを、AI に選んで足してほしいとき（機器の一覧も付けます）',
    task: '回路として足りない機器（保護の遮断器・端子台など）があれば足して配線してください。足した機器には、何のためかコメントを付けてください。',
  },
];

/**
 * 「AI に頼む」: 頼むこと・書き方を選んで、図面と指示文をコピーする。コピーできたら、次の手順（貼り付け → 返答を読み込む）を見せる
 */
export function AiDialog({ diagram, issues, onPasteReply, onClose }: Props) {
  const [task, setTask] = useState(DEFAULT_TASK);
  const [notation, setNotation] = useState<'cnk' | 'json'>('cnk');
  const [catalog, setCatalog] = useState(false);
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const prompt = useMemo(
    () => (notation === 'cnk' ? buildAiPromptCnk(diagram, issues, { task, catalog }) : buildAiPrompt(diagram, issues, { task })),
    [notation, diagram, issues, task, catalog],
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setState('copied');
    } catch {
      setState('failed');
    }
  };

  /** 選び直したら、手順の表示を消す（コピーし直してもらう） */
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setState('idle');
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal ai-dialog"
        role="dialog"
        aria-label="AI に頼む"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && /^[zy]$/i.test(e.key)) e.stopPropagation();
          if (e.key === 'Escape') onClose();
        }}
      >
        <div className="io-dialog__head">
          <h2>AI に頼む</h2>
          <button type="button" className="io-dialog__close" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        <p className="muted small">いまの図面と頼むことを 1 つの文にしてコピーします。ChatGPT や Claude に貼り付け、返ってきた答えをこのアプリで読み込みます。</p>
        <label className="ai-dialog__label" htmlFor="ai-task">
          頼むこと
        </label>
        <textarea id="ai-task" className="ai-dialog__task" value={task} onChange={(e) => change(setTask)(e.target.value)} rows={3} />
        <div className="ai-dialog__examples">
          {EXAMPLES.map((x) => (
            <button
              key={x.label}
              type="button"
              className={`chip${task === x.task ? ' is-active' : ''}`}
              title={x.when}
              onClick={() => {
                change(setTask)(x.task);
                // 機器を足してもらう頼みは、機器の一覧がないと AI が型式を書けない
                if (x.label === '足りない機器を足す') setCatalog(true);
              }}
            >
              {x.label}
            </button>
          ))}
        </div>
        <p className="muted small ai-dialog__when">{EXAMPLES.find((x) => x.task === task)?.when ?? '上の欄に、頼みたいことを自分の言葉で書けます'}</p>
        <fieldset className="ai-dialog__options">
          <legend>書き方</legend>
          <label>
            <input type="radio" name="ai-notation" checked={notation === 'cnk'} onChange={() => change(setNotation)('cnk')} /> 配線言語（短い・おすすめ）
          </label>
          <label>
            <input type="radio" name="ai-notation" checked={notation === 'json'} onChange={() => change(setNotation)('json')} /> 図面 JSON
          </label>
          <label className={notation === 'cnk' ? '' : 'is-disabled'}>
            <input type="checkbox" checked={catalog} disabled={notation !== 'cnk'} onChange={(e) => change(setCatalog)(e.target.checked)} /> 機器の一覧も付ける（AI に機器を足してもらうとき）
          </label>
        </fieldset>
        <div className="modal__actions ai-dialog__actions">
          <span className="lang__note muted">{approxChars(prompt.length)}</span>
          <button type="button" onClick={onClose}>
            閉じる
          </button>
          <button type="button" className="primary" onClick={copy}>
            {state === 'copied' ? 'もう一度コピー' : 'コピー'}
          </button>
        </div>
        {state === 'copied' && (
          <ol className="ai-dialog__steps" aria-label="次の手順">
            <li>コピーしました。ChatGPT や Claude に貼り付ける</li>
            <li>返ってきた答えをコピーする</li>
            <li>
              <button type="button" className="primary" onClick={onPasteReply}>
                AI の返答を貼り付け…
              </button>
            </li>
          </ol>
        )}
        {state === 'failed' && (
          <div className="ai-dialog__fallback">
            <p className="small muted">クリップボードにコピーできなかったため、下の文を選んでコピーしてください。</p>
            <textarea readOnly value={prompt} onFocus={(e) => e.target.select()} />
          </div>
        )}
      </div>
    </div>
  );
}
