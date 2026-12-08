/**
 * 定格（電流）で機器を探す・選ぶための処理。
 * コマンド（`devices ブレーカー 50A`）と、アプリの検索（パレット・クイック追加）で同じものを使う。
 */
import { isAdjustableOverload, SETTING_RANGE } from '../check/protection';
import { resolveDevice } from './resolve';
import type { DeviceDefinition, ParamValues } from './types';

/** 電流を表す語（「50A」「2.5a」） */
const AMP_WORD = /^\d+(\.\d+)?a$/i;

/** 検索語から、電流を表す語（「50A」。全角でもよい）を分ける。なければ amp は undefined で、words はそのまま */
export function splitAmp(words: string[]): { amp?: number; ampWord?: string; words: string[] } {
  const ampWord = words.find((w) => AMP_WORD.test(w.normalize('NFKC')));
  if (ampWord === undefined) return { words };
  return { amp: Number.parseFloat(ampWord.normalize('NFKC')), ampWord, words: words.filter((w) => w !== ampWord) };
}

/** 単位が A の数値のパラメータ（定格電流・ヒーター呼びなど）と、選べる値（小さい順）。なければ undefined */
export function ampParam(d: DeviceDefinition): { key: string; values: number[] } | undefined {
  for (const q of d.params ?? []) {
    const nums = q.options.map((o) => o.value).filter((v): v is number => typeof v === 'number');
    if (q.unit === 'A' && nums.length && nums.length === q.options.length) return { key: q.key, values: [...nums].sort((a, b) => a - b) };
  }
  return undefined;
}

/**
 * その電流で選ぶ値。選べる範囲に入らなければ undefined。
 * - 定格電流など: 指定の値以上でいちばん小さい選択肢
 * - 整定できる過負荷保護（サーマルリレー・電磁開閉器のヒーター呼び）: その電流に整定できる呼び（呼びの 0.8〜1.2 倍）のうち、いちばん近いもの
 */
export function ampPick(d: DeviceDefinition, amp: number | undefined): { key: string; value: number } | undefined {
  const q = amp === undefined ? undefined : ampParam(d);
  if (!q || amp === undefined) return undefined;
  if (isAdjustableOverload(d)) {
    const ok = q.values.filter((v) => amp >= v * SETTING_RANGE.min && amp <= v * SETTING_RANGE.max);
    if (!ok.length) return undefined;
    return { key: q.key, value: ok.reduce((best, v) => (Math.abs(v - amp) < Math.abs(best - amp) ? v : best)) };
  }
  if (amp < q.values[0] || amp > q.values[q.values.length - 1]) return undefined;
  return { key: q.key, value: q.values.find((v) => v >= amp)! };
}

/** 電磁接触器・電磁開閉器の主接点の定格（AC-3 の定格使用電流[A]）。主接点に定格を書いた機種だけ */
export function mainRating(d: DeviceDefinition): number | undefined {
  if (d.category !== 'contactor') return undefined;
  const main = resolveDevice(d, undefined).links.filter((l) => l.directed && l.switch === 'NO' && typeof l.ratedCurrent === 'number');
  return main.length >= 2 ? Math.min(...main.map((l) => l.ratedCurrent as number)) : undefined;
}

/**
 * その電流で選べる機種か。その値を選べるパラメータがある機種と、
 * パラメータのない電磁接触器で主接点の定格がその値以上の機種。
 * 主接点の定格が分かる機種（電磁開閉器）は、ヒーター呼びが合っても、主接点の定格が足りなければ合わない。
 * amp が undefined なら、どの機種も合う
 */
export function fitsAmp(d: DeviceDefinition, amp: number | undefined): boolean {
  if (amp === undefined) return true;
  const main = mainRating(d);
  if (main !== undefined && main < amp) return false;
  return ampPick(d, amp) !== undefined || (!ampParam(d) && main !== undefined);
}

/** その電流で置くときに付けるパラメータ（定格電流 = 50 など）。パラメータで選ばない機種は undefined */
export function ampParams(d: DeviceDefinition, amp: number | undefined): ParamValues | undefined {
  const pick = ampPick(d, amp);
  return pick ? { [pick.key]: pick.value } : undefined;
}

/** その電流で選んだことが分かる短い表示（「50A」。パラメータのない電磁接触器は「主接点 50A」）。合わない機種・amp なしは undefined */
export function ampLabel(d: DeviceDefinition, amp: number | undefined): string | undefined {
  if (amp === undefined || !fitsAmp(d, amp)) return undefined;
  const pick = ampPick(d, amp);
  if (pick) return `${pick.value}A`;
  const main = mainRating(d);
  return main === undefined ? undefined : `主接点 ${main}A`;
}

/**
 * その電流に合う機種のうち、置く機種を選ぶ。
 * prefer（前に選んだ機種・既定）が合えばそれ。合わなければ、prefer と同じメーカーの機種を先にして、その電流にいちばん近い機種
 * （選べる範囲の上限・主接点の定格がいちばん小さいもの。同じなら、prefer と端子の数が同じもの → 並び順）
 */
export function pickForAmp(members: DeviceDefinition[], amp: number, prefer?: DeviceDefinition): DeviceDefinition | undefined {
  const fits = members.filter((d) => fitsAmp(d, amp));
  if (!fits.length) return undefined;
  if (prefer && fits.includes(prefer)) return prefer;
  const top = (d: DeviceDefinition) => {
    const q = ampParam(d);
    return q ? q.values[q.values.length - 1] : (mainRating(d) ?? Infinity);
  };
  const poles = (d: DeviceDefinition) => resolveDevice(d, undefined).terminals.length;
  const want = prefer ? poles(prefer) : undefined;
  return fits
    .map((d, i) => ({ d, i, top: top(d), maker: prefer && d.maker === prefer.maker ? 0 : 1, same: want !== undefined && poles(d) === want ? 0 : 1 }))
    .sort((a, b) => a.maker - b.maker || a.top - b.top || a.same - b.same || a.i - b.i)[0].d;
}
