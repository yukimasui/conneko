import { useEffect } from 'react';

/** キー操作の一覧（「?」キー・ツールメニューから開く） */
const KEYS: { group: string; items: [string, string][] }[] = [
  {
    group: 'ファイル',
    items: [
      ['Ctrl+S', '保存（JSON をダウンロード）'],
      ['Ctrl+O', '開く（図面 JSON・配線言語。ファイルを画面へドラッグしても開ける）'],
    ],
  },
  {
    group: '機器を置く',
    items: [
      ['/', 'クイック追加（マウスの位置。キャンバスのダブルクリックでも）。「正逆」「PLC」などと打つと回路テンプレートも出る'],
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
      ['V', '選んだリンクの縦・横を切り替える'],
    ],
  },
  {
    group: 'コピー・貼り付け',
    items: [
      ['Ctrl+C / Ctrl+X', '選んだ機器（間の電線も）をコピー / 切り取り。配線言語の文字になるので、ほかのタブ・メモ帳・AI にも貼れる'],
      ['Ctrl+V', '貼り付け（マウスの位置。配線言語・図面 JSON の文字も貼れる）'],
      ['Ctrl+D', '選んだ機器を複製（右隣の空いた場所に）'],
    ],
  },
  {
    group: '選ぶ・探す',
    items: [
      ['Ctrl+クリック / Shift+クリック', '足して選ぶ（機器 2 台で「まとめてつなぐ」、電線 2 本以上で色・太さをまとめて変える）'],
      ['Shift+ドラッグ', '範囲で選ぶ'],
      ['Ctrl+F', '図面の中を探す（機器名・コメント・機種・線番。Enter でそこへ移る）'],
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
        <p className="small muted">
          入力欄や配線言語のエディタで文字を打っている間は、Ctrl+Z・Ctrl+C などはその欄の操作になり、「/」「?」は効きません。電線を引いて何もないところで離すと、つなぐ先の候補と「ほかの機器を探して置く…」が出ます。線番の自動付け・回路テンプレートは「ツール」、AI とのやりとりは「AI」にあります。
        </p>
      </div>
    </div>
  );
}
