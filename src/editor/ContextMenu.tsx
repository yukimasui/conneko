import { useEffect, useRef, useState } from 'react';

export interface MenuItem {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
  /** 右に出す補足（ショートカットなど） */
  hint?: string;
  /** サブメニュー */
  children?: MenuItem[];
  /** この項目の前に区切り線を入れる */
  separator?: boolean;
  /** チェックの付く項目（表示の切り替えなど）。true / false で印を出す。undefined なら印の欄を作らない */
  checked?: boolean;
}

/** チェックの付く項目なら、左に印の欄を出す */
function Check({ item, show }: { item: MenuItem; show: boolean }) {
  if (!show) return null;
  return (
    <span className="context-menu__check" aria-hidden="true">
      {item.checked ? '✓' : ''}
    </span>
  );
}

/**
 * 右クリックメニュー・上のバーのドロップダウン。画面外にはみ出さないよう位置を調整し、外側のクリックや Esc で閉じる。
 * ↑↓ で項目を移り、Enter で選ぶ（→ でサブメニューを開く）。focus を指定すると、開いたときに先頭の項目を選んでおく
 */
export function ContextMenu({ x, y, items, onClose, focus }: { x: number; y: number; items: MenuItem[]; onClose: () => void; focus?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({ x: Math.min(x, window.innerWidth - r.width - 8), y: Math.min(y, window.innerHeight - r.height - 8) });
    }
    // キャンバスはマウスのイベントを止めるため、取り込み（capture）で外側のクリックを拾う
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return onClose();
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      // 開いているメニュー（サブメニューにフォーカスがあればサブメニュー）の中で項目を移る
      const root = ref.current;
      if (!root) return;
      const cur = document.activeElement as HTMLElement | null;
      const scope = (cur && root.contains(cur) ? cur.closest('.context-menu') : root) as HTMLElement;
      const list = [...scope.querySelectorAll<HTMLButtonElement>(':scope > .context-menu__row > .context-menu__item:not(:disabled), :scope > .context-menu__item:not(:disabled)')];
      if (!list.length) return;
      e.preventDefault();
      const i = list.indexOf(cur as HTMLButtonElement);
      const next = e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
      list[i < 0 ? 0 : next].focus();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('wheel', onClose, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('wheel', onClose, true);
      window.removeEventListener('keydown', key);
    };
  }, [x, y, onClose]);

  useEffect(() => {
    if (focus) ref.current?.querySelector<HTMLButtonElement>('.context-menu__item:not(:disabled)')?.focus();
  }, [focus]);

  const checks = items.some((i) => i.checked !== undefined);

  return (
    <div ref={ref} className="context-menu" role="menu" style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      {items.map((item, i) => (
        <div key={i} className="context-menu__row" onMouseEnter={() => setOpen(item.children ? i : null)}>
          {item.separator && <div className="context-menu__sep" />}
          <button
            type="button"
            className={`context-menu__item${item.danger ? ' is-danger' : ''}`}
            role={item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={item.checked}
            disabled={item.disabled}
            onClick={() => {
              if (item.children) return setOpen(i);
              item.onClick?.();
              onClose();
            }}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' || !item.children) return;
              e.preventDefault();
              setOpen(i);
              // サブメニューが描かれてから、その先頭の項目へ移る
              const row = e.currentTarget.parentElement;
              window.setTimeout(() => row?.querySelector<HTMLButtonElement>('.context-menu--sub .context-menu__item:not(:disabled)')?.focus(), 0);
            }}
          >
            <Check item={item} show={checks} />
            <span className="context-menu__label">{item.label}</span>
            {item.hint && <span className="context-menu__hint">{item.hint}</span>}
            {item.children && <span className="context-menu__hint">▸</span>}
          </button>
          {item.children && open === i && (
            <div className="context-menu context-menu--sub" role="menu">
              {item.children.map((c, j) => (
                <button
                  key={j}
                  type="button"
                  className="context-menu__item"
                  role={c.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                  aria-checked={c.checked}
                  disabled={c.disabled}
                  onClick={() => {
                    c.onClick?.();
                    onClose();
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowLeft') return;
                    e.preventDefault();
                    setOpen(null);
                    ref.current?.querySelectorAll<HTMLButtonElement>(':scope > .context-menu__row > .context-menu__item')[i]?.focus();
                  }}
                >
                  <Check item={c} show={item.children!.some((x) => x.checked !== undefined)} />
                  <span className="context-menu__label">{c.label}</span>
                  {c.hint && <span className="context-menu__hint">{c.hint}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
