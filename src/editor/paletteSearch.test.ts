import { describe, expect, it } from 'vitest';
import { deviceFamilies } from '../devices/families';
import { hiddenGuide, searchEntries, type Entry } from './paletteSearch';

const entries: Entry[] = deviceFamilies.map((family) => ({ family, members: family.members, def: family.members[0] }));
const names = (q: string) => searchEntries(entries, q.split(/\s+/)).map((e) => e.family.name);

describe('パレットの検索', () => {
  it('略号「MC」では電磁接触器をいちばん上に出す（大文字・小文字は問わない）', () => {
    expect(names('MC')[0]).toBe('電磁接触器');
    expect(names('mc')[0]).toBe('電磁接触器');
  });

  it('同義語・通称で探せる（電磁開閉器 → 電磁接触器・サーマルリレー、シーケンサー → PLC など）', () => {
    expect(names('電磁開閉器').slice(0, 2).sort()).toEqual(['サーマルリレー', '電磁接触器']);
    expect(names('サーマル')[0]).toBe('サーマルリレー');
    expect(names('ELB')[0]).toBe('漏電ブレーカー');
    expect(names('CP')[0]).toBe('サーキットプロテクタ');
    expect(names('PB')[0]).toBe('押しボタンスイッチ');
    expect(names('シーケンサー')[0]).toMatch(/^PLC CPU/);
  });

  it('ファミリーの名前そのもので引くと、名前の一部に含むだけのものより先に出る', () => {
    expect(names('リレー')[0]).toBe('リレー');
    expect(names('端子台')[0]).toBe('端子台');
    expect(names('表示灯')[0]).toBe('表示灯');
  });

  it('「センサー」では、光電センサ・近接センサを先に出す', () => {
    expect(names('センサー').slice(0, 2).sort()).toEqual(['光電センサ', '近接センサ']);
    expect(names('センサ').slice(0, 2).sort()).toEqual(['光電センサ', '近接センサ']);
  });

  it('型式でも探せる（NV32 → 漏電ブレーカー、KV-C32 → PLC の入出力ユニット）', () => {
    expect(names('NV32')[0]).toBe('漏電ブレーカー');
    expect(names('KV-C32')).toContain('PLC 入出力ユニット');
  });

  it('メーカーのカナ表記、英語の一般名、送りがなの違いでも探せる', () => {
    expect(names('キーエンス').length).toBeGreaterThan(5);
    expect(names('キーエンス')).toContain('PLC CPU（KEYENCE）');
    expect(names('contactor')[0]).toBe('電磁接触器');
    expect(names('thermal')[0]).toBe('サーマルリレー');
    expect(names('breaker')[0]).toMatch(/ブレーカー$/);
    // 用途の語（リセット・スタート）でも、押しボタンスイッチが先頭に出る
    expect(names('リセット')[0]).toBe('押しボタンスイッチ');
    expect(names('start')[0]).toBe('押しボタンスイッチ');
    expect(names('button')[0]).toBe('押しボタンスイッチ');
    expect(names('relay')[0]).toBe('リレー');
    expect(names('sensor').slice(0, 2).sort()).toEqual(['光電センサ', '近接センサ']);
    expect(names('押ボタン')[0]).toBe('押しボタンスイッチ');
    expect(names('押釦')[0]).toBe('押しボタンスイッチ');
    // 「押ボタン」と書いた型式の機器（非常停止押ボタンスイッチ）も、「押しボタン」で引ける
    expect(names('非常停止 押しボタン')[0]).toBe('非常停止スイッチ');
    expect(names('切替スイッチ')).toContain('電流計切換スイッチ');
  });

  it('英語の 2 語の言い方は、つなげて 1 つの通称として引く（push button、thermal relay、power supply）', () => {
    expect(names('push button')[0]).toBe('押しボタンスイッチ');
    expect(names('thermal relay')[0]).toBe('サーマルリレー');
    expect(names('power supply')[0]).toBe('DC24V 電源');
    expect(names('emergency stop')[0]).toBe('非常停止スイッチ');
    expect(names('magnetic contactor')[0]).toBe('電磁接触器');
  });

  it('通称・英語の一般名がファミリーの名前に合うときは、既定の機種を置く（型式で合った扱いにしない）', () => {
    const hit = searchEntries(entries, ['contactor'])[0];
    expect(hit.family.name).toBe('電磁接触器');
    expect(hit.hit).toBeUndefined();
    expect(hit.def).toBe(entries.find((e) => e.family.name === '電磁接触器')!.def);
  });

  it('パレットの一覧に出さない PLC のユニット・マニホールドの部品は、エディタから足すよう案内する', () => {
    const io = deviceFamilies.find((f) => f.name === 'PLC 入出力ユニット')!;
    expect(io.hidden).toBe(true);
    expect(hiddenGuide(io)).toContain('PLC エディタ');
    const blank = deviceFamilies.find((f) => f.id === 'manifold-blank')!;
    expect(hiddenGuide(blank)).toContain('バルブエディタ');
    expect(hiddenGuide(deviceFamilies.find((f) => f.name === '電磁接触器')!)).toBeUndefined();
  });
});
