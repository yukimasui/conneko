import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/** コマンド（npm run cnk -- …）を実行して、標準出力を返す */
const cnk = (...args: string[]) => execFileSync('npx', ['tsx', 'scripts/cnk.ts', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// 軽いモデルの試験（12 回目）で読み違えた所を、出力の文で確かめる
describe('コマンドの案内（軽いモデルの試験で直した文）', () => {
  it('devices: サーマルリレーの一覧に、整定できる電流の上限を添える（呼びの幅だけだと、22A までしか使えないと読み違える）', () => {
    const out = cnk('devices', 'サーマルリレー');
    expect(out).toContain('mitsubishi.th-t25(heater=15)');
    expect(out).toContain('[heater 0.24〜22A。整定できるのは 26.4A まで]');
  }, 30_000);

  it('devices: 定格で絞ったとき、語にも定格にも合う機種のない種類は、見出しも出さない', () => {
    const out = cnk('devices', 'サーマル', '50A');
    expect(out).toContain('fuji.tk-e2(heater=50)');
    // 電磁開閉器（語「サーマル」に合う）と、主接点 50A の電磁接触器（定格に合う）は、別の機種。どちらにも合う機種はない
    expect(out).not.toContain('電磁接触器（開閉器）');
  }, 30_000);

  it('terminals: 6 本出しのモーターに、スターデルタ始動で組む機器の電流の早見を出す', () => {
    const out = cnk('terminals', 'generic.motor.3p-6lead');
    expect(out).toContain('スターデルタ始動での機器の選び方');
    expect(out).toMatch(/42A → 24\.2A ／ 14A ／ 63〜84A/);
    expect(out).toContain('devices サーマル 24A');
  }, 30_000);

  it('terminals: タイマーの限時接点を「限時 a 接点・限時 b 接点」と呼び、オンディレーとして扱うことと sim での書き方を言う', () => {
    const out = cnk('terminals', 'omron.h3dt-n2');
    expect(out).toMatch(/15 – 16\s+限時 b 接点（電圧がかかってから、時間がたつと開く）/);
    expect(out).toMatch(/15 – 18\s+限時 a 接点（電圧がかかってから、時間がたつと閉じる）/);
    expect(out).toContain('タイマーは、オンディレー');
    expect(out).toContain('スタート入力 B1 はつながなくてかまいません');
    expect(out).toContain('例: TR1');
    // 瞬時接点に切り換えた R2 は、ふつうの a 接点・b 接点
    expect(cnk('terminals', 'omron.h3dt-n2(r2=instant)')).toMatch(/25 – 28\s+a 接点（動作で閉じる）/);
  }, 30_000);

  it('rules: 許容電流の目安に、太い電線（22sq・38sq）も入れる', () => {
    const out = cnk('rules');
    expect(out).toMatch(/14sq 61A、22sq 80A、38sq 113A/);
  }, 30_000);

  it('--help: 切り換えスイッチの操作の例は「機器名=位置」。サーマルリレーのトリップの書き方も出す', () => {
    const out = cnk('--help');
    expect(out).toContain('COS1=2（切り換えスイッチを位置 2 にする。機器名=位置）');
    // サーマルリレーのトリップも、一覧を見なくても書けるように
    expect(out).toContain('+THR1（サーマルリレーがトリップ。-THR1 でリセット）');
  }, 30_000);
});
