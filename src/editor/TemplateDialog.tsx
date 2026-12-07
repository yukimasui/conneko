import { useEffect } from 'react';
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
  onPick: (id: string) => void;
  onClose: () => void;
}

/** 回路テンプレートの一覧。押すと、表示中のシートの空いている場所に入れる */
export function TemplateDialog({ onPick, onClose }: Props) {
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
          押すと、表示中のシートの空いている場所に入ります。回路どうしは同じ名前のリンク（R1・P24 など）でつながるので、「受電」→「DC24V 電源」→「直入れ始動」のように続けて入れます。キャンバスの <kbd>/</kbd> で「正逆」「PLC」などと打っても出ます。
        </p>
        <div className="template-dialog__list">
          {groups.map((g) => (
            <section key={g.c}>
              <h3>{TEMPLATE_CATEGORY[g.c]}</h3>
              {g.list.map((t) => (
                <button key={t.id} type="button" className="template-dialog__item" onClick={() => onPick(t.id)}>
                  <span className="template-dialog__name">{t.name}</span>
                  <span className="template-dialog__desc">{t.description}</span>
                </button>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
