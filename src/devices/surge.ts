/**
 * コイルのサージ吸収素子（サージキラー）が要るかどうかの判定に使う、機器の性質。
 *
 * coilSurgeSuppressed: コイルのサージ吸収素子を内蔵しているか。
 *   機器定義の coilSurgeSuppressed が優先。省略した機器は、説明（description）に内蔵と書いてあるかで決める
 *   （電磁弁の「表示灯・サージ電圧保護回路付き」、リレーのソケットの「サージ吸収ダイオード付き」など。説明はメーカーの型式の意味から書いている）。
 *   どちらでもない機器は「分からない」として、チェックでは外付けのサージキラーを促す（内蔵の機種なら不要、と添える）。
 *
 * hasInductiveCoil: 入力が電磁石のコイルか。ソリッドステート・リレー（入力は発光素子）と、電子式のタイマー（限時接点を持つ機器）は、
 *   切ってもサージ電圧を出さないので対象にしない。
 */
import type { DeviceDefinition, InternalLink } from './types';

const BUILT_IN = /サージ(電圧保護回路|キラー|吸収ダイオード|吸収器|吸収素子)(付き|内蔵)/;

export function coilSurgeSuppressed(def: DeviceDefinition): boolean {
  return def.coilSurgeSuppressed ?? BUILT_IN.test(def.description ?? '');
}

export function hasInductiveCoil(def: DeviceDefinition, links: InternalLink[]): boolean {
  if (/ソリッドステート/.test(def.name)) return false;
  return !links.some((l) => l.timed);
}
