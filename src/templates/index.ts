/**
 * 回路テンプレートの一覧。1 テンプレート 1 ファイル。足すときは、ファイルを作ってここへ 1 行足す。
 *
 * ## リンク名の決まり（全テンプレートで統一。同じ名前のリンクは導通する）
 *
 * | リンク名 | 意味 |
 * |---|---|
 * | `R1` `S1` `T1` | 三相の主電源（漏電遮断器の二次側、AC200V） |
 * | `E` | 接地 |
 * | `R2` `S2` | 制御電源（サーキットプロテクタの二次側、AC200V。DC24V 電源などへ。非常停止では切れない） |
 * | `P24` `N24` | DC24V の + と 0V |
 * | `R3` `S3` `T3` | 非常停止の接触器を通った後の三相（estop-safety-relay が出す。電動機の主回路はここから受電する） |
 * | `R4` `S4` | 非常停止で切れる操作回路の電源（AC200V。estop-safety-relay が出す。電動機の操作回路はここから受電する） |
 * | `R000`… | PLC の入力（KV-C32XC の入力ユニット。センサーなどが出す信号） |
 * | `R200`… | PLC の出力（KV-C32TC の出力ユニット。リレー・電磁弁などへ） |
 * | `SUP` | 供給エア（エアのリンク） |
 *
 * 電動機の回路（dol-starter・reversing-starter・star-delta-starter）のソースは R3/S3/T3・R4/S4 で書いてある。図面に入れるとき、これらのリンクが 1 つもなければ
 * R1/S1/T1・R2/S2 へ付け替える（テンプレートの `fallback`。受電 + 直入れ始動だけで動く回路になる）。
 *
 * ## 機器名の決まり
 * テンプレートの中の機器名は普通の接頭辞と番号（`MC1`、`THR1`、`PB1` …）。テンプレート間でぶつからないよう、
 * 同じ接頭辞でも番号を分けてある（組み合わせて 1 つの図面にしても重ならない）。挿入するときは、ぶつかる名前を付け替える。
 * リンクを機器として宣言したもの（`LK1`〜`LK4`。縦のリンクを端子の下に並べたいところ）も同じ。
 */
import { dc24vSupply } from './dc24v-supply';
import { dolStarter } from './dol-starter';
import { estopSafetyRelay } from './estop-safety-relay';
import { incoming3p200v } from './incoming-3p200v';
import { plcKv8000Io } from './plc-kv8000-io';
import { relayOutput } from './relay-output';
import { reversingStarter } from './reversing-starter';
import { sensorNpnInput } from './sensor-npn-input';
import { solenoidCylinder } from './solenoid-cylinder';
import { starDeltaStarter } from './star-delta-starter';
import type { CircuitTemplate } from './types';

export type { CircuitTemplate, CircuitTemplateCategory } from './types';

export const circuitTemplates: CircuitTemplate[] = [
  incoming3p200v,
  dc24vSupply,
  dolStarter,
  reversingStarter,
  starDeltaStarter,
  plcKv8000Io,
  sensorNpnInput,
  relayOutput,
  estopSafetyRelay,
  solenoidCylinder,
];

/** ID からテンプレートを探す */
export function getCircuitTemplate(id: string): CircuitTemplate | undefined {
  return circuitTemplates.find((t) => t.id === id);
}
