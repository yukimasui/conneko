/**
 * 機器のファミリー（パレットに出す大くくりの機器）。
 *
 * ルール・ファミリーの組み立て・機種の短い名前は familyRules.ts（registry に依存しない）にあり、ここから再公開する。
 * このファイルは、機器カタログ（registry）の全機器から作ったファミリーの一覧と、type → ファミリーの引き方を持つ。
 */
import { deviceDefinitions } from './registry';
import { buildFamilies, type DeviceFamily } from './familyRules';

export * from './familyRules';

export const deviceFamilies: DeviceFamily[] = buildFamilies(deviceDefinitions);

const familyByType = new Map(deviceFamilies.flatMap((f) => f.members.map((m) => [m.type, f] as const)));

/** 機器定義の type が属するファミリー */
export function familyOf(type: string): DeviceFamily | undefined {
  return familyByType.get(type);
}
