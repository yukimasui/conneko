import { LINK_TYPE, AIR_LINK_TYPE } from '../model/ops';

/** つなぎ先を調べるのに使う、電線（エッジ）の最小限の形 */
export interface PeerEdge {
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  data?: { wireNo?: string };
}

/** つなぎ先を調べるのに使う、機器（ノード）の最小限の形 */
export interface PeerNode {
  id: string;
  data: { deviceType: string; params?: Record<string, unknown> };
}

/**
 * 端子につないだ電線の相手を、文字にする（インスペクタの端子表に出す）。
 * 例: 「PB1.2・PB2.3（101）」。線番ごとにまとめ、相手がリンクなら「〈R2〉」と名前で書く。
 * 接点の端子（13・14 など）の「どちらが電源側か」を、つなぎ先から読み取れるようにするためのもの。
 */
export function terminalPeers(deviceId: string, terminalId: string, edges: readonly PeerEdge[], nodes: readonly PeerNode[]): string {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const nameOf = (id: string, handle: string | null | undefined) => {
    const n = byId.get(id);
    if (n && (n.data.deviceType === LINK_TYPE || n.data.deviceType === AIR_LINK_TYPE)) return `〈${String(n.data.params?.name ?? id)}〉`;
    return handle ? `${id}.${handle}` : id;
  };
  const groups = new Map<string, string[]>();
  for (const e of edges) {
    const peer =
      e.source === deviceId && e.sourceHandle === terminalId
        ? nameOf(e.target, e.targetHandle)
        : e.target === deviceId && e.targetHandle === terminalId
          ? nameOf(e.source, e.sourceHandle)
          : undefined;
    if (!peer) continue;
    const no = e.data?.wireNo ?? '';
    const list = groups.get(no) ?? [];
    if (!list.includes(peer)) list.push(peer);
    groups.set(no, list);
  }
  return [...groups].map(([no, names]) => `${names.join('・')}${no ? `（${no}）` : ''}`).join('、');
}
