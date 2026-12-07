/**
 * 生成AIに貼り付けるためのプロンプト。アプリ（機器カタログは registry.ts）から呼ぶための薄い関数。
 * 中身は prompt.ts（機器カタログを引数で受けるので、コマンドラインからも使える）。
 */
import type { CheckIssue } from '../check/checkDiagram';
import { deviceDefinitions, getDeviceDefinition } from '../devices/registry';
import type { Diagram } from '../model/diagram';
import { buildPrompt } from './prompt';

/** 図面 JSON で渡して、JSON で返してもらうプロンプト。task は利用者の依頼文（省くと既定の「未配線の機器を配線する」） */
export function buildAiPrompt(diagram: Diagram, issues: CheckIssue[], options: { task?: string } = {}): string {
  return buildPrompt(diagram, issues, { lookup: getDeviceDefinition, defs: deviceDefinitions, notation: 'json', ...options });
}

/** 配線言語で渡して、配線言語で返してもらうプロンプト。task は利用者の依頼文、catalog はよく使う機器種別の一覧を付ける（機器を足してもらうとき） */
export function buildAiPromptCnk(diagram: Diagram, issues: CheckIssue[], options: { task?: string; catalog?: boolean } = {}): string {
  return buildPrompt(diagram, issues, { lookup: getDeviceDefinition, defs: deviceDefinitions, notation: 'cnk', ...options });
}
