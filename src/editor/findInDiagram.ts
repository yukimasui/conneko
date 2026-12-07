/**
 * 図面の中を探す（Ctrl+F）。機器（機器名・コメント・機種の名前・型式・リンクの名前）と電線（線番）を検索語で探して並べる。
 * React に依存しない。
 */
import type { DeviceDefinition } from '../devices/types';
import { deviceModel } from '../devices/types';
import { sheetOf, sheetsOf, type Diagram } from '../model/diagram';
import { norm } from './paletteSearch';

type DefLookup = (type: string) => DeviceDefinition | undefined;

export interface FindHit {
  kind: 'device' | 'wire';
  /** 機器名・電線 ID */
  id: string;
  /** 一覧に大きく出す文字（機器名・線番） */
  title: string;
  /** 小さく出す説明（機種・コメント、電線の両端） */
  detail: string;
  /** あるシートの ID と名前 */
  sheet: string;
  sheetName: string;
}

/** 一覧に出す件数の上限 */
export const FIND_LIMIT = 60;

/**
 * 検索語（空白区切りはすべてを含むもの）に合う機器と電線を、合い方のよい順に返す。
 * 機器名・線番がそのまま一致 → 先頭が一致 → 一部が一致 → コメント・機種などに一致、の順。同じなら図面の順
 */
export function findInDiagram(d: Diagram, query: string, lookup: DefLookup, limit = FIND_LIMIT): FindHit[] {
  const words = query.split(/\s+/).map(norm).filter(Boolean);
  if (!words.length) return [];
  const sheets = sheetsOf(d);
  const sheetName = (id: string) => sheets.find((s) => s.id === id)?.name ?? id;
  const sheetIndex = new Map(sheets.map((s, i) => [s.id, i]));
  const byId = new Map(d.devices.map((x) => [x.id, x]));

  /** 主な名前（機器名・線番）への合い方: 0 そのまま、1 先頭、2 一部、3 ほかの欄だけ。合わなければ -1 */
  const rank = (primary: string[], rest: string[]): number => {
    const p = primary.map(norm).filter(Boolean);
    const all = [...p, ...rest.map(norm).filter(Boolean)].join('\n');
    if (!words.every((w) => all.includes(w))) return -1;
    const w = words[0];
    if (p.some((x) => x === w)) return 0;
    if (p.some((x) => x.startsWith(w))) return 1;
    if (p.some((x) => x.includes(w))) return 2;
    return 3;
  };

  const scored: { hit: FindHit; rank: number; order: number }[] = [];
  d.devices.forEach((x, i) => {
    const def = lookup(x.type);
    const link = def?.netLabel ? String(x.params?.[def.netLabel.param] ?? '').trim() : '';
    const model = def ? deviceModel(def, x.params) : x.type;
    const r = rank([x.id, link], [x.note ?? '', def?.name ?? '', model, def?.model ?? '', def?.maker ?? '']);
    if (r < 0) return;
    const sheet = sheetOf(d, x);
    scored.push({
      hit: {
        kind: 'device',
        id: x.id,
        title: link ? `${x.id}「${link}」` : x.id,
        detail: [def?.name, model !== def?.name ? model : '', x.note ? `― ${x.note}` : ''].filter(Boolean).join(' '),
        sheet,
        sheetName: sheetName(sheet),
      },
      rank: r,
      order: (sheetIndex.get(sheet) ?? 0) * 1e6 + i,
    });
  });
  d.wires.forEach((w, i) => {
    const no = (w.wireNo ?? '').trim();
    if (!no) return;
    const r = rank([no], []);
    if (r < 0) return;
    const src = byId.get(w.from.device);
    const sheet = src ? sheetOf(d, src) : sheets[0].id;
    scored.push({
      hit: {
        kind: 'wire',
        id: w.id,
        title: `線番 ${no}`,
        detail: `${w.from.device}.${w.from.terminal} ↔ ${w.to.device}.${w.to.terminal}`,
        sheet,
        sheetName: sheetName(sheet),
      },
      rank: r,
      // 機器のあとに並べる
      order: 1e9 + (sheetIndex.get(sheet) ?? 0) * 1e6 + i,
    });
  });
  return scored
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .slice(0, limit)
    .map((s) => s.hit);
}
