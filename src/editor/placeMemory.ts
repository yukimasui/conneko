/**
 * 機器を置いたときの記憶（最近使った機器・ファミリーごとに前に選んだ機種・パレットの折りたたみ）。
 * 閲覧者ごとの便利機能としてブラウザに保存する（図面データではない。保存できなくても動く）。
 * パレットとクイック追加で同じものを使う。
 */
import { useCallback, useState } from 'react';
import { familyOf } from '../devices/families';
import type { DeviceCategory } from '../devices/types';

export const RECENT_LIMIT = 8;
const STORAGE_KEY = 'conneko.palette';

export interface PlaceMemory {
  /** パレットで閉じている分類 */
  collapsed: DeviceCategory[];
  /** 最近置いた機種（新しい順） */
  recent: string[];
  /** ファミリーごとに最後に選んだ機種（次に置くときの既定にする） */
  last: Record<string, string>;
}

export function loadPlaceMemory(): PlaceMemory {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<PlaceMemory>;
    return { collapsed: v.collapsed ?? [], recent: v.recent ?? [], last: v.last ?? {} };
  } catch {
    return { collapsed: [], recent: [], last: {} };
  }
}

function savePlaceMemory(v: PlaceMemory) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(v));
  } catch {
    // 保存できない環境では何もしない
  }
}

/** 置いた機種を「最近使った機器」とファミリーの既定に覚えた記憶を返す */
export function rememberType(mem: PlaceMemory, type: string, family = familyOf(type)?.id): PlaceMemory {
  return {
    ...mem,
    recent: [type, ...mem.recent.filter((t) => t !== type)].slice(0, RECENT_LIMIT),
    last: family ? { ...mem.last, [family]: type } : mem.last,
  };
}

/** 置いたときの記憶を持つフック。update は丸ごと差し替え、remember は置いた機種を覚える */
export function usePlaceMemory() {
  const [mem, setMem] = useState<PlaceMemory>(loadPlaceMemory);
  const update = useCallback((next: PlaceMemory) => {
    setMem(next);
    savePlaceMemory(next);
  }, []);
  const remember = useCallback((type: string) => {
    setMem((cur) => {
      const next = rememberType(cur, type);
      savePlaceMemory(next);
      return next;
    });
  }, []);
  return { mem, update, remember };
}
