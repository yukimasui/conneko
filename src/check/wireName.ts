import type { TerminalRef } from '../model/diagram';

/**
 * 指摘の文で電線を呼ぶ名前。電線の ID は自動で振られて利用者には分からないので、文には出さない
 * （画面は指摘の wires 配列で該当の電線へ飛ぶ）。
 * 線番と端子があれば `R1（ELB1.2 – MC1.1/L1）`、線番がなければ `ELB1.2 – MC1.1/L1`
 */
export function wireName(w: { wireNo?: string; from: TerminalRef; to: TerminalRef }): string {
  const ends = `${w.from.device}.${w.from.terminal} – ${w.to.device}.${w.to.terminal}`;
  return w.wireNo ? `${w.wireNo}（${ends}）` : ends;
}
