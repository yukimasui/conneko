import { describe, expect, it } from 'vitest';
import { deviceFamilies } from '../devices/families';
import { getDeviceDefinition } from '../devices/registry';
import { DEVICES_BEFORE_EXTRAS, MORE_SECTION, POPULAR_FAMILIES, POPULAR_SECTION, RECENT_SECTION, RESULT_SECTION, contextDefaults, groupRows, placeDefault, quickAddRows, ratingOf, searchExtras, variantRows, type QuickExtra } from './quickAdd';
import { rememberType, type PlaceMemory } from './placeMemory';

const base = { families: deviceFamilies, last: {}, recent: [] as string[], hint: {} as Record<string, string> };
const first = (query: string, opt: Partial<typeof base> = {}) => {
  const r = quickAddRows({ ...base, ...opt, query })[0];
  return r?.kind === 'device' ? r : undefined;
};
const mc = deviceFamilies.find((f) => f.id === 'mc')!;

describe('クイック追加の候補', () => {
  it('よく使うファミリーはすべて実在する', () => {
    for (const id of POPULAR_FAMILIES) expect(deviceFamilies.some((f) => f.id === id), id).toBe(true);
  });

  it('何も打っていないときは、最近使った機器（その機種）→ よく使う機器の順に出す', () => {
    const recentType = mc.members[3].type;
    const rows = quickAddRows({ ...base, query: '', recent: [recentType] });
    expect(rows[0]).toMatchObject({ kind: 'device', section: RECENT_SECTION });
    expect(rows[0].kind === 'device' && rows[0].def.type).toBe(recentType);
    // 最近使ったファミリーは、よく使う機器に重ねて出さない
    expect(rows.filter((r) => r.kind === 'device' && r.family.id === 'mc')).toHaveLength(1);
    expect(rows[1].section).toBe(POPULAR_SECTION);
  });

  it('通称・略号・型式で探せる（MC・漏電・NV32・PB）', () => {
    expect(first('MC')?.family.name).toBe('電磁接触器');
    expect(first('漏電')?.family.name).toBe('漏電ブレーカー');
    expect(first('PB')?.family.name).toBe('押しボタンスイッチ');
    const nv = first('NV32');
    expect(nv?.family.name).toBe('漏電ブレーカー');
  });

  it('型式で当たったときは、その機種を置く', () => {
    const elb = deviceFamilies.find((f) => f.id === 'elb')!;
    const other = elb.members.find((d) => d.type !== elb.defaultType)!;
    const r = first(other.model);
    expect(r?.family.id).toBe('elb');
    expect(r?.def.type).toBe(other.type);
    expect(r?.hit?.type).toBe(other.type);
  });

  it('機種が複数あるファミリーは、前に選んだ機種（なければ既定）を置く', () => {
    expect(placeDefault(mc, {}).type).toBe(mc.defaultType);
    const prev = mc.members[2].type;
    expect(placeDefault(mc, { mc: prev }).type).toBe(prev);
    expect(first('電磁接触器', { last: { mc: prev } })?.def.type).toBe(prev);
    // 前に選んだ機種がなくなっていれば既定
    expect(placeDefault(mc, { mc: 'nothing' }).type).toBe(mc.defaultType);
  });

  it('AC の電源だけの図面では、表示灯の既定を AC のものにする（DC 電源があれば DC24V。前に選んだ機種があればそれ）', () => {
    const defs = (...types: string[]) => types.map((t) => getDeviceDefinition(t)!);
    const lamp = deviceFamilies.find((f) => f.id === 'lamp')!;
    expect(placeDefault(lamp, {}).type).toBe('generic.pilot-lamp.dc24v');
    const acOnly = contextDefaults(defs('generic.power-source.3p200v', 'mitsubishi.s-t10.ac200v'));
    expect(placeDefault(lamp, {}, acOnly).type).toBe('generic.pilot-lamp.ac');
    expect(first('表示灯', { hint: acOnly })?.def.type).toBe('generic.pilot-lamp.ac');
    // DC24V 電源がある図面・何も置いていない図面では、そのまま
    expect(contextDefaults(defs('generic.power-source.3p200v', 'generic.psu.dc24v'))).toEqual({});
    expect(contextDefaults([])).toEqual({});
    // 前に選んだ機種が先
    expect(placeDefault(lamp, { lamp: 'generic.pilot-lamp.dc24v' }, acOnly).type).toBe('generic.pilot-lamp.dc24v');
  });

  it('装着用の部品（PLC の入出力ユニット）は、ほかの機器より後ろに出す', () => {
    const rows = quickAddRows({ ...base, query: 'PLC', limit: 500 });
    const io = rows.findIndex((r) => r.kind === 'device' && r.family.id === 'plc-io');
    const cpu = rows.findIndex((r) => r.kind === 'device' && r.family.id === 'plc-cpu-keyence');
    expect(cpu).toBeGreaterThanOrEqual(0);
    expect(io).toBeGreaterThan(cpu);
  });

  it('追加の候補（回路テンプレートなど）は検索に合えば見出しの下に出す', () => {
    const extras: QuickExtra[] = [
      { id: 'dol', name: '直入れ始動', detail: 'ELB + MC + THR + モーター', keywords: ['DOL', 'モーター'], group: '回路テンプレート' },
      { id: 'sd', name: 'スターデルタ始動', keywords: ['Y-Δ'], group: '回路テンプレート' },
      { id: 'other', name: '別のもの', keywords: ['直入れ'], group: 'ほか' },
    ];
    expect(searchExtras(extras, ['直入れ']).map((x) => x.id)).toEqual(['dol', 'other']);
    expect(searchExtras(extras, ['dol']).map((x) => x.id)).toEqual(['dol']);
    expect(searchExtras(extras, [])).toEqual([]);
    const rows = quickAddRows({ ...base, query: '直入れ', extras });
    const ex = rows.filter((r) => r.kind === 'extra');
    expect(ex.map((r) => r.section)).toEqual(['回路テンプレート', 'ほか']);
    // 何も打っていないときは出さない
    expect(quickAddRows({ ...base, query: '', extras }).some((r) => r.kind === 'extra')).toBe(false);
    // 見出しごとのまとまりは行の順と同じ
    const groups = groupRows(rows);
    expect(groups.flatMap((g) => g.rows.map((x) => x.index))).toEqual(rows.map((_, i) => i));
  });

  it('機器が多いときは、先頭の数件 → 回路テンプレート → 残りの機器の順（テンプレートが一覧の下に隠れない。先頭は機器のまま）', () => {
    const extras: QuickExtra[] = [{ id: 'plc', name: 'PLC と入出力', keywords: ['KV'], group: '回路テンプレート' }];
    const without = quickAddRows({ ...base, query: 'PLC' });
    expect(without.length).toBeGreaterThan(DEVICES_BEFORE_EXTRAS);
    const rows = quickAddRows({ ...base, query: 'PLC', extras });
    // 置く機器（Enter で置く先頭の行）は、テンプレートがあってもなくても同じ
    expect(rows[0]).toEqual(without[0]);
    expect(rows.slice(0, DEVICES_BEFORE_EXTRAS).every((r) => r.kind === 'device' && r.section === RESULT_SECTION)).toBe(true);
    expect(rows[DEVICES_BEFORE_EXTRAS]).toMatchObject({ kind: 'extra', section: '回路テンプレート' });
    expect(rows.slice(DEVICES_BEFORE_EXTRAS + 1).every((r) => r.kind === 'device' && r.section === MORE_SECTION)).toBe(true);
    // 機器の順と数は変わらない
    expect(rows.filter((r) => r.kind === 'device').map((r) => r.key)).toEqual(without.map((r) => r.key));
    const groups = groupRows(rows);
    expect(groups.map((g) => g.section)).toEqual([RESULT_SECTION, '回路テンプレート', MORE_SECTION]);
    expect(groups.flatMap((g) => g.rows.map((x) => x.index))).toEqual(rows.map((_, i) => i));
  });

  it('機器が少ないとき・テンプレートに合わないときは、機器を分けない', () => {
    const extras: QuickExtra[] = [{ id: 'rev', name: '正逆転', keywords: ['サーマル'], group: '回路テンプレート' }];
    const few = quickAddRows({ ...base, query: 'サーマル', extras });
    expect(few.filter((r) => r.kind === 'device').length).toBeLessThanOrEqual(DEVICES_BEFORE_EXTRAS);
    expect(few.some((r) => r.section === MORE_SECTION)).toBe(false);
    expect(few.at(-1)).toMatchObject({ kind: 'extra' });
    expect(quickAddRows({ ...base, query: 'PLC', extras }).some((r) => r.section === MORE_SECTION)).toBe(false);
  });

  it('機種の一覧は打った語で絞り込む（空なら全機種）', () => {
    expect(variantRows(mc, '')).toEqual(mc.members);
    const some = mc.members[5];
    const r = variantRows(mc, some.model);
    expect(r[0].type).toBe(some.type);
    expect(r.length).toBeLessThan(mc.members.length);
  });
});

describe('置いたときの記憶', () => {
  it('最近使った機器の先頭に入れ、ファミリーの前に選んだ機種を覚える', () => {
    const mem: PlaceMemory = { collapsed: [], recent: ['a', 'b'], last: {} };
    const t = mc.members[1].type;
    const next = rememberType(mem, t);
    expect(next.recent).toEqual([t, 'a', 'b']);
    expect(next.last.mc).toBe(t);
    expect(rememberType(next, 'a').recent).toEqual(['a', t, 'b']);
  });
});

describe('電流を足して探す（「ブレーカー 50A」）', () => {
  it('その電流を選べる機種を、その定格で置く（既定の機種が合わなければ、その電流にいちばん近い機種）', () => {
    const r = first('ブレーカー 50A');
    expect(r?.family.id).toBe('mccb');
    expect(r?.def.type).toBe('mitsubishi.nf63-cv.3p');
    expect(r?.params).toEqual({ ratedCurrent: 50 });
    expect(r?.rating).toBe('50A');
    // 既定の機種で選べる電流は、既定の機種のまま
    const small = first('ブレーカー 20A');
    expect(small?.def.type).toBe(deviceFamilies.find((f) => f.id === 'mccb')!.defaultType);
    expect(small?.params).toEqual({ ratedCurrent: 20 });
  });

  it('電流を打たなければ、パラメータは付けない', () => {
    const r = first('ブレーカー');
    expect(r?.params).toBeUndefined();
    expect(r?.rating).toBeUndefined();
  });

  it('電磁接触器は、主接点の定格がその電流以上の機種（パラメータは付けず、定格を表示する）', () => {
    const r = first('電磁接触器 50A');
    expect(r?.def.type).toBe('mitsubishi.s-t50.ac200v');
    expect(r?.params).toBeUndefined();
    expect(r?.rating).toBe('主接点 50A');
  });

  it('その電流を選べる機種のないファミリーは出さない。電流だけでも探せる', () => {
    const rows = quickAddRows({ ...base, query: 'サーキットプロテクタ 300A' });
    expect(rows.some((x) => x.kind === 'device' && x.family.id === 'cp')).toBe(false);
    const only = quickAddRows({ ...base, query: '50A' });
    expect(only.length).toBeGreaterThan(1);
    expect(only.every((x) => x.kind !== 'device' || x.rating !== undefined)).toBe(true);
    // よく使うもの（漏電ブレーカー・ノーヒューズブレーカー）から
    expect(only[0].kind === 'device' && only[0].family.id).toBe('elb');
  });

  it('機種の一覧（→）も、その電流を選べる機種だけにする', () => {
    const mccb = deviceFamilies.find((f) => f.id === 'mccb')!;
    const list = variantRows(mccb, '100A');
    expect(list.length).toBeGreaterThan(0);
    expect(list.length).toBeLessThan(mccb.members.length);
    expect(list.some((d) => d.type === 'mitsubishi.nf32-sv.3p')).toBe(false);
    expect(ratingOf(list[0], '100A')).toMatchObject({ params: { ratedCurrent: 100 }, rating: '100A', ampWord: '100A' });
  });
});
