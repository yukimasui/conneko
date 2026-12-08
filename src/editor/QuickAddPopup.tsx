import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { deviceFamilies, variantLabel, type DeviceFamily } from '../devices/families';
import type { ParamValues } from '../devices/types';
import { DeviceThumb } from './DeviceThumb';
import { hiddenGuide } from './paletteSearch';
import { groupRows, placeDefault, quickAddRows, ratingOf, variantRows, type QuickExtra, type QuickRow } from './quickAdd';

interface Props {
  /** 窓を出す画面上の位置（px） */
  x: number;
  y: number;
  /** 置く位置（キャンバスの座標。機器の中心をここに合わせる） */
  at: { x: number; y: number };
  /** ファミリーごとに前に選んだ機種と、最近置いた機種 */
  last: Record<string, string>;
  /** 図面に合わせた既定の機種（前に選んだ機種がないファミリーで使う） */
  hint?: Record<string, string>;
  recent: string[];
  /** 機器のほかに出す候補（回路テンプレートなど）。検索に合えば見出しの下に出す */
  extras: QuickExtra[];
  /** 窓の上に出す見出し（電線を引いた先で開いたときの「〜につなぐ機器を置く」など） */
  heading?: string;
  /** 機器を置く。params は、電流を打って選んだときの定格（定格電流 = 50 など） */
  onPlace: (type: string, at: { x: number; y: number }, params?: ParamValues) => void;
  onPickExtra: (id: string, at: { x: number; y: number }) => void;
  onClose: () => void;
}

/** 窓のいちばん高いときの大きさ（px。CSS の .quick-add__list の max-height と合わせる） */
const MAX_HEIGHT = 440;

/** 機種の一覧を開いている間の状態（戻ったときに元の検索語と選択に戻す） */
interface VariantMode {
  family: DeviceFamily;
  prevQuery: string;
  prevActive: number;
}

/**
 * クイック追加: キャンバスの上に出す小さな検索窓。打って ↑↓ で選び、Enter でその位置に置く。
 * 機種が複数あるファミリーは、→ でその場で機種の一覧に切り替える（← か、空のときの Backspace で戻る）
 */
export function QuickAdd({ x, y, at, last, hint, recent, extras, heading, onPlace, onPickExtra, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [variant, setVariant] = useState<VariantMode | null>(null);

  const rows = useMemo(() => (variant ? [] : quickAddRows({ query, families: deviceFamilies, last, hint, recent, extras })), [variant, query, last, hint, recent, extras]);
  const variants = useMemo(() => (variant ? variantRows(variant.family, query) : []), [variant, query]);
  const count = variant ? variants.length : rows.length;

  // 画面の外にはみ出さないよう位置を合わせる（候補の数で高さが変わっても収まるよう、いちばん高いときの大きさで合わせる）
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)), y: Math.max(8, Math.min(y, window.innerHeight - MAX_HEIGHT - 8)) });
  }, [x, y]);

  useEffect(() => {
    inputRef.current?.focus();
    // キャンバスはマウスのイベントを止めるため、取り込み（capture）で外側のクリックを拾う
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [onClose]);

  // 選んでいる行が見えるようにする
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, variant]);

  const openVariants = (family: DeviceFamily, index: number) => {
    // 打った電流（「50A」）は、機種の一覧でも絞り込みに残す
    const keep = ratingOf(family.members[0], query).ampWord ?? '';
    const list = variantRows(family, keep);
    const row = rows[index];
    const cur = row?.kind === 'device' && row.family.id === family.id ? row.def : placeDefault(family, last, hint);
    setVariant({ family, prevQuery: query, prevActive: index });
    setQuery(keep);
    setActive(Math.max(0, list.findIndex((d) => d.type === cur.type)));
    inputRef.current?.focus();
  };

  const back = () => {
    if (!variant) return;
    setQuery(variant.prevQuery);
    setActive(variant.prevActive);
    setVariant(null);
    inputRef.current?.focus();
  };

  const pickRow = (row: QuickRow) => {
    if (row.kind === 'extra') onPickExtra(row.extra.id, at);
    else onPlace(row.def.type, at, row.params);
  };

  const pick = (index: number) => {
    if (variant) {
      const d = variants[index];
      if (d) onPlace(d.type, at, ratingOf(d, query).params);
      return;
    }
    const row = rows[index];
    if (row) pickRow(row);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const atEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    if (e.key === 'ArrowDown') setActive((i) => (count ? (i + 1) % count : 0));
    else if (e.key === 'ArrowUp') setActive((i) => (count ? (i - 1 + count) % count : 0));
    else if (e.key === 'Enter') pick(active);
    else if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowRight' && !variant && atEnd) {
      const row = rows[active];
      if (row?.kind !== 'device' || row.family.members.length < 2) return;
      openVariants(row.family, active);
    } else if ((e.key === 'ArrowLeft' && atStart) || (e.key === 'Backspace' && !input.value)) {
      if (!variant) return;
      back();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const onQuery = (v: string) => {
    setQuery(v);
    setActive(0);
  };

  return (
    <div
      ref={ref}
      className="quick-add"
      style={{ left: pos.x, top: pos.y }}
      role="dialog"
      aria-label="機器を検索して置く"
      onContextMenu={(e) => e.preventDefault()}
    >
      {heading && !variant && <div className="quick-add__heading">{heading}</div>}
      {variant && (
        <div className="quick-add__crumb">
          <button type="button" className="quick-add__back" onClick={back} title="候補に戻る（← / Backspace）" tabIndex={-1}>
            ←
          </button>
          <span className="quick-add__crumb-name">{variant.family.name}</span>
          <span className="muted">の機種 {variant.family.members.length}</span>
        </div>
      )}
      <input
        ref={inputRef}
        className="quick-add__input"
        type="text"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={variant ? '型式・定格などで絞り込み' : '機器を検索（例: MC、漏電 50A、NV32、PB）'}
        aria-label={variant ? '機種を絞り込み' : '機器を検索'}
        aria-autocomplete="list"
        spellCheck={false}
        autoComplete="off"
      />
      <div className="quick-add__list" ref={listRef} role="listbox">
        {variant ? (
          variants.length ? (
            variants.map((d, i) => {
              const mark = d.type === last[variant.family.id] ? '前回' : d.type === hint?.[variant.family.id] ? '図面に合う' : d.type === variant.family.defaultType ? '既定' : '';
              const { params, rating } = ratingOf(d, query);
              return (
                <div
                  key={d.type}
                  data-index={i}
                  role="option"
                  aria-selected={i === active}
                  className={`quick-add__row${i === active ? ' is-active' : ''}`}
                  onMouseMove={() => i !== active && setActive(i)}
                  onClick={() => onPlace(d.type, at, params)}
                  title={d.description}
                >
                  <DeviceThumb def={d} className="quick-add__thumb" prefix="quick" />
                  <span className="quick-add__text">
                    <span className="quick-add__name">
                      {d.model}
                      {rating && <span className="quick-add__hit">{rating}</span>}
                      {mark && <span className="quick-add__mark">{mark}</span>}
                    </span>
                    <span className="quick-add__sub">
                      {d.maker && <span className="palette__maker">{d.maker}</span>}
                      {variantLabel(variant.family, d)}
                    </span>
                  </span>
                </div>
              );
            })
          ) : (
            <p className="quick-add__empty">合う機種がありません</p>
          )
        ) : rows.length ? (
          groupRows(rows).map((g) => (
            <div key={g.section} role="group" aria-label={g.section}>
              <div className="quick-add__section">{g.section}</div>
              {g.rows.map(({ row, index }) => (
                <Row
                  key={row.key}
                  row={row}
                  index={index}
                  active={index === active}
                  onHover={() => index !== active && setActive(index)}
                  onPick={() => pickRow(row)}
                  onVariants={() => row.kind === 'device' && openVariants(row.family, index)}
                />
              ))}
            </div>
          ))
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
          <kbd>Enter</kbd> 置く
        </span>
        {variant ? (
          <span>
            <kbd>←</kbd> 戻る
          </span>
        ) : (
          <span>
            <kbd>→</kbd> 機種を選ぶ
          </span>
        )}
        <span>
          <kbd>Esc</kbd> 閉じる
        </span>
      </div>
    </div>
  );
}

function Row({ row, index, active, onHover, onPick, onVariants }: { row: QuickRow; index: number; active: boolean; onHover: () => void; onPick: () => void; onVariants: () => void }) {
  if (row.kind === 'extra') {
    return (
      <div data-index={index} role="option" aria-selected={active} className={`quick-add__row${active ? ' is-active' : ''}`} onMouseMove={onHover} onClick={onPick}>
        <span className="quick-add__thumb quick-add__thumb--extra" aria-hidden="true">
          ⧉
        </span>
        <span className="quick-add__text">
          <span className="quick-add__name">{row.extra.name}</span>
          {row.extra.detail && <span className="quick-add__sub">{row.extra.detail}</span>}
        </span>
      </div>
    );
  }
  const { family, def, hit, rating } = row;
  const many = family.members.length > 1;
  const guide = hiddenGuide(family);
  return (
    <div
      data-index={index}
      role="option"
      aria-selected={active}
      className={`quick-add__row${active ? ' is-active' : ''}`}
      onMouseMove={onHover}
      onClick={onPick}
      title={[def.name, `${def.maker ? def.maker + ' ' : ''}${def.model}`, guide].filter(Boolean).join('\n')}
    >
      <DeviceThumb def={def} className="quick-add__thumb" prefix="quick" />
      <span className="quick-add__text">
        <span className="quick-add__name">
          {family.name}
          {guide && <span className="palette__guide">装着用</span>}
        </span>
        <span className="quick-add__sub">
          {def.maker && <span className="palette__maker">{def.maker}</span>}
          {def.model}
          {rating && <span className="quick-add__hit">{rating}</span>}
          {hit && <span className="quick-add__hit">型式で一致</span>}
        </span>
      </span>
      {many && (
        <button
          type="button"
          className="quick-add__variants"
          tabIndex={-1}
          title={`${family.name}の機種 ${family.members.length} から選ぶ（→）`}
          onClick={(e) => {
            e.stopPropagation();
            onVariants();
          }}
        >
          {family.members.length} 機種 ▸
        </button>
      )}
    </div>
  );
}
