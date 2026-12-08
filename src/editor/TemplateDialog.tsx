import { useEffect, useState } from 'react';
import { circuitTemplates, type CircuitTemplateCategory } from '../templates';

/** 分類の表示名（並べる順） */
export const TEMPLATE_CATEGORY: Record<CircuitTemplateCategory, string> = {
  power: '電源',
  motor: 'モーター',
  control: '操作回路',
  plc: 'PLC',
  safety: '安全',
  air: 'エア',
};

interface Props {
  /** テンプレートを入れる。入れた結果の知らせ（「〜を入れました。…」）を返す */
  onPick: (id: string) => string | undefined;
  onClose: () => void;
}

/**
 * 回路テンプレートの一覧。押すと、表示中のシートの空いている場所に入れる。
 * 入れても窓は閉じない（「受電」→「直入れ始動」のように続けて入れるため）。入れた回数と、最後の知らせを窓の中に出す
 */
export function TemplateDialog({ onPick, onClose }: Props) {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [last, setLast] = useState<string>();
  const pick = (id: string) => {
    const message = onPick(id);
    if (message === undefined) return;
    setCounts((c) => ({ ...c, [id]: (c[id] ?? 0) + 1 }));
    setLast(message);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const groups = (Object.keys(TEMPLATE_CATEGORY) as CircuitTemplateCategory[])
    .map((c) => ({ c, list: circuitTemplates.filter((t) => t.category === c) }))
    .filter((g) => g.list.length);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal template-dialog" role="dialog" aria-label="回路テンプレートを入れる" onClick={(e) => e.stopPropagation()}>
        <div className="io-dialog__head">
          <h2>回路テンプレートを入れる</h2>
          <button type="button" className="io-dialog__close" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        <p className="muted small">
          押すと、表示中のシートの空いている場所に入ります。この窓は開いたままなので、「受電」→「直入れ始動」のように続けて押せます（回路どうしは、同じ名前のリンク R1・P24 などでつながります）。入れ終えたら「閉じる」を押します。キャンバスの <kbd>/</kbd> で「正逆」「PLC」などと打っても出ます。
        </p>
        <div className="template-dialog__list">
          {groups.map((g) => (
            <section key={g.c}>
              <h3>{TEMPLATE_CATEGORY[g.c]}</h3>
              {g.list.map((t) => (
                <button key={t.id} type="button" className="template-dialog__item" onClick={() => pick(t.id)}>
                  <span className="template-dialog__name">
                    {t.name}
                    {counts[t.id] ? <span className="template-dialog__done">✓ 入れました{counts[t.id] > 1 ? `（${counts[t.id]} 回）` : ''}</span> : null}
                  </span>
                  <span className="template-dialog__desc">{t.description}</span>
                </button>
              ))}
            </section>
          ))}
        </div>
        <div className="template-dialog__foot">
          <span className="template-dialog__status" role="status">
            {last ?? 'まだ何も入れていません'}
          </span>
          <button type="button" className="primary" onClick={onClose}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
