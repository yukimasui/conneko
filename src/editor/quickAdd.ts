/**
 * クイック追加（キャンバスの上で打って置く窓）の候補を決める処理。React に依存しない。
 * 機器の検索はパレットと同じ searchEntries（通称・略号の言い換えつき）を使う。
 */
import type { DeviceFamily } from '../devices/families';
import { resolveDevice } from '../devices/resolve';
import type { DeviceDefinition } from '../devices/types';
import { norm, score, searchEntries, type Entry } from './paletteSearch';

/**
 * 機器のほかに窓に出す候補（回路テンプレートなど、あとから足すもの）。
 * group が見出しになる。選ばれたら呼び出し側の onPickExtra(id, 位置) が呼ばれる
 */
export interface QuickExtra {
  id: string;
  name: string;
  /** 名前の下に出す説明 */
  detail?: string;
  /** 検索に使う別名・語 */
  keywords: string[];
  /** 見出し（例: 回路テンプレート） */
  group: string;
}

export type QuickRow =
  | {
      kind: 'device';
      key: string;
      /** 見出し */
      section: string;
      family: DeviceFamily;
      /** Enter で置く機種 */
      def: DeviceDefinition;
      /** 型式で検索に合った機種（行に「型式で一致」と分かるよう出す） */
      hit?: DeviceDefinition;
    }
  | { kind: 'extra'; key: string; section: string; extra: QuickExtra };

/** 何も打っていないときに出す、よく使うファミリー（盤の主回路 → 制御 → 現場機器の順） */
export const POPULAR_FAMILIES = [
  'power-source',
  'elb',
  'mccb',
  'cp',
  'mc',
  'thr',
  'dc-psu',
  'relay',
  'terminal-block',
  'plc-cpu-keyence',
  'mil-terminal',
  'pushbutton',
  'lamp',
  'proximity',
  'photo',
  'motor',
  'name:リンク',
];

export const RECENT_SECTION = '最近使った機器';
export const POPULAR_SECTION = 'よく使う機器';
export const RESULT_SECTION = '機器';
export const MORE_SECTION = '機器（ほかの候補）';
/** 追加の候補（回路テンプレート）にも合うとき、その前に出す機器の数。残りの機器は追加の候補の後ろに回す（追加の候補が一覧の下に隠れないように） */
export const DEVICES_BEFORE_EXTRAS = 4;

/** 検索語に分ける（空白区切り） */
export const splitWords = (q: string) => q.trim().split(/\s+/).filter(Boolean);

/** ファミリーを置くときの機種（前に選んだ機種 → 図面に合わせた既定 → 既定 → 先頭） */
export function placeDefault(family: DeviceFamily, last: Record<string, string>, hint: Record<string, string> = {}): DeviceDefinition {
  const find = (type: string | undefined) => (type ? family.members.find((d) => d.type === type) : undefined);
  return find(last[family.id]) ?? find(hint[family.id]) ?? find(family.defaultType) ?? family.members[0];
}

/**
 * 図面に合わせた既定の機種（ファミリー ID → 機種）。前に選んだ機種がないファミリーで、ファミリーの既定より先に使う。
 * - DC の電源がなく AC の電源だけがある図面（AC200V の操作回路だけの始動盤など）では、表示灯は AC のもの
 */
export function contextDefaults(defs: Iterable<DeviceDefinition>): Record<string, string> {
  let ac = false;
  let dc = false;
  for (const def of defs) {
    for (const t of resolveDevice(def, {}).terminals) {
      if (t.supply?.system === 'DC') dc = true;
      else if (t.supply?.system === 'AC') ac = true;
    }
  }
  return ac && !dc ? { lamp: 'generic.pilot-lamp.ac' } : {};
}

/** 追加の候補を検索語で探す（すべての語が名前・別名・説明・見出しのどれかに含まれるもの。名前に合うものを先に） */
export function searchExtras(extras: QuickExtra[], words: string[]): QuickExtra[] {
  const ws = words.map(norm).filter(Boolean);
  if (!ws.length) return [];
  return extras
    .map((x, i) => {
      const name = norm(x.name);
      const rest = norm([...x.keywords, x.detail ?? '', x.group].join(' '));
      let s = 0;
      for (const w of ws) {
        if (name.includes(w)) s += 2;
        else if (rest.includes(w)) s += 1;
        else return { x, s: 0, i };
      }
      return { x, s, i };
    })
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((r) => r.x);
}

interface RowsOptions {
  query: string;
  families: DeviceFamily[];
  /** ファミリーごとに前に選んだ機種 */
  last: Record<string, string>;
  /** 図面に合わせた既定の機種（contextDefaults） */
  hint?: Record<string, string>;
  /** 最近置いた機種（新しい順） */
  recent: string[];
  extras?: QuickExtra[];
  /** 機器の候補の最大数 */
  limit?: number;
}

/**
 * 窓に出す候補。
 * - 何も打っていないとき: 最近使った機器（その機種）と、よく使うファミリー（前に選んだ機種）
 * - 打ったとき: 合う機器（パレットの一覧に出さない装着用の部品は後ろ）と、合う追加の候補（見出しごと）。
 *   機器が多いときは、先頭の数件 → 追加の候補 → 残りの機器の順にする（先頭は機器のままなので、Enter で置くものは変わらない）
 */
export function quickAddRows({ query, families, last, hint = {}, recent, extras = [], limit = 30 }: RowsOptions): QuickRow[] {
  const words = splitWords(query);
  if (!words.length) {
    const rows: QuickRow[] = [];
    const seen = new Set<string>();
    for (const type of recent) {
      const family = families.find((f) => f.members.some((m) => m.type === type));
      const def = family?.members.find((m) => m.type === type);
      if (!family || !def || seen.has(family.id)) continue;
      seen.add(family.id);
      rows.push({ kind: 'device', key: `r:${type}`, section: RECENT_SECTION, family, def });
    }
    for (const id of POPULAR_FAMILIES) {
      const family = families.find((f) => f.id === id);
      if (!family || seen.has(id)) continue;
      seen.add(id);
      rows.push({ kind: 'device', key: `p:${id}`, section: POPULAR_SECTION, family, def: placeDefault(family, last, hint) });
    }
    return rows;
  }
  const entries: Entry[] = families.map((family) => ({ family, members: family.members, def: placeDefault(family, last, hint) }));
  const found = searchEntries(entries, words);
  // 装着用の部品（PLC の増設ユニットなど）は、単独で置くことが少ないので後ろに回す
  const ordered = [...found.filter((e) => !e.family.hidden), ...found.filter((e) => e.family.hidden)].slice(0, limit);
  const hits = searchExtras(extras, words);
  // 追加の候補にも合うときは、機器の先頭の数件だけを前に出す
  const head = hits.length && ordered.length > DEVICES_BEFORE_EXTRAS ? DEVICES_BEFORE_EXTRAS : ordered.length;
  const deviceRow = (e: (typeof ordered)[number], section: string): QuickRow => ({
    kind: 'device',
    key: `d:${e.family.id}`,
    section,
    family: e.family,
    def: e.def,
    ...(e.hit ? { hit: e.hit } : {}),
  });
  const rows: QuickRow[] = ordered.slice(0, head).map((e) => deviceRow(e, RESULT_SECTION));
  // 見出しが続くよう、追加の候補は見出しの出てきた順にまとめる（見出しの中は合う順）
  const groups = [...new Set(hits.map((x) => x.group))];
  for (const g of groups) {
    for (const x of hits.filter((h) => h.group === g)) rows.push({ kind: 'extra', key: `x:${x.id}`, section: x.group, extra: x });
  }
  rows.push(...ordered.slice(head).map((e) => deviceRow(e, MORE_SECTION)));
  return rows;
}

/**
 * ファミリーの機種の一覧（→ で開く）。打った語で絞り込み、合う度合いの高い順（同じなら型式順）に並べる
 */
export function variantRows(family: DeviceFamily, query: string): DeviceDefinition[] {
  const words = splitWords(query);
  if (!words.length) return family.members;
  return family.members
    .map((d, i) => ({ d, s: score(d, family, words), i }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.d);
}

/** 見出しごとにまとめる（行の順は保つ） */
export function groupRows<T extends { section: string }>(rows: T[]): { section: string; rows: { row: T; index: number }[] }[] {
  const out: { section: string; rows: { row: T; index: number }[] }[] = [];
  rows.forEach((row, index) => {
    const g = out.find((x) => x.section === row.section);
    if (g) g.rows.push({ row, index });
    else out.push({ section: row.section, rows: [{ row, index }] });
  });
  return out;
}
