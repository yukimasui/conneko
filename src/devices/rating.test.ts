import { describe, expect, it } from 'vitest';
import { deviceFamilies } from './families';
import { getDeviceDefinition } from './registry';
import { ampLabel, ampParams, ampPick, fitsAmp, mainRating, pickForAmp, splitAmp } from './rating';

const def = (type: string) => getDeviceDefinition(type)!;
const family = (id: string) => deviceFamilies.find((f) => f.id === id)!;
const prefer = (id: string) => family(id).members.find((d) => d.type === family(id).defaultType)!;

describe('定格（電流）で機器を選ぶ', () => {
  it('検索語から電流の語を分ける（全角でもよい。電流でない語はそのまま）', () => {
    expect(splitAmp(['ブレーカー', '50A'])).toEqual({ amp: 50, ampWord: '50A', words: ['ブレーカー'] });
    expect(splitAmp(['２．５ａ', 'cp'])).toMatchObject({ amp: 2.5, words: ['cp'] });
    expect(splitAmp(['NF63', '3P'])).toEqual({ words: ['NF63', '3P'] });
    // 型式の一部（A で終わる型式）は電流とみなさない
    expect(splitAmp(['cp30-ba']).amp).toBeUndefined();
  });

  it('定格電流は、その値以上でいちばん小さい選択肢を選ぶ（範囲の外は選べない）', () => {
    const nf63 = def('mitsubishi.nf63-cv.3p');
    expect(ampPick(nf63, 50)).toEqual({ key: 'ratedCurrent', value: 50 });
    expect(ampPick(nf63, 45)).toEqual({ key: 'ratedCurrent', value: 50 });
    expect(ampPick(nf63, 100)).toBeUndefined();
    expect(ampParams(nf63, 50)).toEqual({ ratedCurrent: 50 });
    expect(ampLabel(nf63, 50)).toBe('50A');
    expect(ampParams(nf63, undefined)).toBeUndefined();
  });

  it('サーマルリレーは、その電流に整定できる呼び（0.8〜1.2 倍）のうち、いちばん近いものを選ぶ', () => {
    const th = def('mitsubishi.th-t25');
    // 29A のモーターのスターデルタ始動（巻線の電流 16.7A）は、呼び 15（12〜18A）
    expect(ampPick(th, 16.7)).toEqual({ key: 'heater', value: 15 });
    expect(ampPick(th, 3.6)?.value).toBe(3.6);
    // 整定できる呼びがない電流は選べない
    expect(ampPick(th, 40)).toBeUndefined();
    expect(fitsAmp(th, 40)).toBe(false);
  });

  it('電磁接触器は、主接点の定格がその電流以上の機種（電磁開閉器は、ヒーターが合っても主接点が足りなければ合わない）', () => {
    expect(mainRating(def('mitsubishi.s-t21.ac200v'))).toBe(25);
    expect(fitsAmp(def('mitsubishi.s-t21.ac200v'), 17)).toBe(true);
    expect(fitsAmp(def('mitsubishi.s-t10.ac200v'), 17)).toBe(false);
    expect(ampLabel(def('mitsubishi.s-t21.ac200v'), 17)).toBe('主接点 25A');
    expect(ampParams(def('mitsubishi.s-t21.ac200v'), 17)).toBeUndefined();
    // MSO-T10 の主接点は 11A。ヒーター呼び 15 は 17A に整定できるが、主接点が足りない
    expect(fitsAmp(def('mitsubishi.mso-t10.ac200v'), 17)).toBe(false);
    expect(fitsAmp(def('mitsubishi.mso-t10.ac200v'), 9)).toBe(true);
  });

  it('置く機種: 既定が合えば既定。合わなければ、同じメーカーで、その電流にいちばん近い機種（端子の数が同じもの）', () => {
    const mccb = family('mccb');
    expect(pickForAmp(mccb.members, 20, prefer('mccb'))?.type).toBe(prefer('mccb').type);
    expect(pickForAmp(mccb.members, 50, prefer('mccb'))?.type).toBe('mitsubishi.nf63-cv.3p');
    expect(pickForAmp(mccb.members, 100, prefer('mccb'))?.type).toBe('mitsubishi.nf125-sv.3p');
    expect(pickForAmp(family('elb').members, 50, prefer('elb'))?.type).toBe('mitsubishi.nv63-cv.3p');
    expect(pickForAmp(family('mc').members, 50, prefer('mc'))?.type).toBe('mitsubishi.s-t50.ac200v');
    // 合う機種がなければ undefined
    expect(pickForAmp(family('cp').members, 300, prefer('cp'))).toBeUndefined();
  });
});
