import { useEffect } from 'react';

/** キー操作の一覧（「?」キー・ツールメニューから開く） */
const KEYS: { group: string; items: [string, string][] }[] = [
  {
    group: 'ファイル',
    items: [
      ['Ctrl+S', '保存（JSON をダウンロード）'],
      ['Ctrl+O', '開く'],
    ],
  },
  {
    group: '機器を置く',
    items: [
      ['/', 'クイック追加（マウスの位置。キャンバスのダブルクリックでも）'],
      ['↑ ↓ / Enter', '候補を選ぶ / その位置に置く'],
      ['→ / ←', '機種の一覧に入る / 戻る'],
      ['Esc', '閉じる'],
    ],
  },
  {
    group: '編集',
    items: [
      ['Ctrl+Z', '元に戻す'],
      ['Ctrl+Shift+Z / Ctrl+Y', 'やり直す'],
      ['Delete / Backspace', '選んだ機器・電線を削除'],
      ['Ctrl+クリック', '複数を選ぶ（2 台を選んで「まとめてつなぐ」）'],
      ['V', '選んだリンクの縦・横を切り替える'],
    ],
  },
  {
    group: 'そのほか',
    items: [['?', 'この一覧']],
  },
];

export function KeyHelp({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => (e.key === 'Escape' || e.key === '?') && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal key-help" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="キー操作">
        <div className="io-dialog__head">
          <h2>キー操作</h2>
          <button type="button" className="io-dialog__close" onClick={onClose} aria-label="閉じる">
            ✕
          </button>
        </div>
        {KEYS.map((g) => (
          <section key={g.group}>
            <h3>{g.group}</h3>
            <dl>
              {g.items.map(([k, v]) => (
                <div key={k} className="key-help__row">
                  <dt>
                    {k.split(' / ').map((x, i) => (
                      <span key={i}>
                        {i > 0 && ' / '}
                        <kbd>{mac ? x.replace('Ctrl+', '⌘') : x}</kbd>
                      </span>
                    ))}
                  </dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="small muted">入力欄や配線言語のエディタで文字を打っている間は、Ctrl+Z などはその欄の操作になり、「/」「?」は効きません。</p>
      </div>
    </div>
  );
}
