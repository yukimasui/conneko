import { useMemo, useState } from 'react';
import { deviceFamilies } from '../devices/families';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import type { DeviceCategory, DeviceDefinition } from '../devices/types';
import { DeviceThumb } from './DeviceThumb';
import { CATEGORY_NAMES, GENERIC_MAKER, hiddenGuide, makerOf, searchEntries, type Entry } from './paletteSearch';
import type { PlaceMemory } from './placeMemory';

export const DEVICE_DRAG_TYPE = 'application/x-conneko-device';

const CATEGORY_ORDER = Object.keys(CATEGORY_NAMES) as DeviceCategory[];
/** パレットの「最近使った機器」に出す数（1 行） */
const RECENT_SHOWN = 6;

function Item({ entry, onUse, onChoose }: { entry: Entry; onUse: (e: Entry, how: 'click' | 'drag') => void; onChoose: (e: Entry) => void }) {
  const { family, members, def, hit } = entry;
  const guide = hiddenGuide(family);
  const many = members.length > 1;
  return (
    <div className="palette__row">
      <button
        type="button"
        className="palette__item"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(DEVICE_DRAG_TYPE, def.type);
          e.dataTransfer.effectAllowed = 'move';
          onUse(entry, 'drag');
        }}
        onClick={() => onUse(entry, 'click')}
        title={
          [def.name, `${def.maker ? def.maker + ' ' : ''}${def.model}`, def.description].filter(Boolean).join('\n') +
          (many ? `\n\nクリック・ドラッグでこの機種を置く（${members.length} 機種。右の「⋯」で選んで置く）` : '') +
          (guide ? `\n\n${guide}` : '')
        }
      >
        <DeviceThumb def={def} className="palette__thumb" />
        <span className="palette__text">
          <span className="palette__name">{family.name}</span>
          <span className="palette__model">
            {guide && <span className="palette__guide">装着用</span>}
            {def.maker && <span className="palette__maker">{def.maker}</span>}
            {(hit ?? def).model}
          </span>
        </span>
      </button>
      {many && (
        <button
          type="button"
          className="palette__choose"
          onClick={() => onChoose(entry)}
          title={`${family.name}の機種（${members.length}）を選んで置く`}
          aria-label={`${family.name}の機種を選んで置く`}
        >
          <span className="palette__choose-count">{members.length}</span>⋯
        </button>
      )}
    </div>
  );
}

interface PaletteProps {
  /** 置いたときの記憶（最近使った機器・前に選んだ機種・折りたたみ） */
  memory: PlaceMemory;
  onMemory: (m: PlaceMemory) => void;
  /** 図面に合わせた既定の機種（前に選んだ機種がないファミリーで使う） */
  hint?: Record<string, string>;
  /** 機器を（表示中の中央付近に）置く。置いた機種は呼び出し側で覚える */
  onAdd: (type: string) => void;
  /** ドラッグを始めた機種を覚える（置くのはキャンバスへのドロップ） */
  onDragType: (type: string) => void;
  /** 「機種を選ぶ」ダイアログを開く（initial は最初に選んでおく機種） */
  onPick: (familyId: string, initial: string, onChosen: (type: string) => void) => void;
}

export function Palette({ memory, hint, onMemory, onAdd, onDragType, onPick }: PaletteProps) {
  const [query, setQuery] = useState('');
  const [maker, setMaker] = useState<string>('');

  const use = (e: Entry, how: 'click' | 'drag') => {
    if (how === 'drag') return onDragType(e.def.type);
    // 親のエディタから足すほうがよい機器は、案内してから置く
    const guide = hiddenGuide(e.family);
    if (guide && !window.confirm(`${guide}\n\nこのまま単独で置きますか？`)) return;
    // 機種が複数あっても、前に選んだ機種（なければ既定）をすぐ置く。機種は右の「⋯」か、置いたあとプロパティで変える
    onAdd(e.def.type);
  };

  const choose = (e: Entry) => {
    const guide = hiddenGuide(e.family);
    if (guide && !window.confirm(`${guide}\n\nこのまま単独で置きますか？`)) return;
    onPick(e.family.id, e.def.type, (type) => onAdd(type));
  };

  const toggle = (cat: DeviceCategory) => {
    const collapsed = memory.collapsed.includes(cat) ? memory.collapsed.filter((c) => c !== cat) : [...memory.collapsed, cat];
    onMemory({ ...memory, collapsed });
  };

  const makers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of deviceDefinitions) counts.set(makerOf(d), (counts.get(makerOf(d)) ?? 0) + 1);
    // 汎用品は最後に並べる
    return [...counts].sort((a, b) => (a[0] === GENERIC_MAKER ? 1 : b[0] === GENERIC_MAKER ? -1 : b[1] - a[1]));
  }, []);

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);

  /** メーカーの絞り込みに合うファミリーと、置く機種 */
  const entries: Entry[] = deviceFamilies.flatMap((family) => {
    const members = family.members.filter((d) => !maker || makerOf(d) === maker);
    if (!members.length) return [];
    const find = (type: string | undefined) => (type ? members.find((d) => d.type === type) : undefined);
    const def = find(memory.last[family.id]) ?? find(hint?.[family.id]) ?? find(family.defaultType) ?? members[0];
    return [{ family, members, def }];
  });

  const results = words.length ? searchEntries(entries, words) : [];

  const groups = CATEGORY_ORDER.map((cat) => ({
    cat,
    entries: entries.filter((e) => e.family.category === cat && !e.family.hidden).sort((a, b) => a.family.order - b.family.order || a.family.name.localeCompare(b.family.name, 'ja')),
  })).filter((g) => g.entries.length);

  const recent = memory.recent
    .slice(0, RECENT_SHOWN)
    .map((t) => getDeviceDefinition(t))
    .filter((d): d is DeviceDefinition => !!d);

  return (
    <aside className="palette">
      <div className="palette__head">
        <div className="palette__title">
          <div className="panel-title">
            機器 <span className="palette__count" title={`${deviceDefinitions.length} 機種`}>{deviceFamilies.length}</span>
          </div>
          <select className="palette__maker-select" value={maker} onChange={(e) => setMaker(e.target.value)} title="メーカーで絞り込む" aria-label="メーカーで絞り込む">
            <option value="">全メーカー</option>
            {makers.map(([m, n]) => (
              <option key={m} value={m}>
                {m}（{n}）
              </option>
            ))}
          </select>
        </div>
        <input
          className="palette__search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="検索（例: 漏電、MC、NV32）"
          aria-label="機器を検索"
          title="名前・型式・メーカー・定格などで検索。スペース区切りで絞り込み。Enter で先頭の機器を置く"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('');
            if (e.key === 'Enter' && results[0]) use(results[0], 'click');
          }}
        />
      </div>

      <div className="palette__body">
        {words.length > 0 ? (
          <section>
            <h3 className="palette__heading is-static">検索結果 {results.length}件</h3>
            {results.length ? results.map((e) => <Item key={e.family.id} entry={e} onUse={use} onChoose={choose} />) : <p className="palette__empty">見つかりませんでした</p>}
          </section>
        ) : (
          <>
            {recent.length > 0 && !maker && (
              <section>
                <h3 className="palette__heading is-static">最近使った機器</h3>
                <div className="palette__recent">
                  {recent.map((d) => (
                    <button
                      key={d.type}
                      type="button"
                      className="palette__recent-item"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DEVICE_DRAG_TYPE, d.type);
                        e.dataTransfer.effectAllowed = 'move';
                        onDragType(d.type);
                      }}
                      onClick={() => onAdd(d.type)}
                      title={`${d.name} ${d.model}`}
                    >
                      <DeviceThumb def={d} className="palette__thumb" />
                    </button>
                  ))}
                </div>
              </section>
            )}
            {groups.map((g) => {
              const open = !memory.collapsed.includes(g.cat);
              return (
                <section key={g.cat}>
                  <button type="button" className="palette__heading" onClick={() => toggle(g.cat)} aria-expanded={open}>
                    <svg className={`palette__chevron${open ? ' is-open' : ''}`} viewBox="0 0 10 10" aria-hidden="true">
                      <path d="M3 1.5 L7 5 L3 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    {CATEGORY_NAMES[g.cat]}
                    <span className="palette__count">{g.entries.length}</span>
                  </button>
                  {open && g.entries.map((e) => <Item key={e.family.id} entry={e} onUse={use} onChoose={choose} />)}
                </section>
              );
            })}
          </>
        )}
      </div>
      <p className="palette__hint">
        クリックで中央に、ドラッグで好きな位置に置く（行の機種）。<b>⋯</b> で機種を選ぶ。キャンバスの<b>ダブルクリック</b>か <kbd>/</kbd> でも探して置けます（回路テンプレートも）。<kbd>Ctrl+C</kbd>・<kbd>Ctrl+V</kbd> でコピー・貼り付け、<kbd>Ctrl+F</kbd> で図面の中を探す
      </p>
    </aside>
  );
}
