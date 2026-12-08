/**
 * 端子の上に電線が被さっているとき、端子を先に掴めるようにする。
 *
 * 電線は機器より上に描く（機器の上を通る電線が見えるように）。そのため、電線のつながった端子や、電線が上を通る端子では、
 * ポインタを電線（の当たり判定）が受けてしまい、そこから新しい電線を引き出せない。
 * ポインタの下に端子があり、その上にあるのが電線と線番の札だけなら、電線がポインタを受けないようにする
 * （キャンバスに .handles-first を付ける。styles.css）。
 */

/** (x, y) に端子があり、その上に被さっているのが電線・線番の札だけか */
export function terminalUnderWire(x: number, y: number, doc: Pick<Document, 'elementsFromPoint'> = document): boolean {
  const stack = doc.elementsFromPoint(x, y);
  for (const el of stack) {
    if (el.classList.contains('react-flow__handle')) return el !== stack[0];
    if (!el.closest('.react-flow__edges, .react-flow__edgelabel-renderer')) return false;
  }
  return false;
}

/** ボタンを押していないときのポインタの移動で呼ぶ。端子の上なら電線より端子を優先する */
export function updateHandlePriority(canvas: HTMLElement, x: number, y: number): void {
  canvas.classList.toggle('handles-first', terminalUnderWire(x, y));
}
