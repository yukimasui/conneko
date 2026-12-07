import { useEffect, useMemo, useRef, useState } from 'react';
import { getDeviceDefinition } from '../devices/registry';
import type { Diagram } from '../model/diagram';
import { DeviceThumb } from './DeviceThumb';
import { findInDiagram, type FindHit } from './findInDiagram';

interface Props {
  /** 窓を出す画面上の位置（px。左上） */
  x: number;
  y: number;
  diagram: Diagram;
  /** いま表示しているシート（ほかのシートの行に印を付ける） */
  sheet: string;
  onPick: (hit: FindHit) => void;
  onClose: () => void;
}

/**
 * 図面の中を探す（Ctrl+F）: 機器（機器名・コメント・機種）と電線（線番）を打って探し、↑↓ で選び Enter でそこへ移る。
 * 見た目はクイック追加の窓と同じ
 */
export function FindPopup({ x, y, diagram, sheet, onPick, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const hits = useMemo(() => findInDiagram(diagram, query, getDeviceDefinition), [diagram, query]);
  const typeOf = useMemo(() => new Map(diagram.devices.map((d) => [d.id, d.type])), [diagram]);

  useEffect(() => {
    inputRef.current?.focus();
    // キャンバスはマウスのイベントを止めるため、取り込み（capture）で外側のクリックを拾う
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [onClose]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const n = hits.length;
    if (e.key === 'ArrowDown') setActive((i) => (n ? (i + 1) % n : 0));
    else if (e.key === 'ArrowUp') setActive((i) => (n ? (i - 1 + n) % n : 0));
    else if (e.key === 'Enter') {
      if (hits[active]) onPick(hits[active]);
    } else if (e.key === 'Escape') onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div ref={ref} className="quick-add find-popup" style={{ left: x, top: y }} role="dialog" aria-label="図面の中を探す" onContextMenu={(e) => e.preventDefault()}>
      <input
        ref={inputRef}
        className="quick-add__input"
        type="text"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        placeholder="図面の中を探す（機器名・コメント・機種・線番）"
        aria-label="図面の中を探す"
        spellCheck={false}
        autoComplete="off"
      />
      <div className="quick-add__list" ref={listRef} role="listbox">
        {!query.trim() ? (
          <p className="quick-add__empty">例: K1、運転、MC、101（線番）</p>
        ) : hits.length ? (
          hits.map((h, i) => {
            const def = h.kind === 'device' ? getDeviceDefinition(typeOf.get(h.id) ?? '') : undefined;
            return (
              <div
                key={`${h.kind}:${h.id}`}
                data-index={i}
                role="option"
                aria-selected={i === active}
                className={`quick-add__row${i === active ? ' is-active' : ''}`}
                onMouseMove={() => i !== active && setActive(i)}
                onClick={() => onPick(h)}
              >
                {def ? (
                  <DeviceThumb def={def} className="quick-add__thumb" prefix="find" />
                ) : (
                  <span className="quick-add__thumb quick-add__thumb--extra" aria-hidden="true">
                    ―
                  </span>
                )}
                <span className="quick-add__text">
                  <span className="quick-add__name">
                    {h.title}
                    {h.sheet !== sheet && <span className="quick-add__mark">{h.sheetName}</span>}
                  </span>
                  <span className="quick-add__sub">{h.detail}</span>
                </span>
              </div>
            );
          })
        ) : (
          <p className="quick-add__empty">見つかりませんでした</p>
        )}
      </div>
      <div className="quick-add__foot">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> 選ぶ
        </span>
        <span>
          <kbd>Enter</kbd> そこへ移る
        </span>
        <span>
          <kbd>Esc</kbd> 閉じる
        </span>
      </div>
    </div>
  );
}
