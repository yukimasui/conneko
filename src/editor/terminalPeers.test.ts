import { describe, expect, it } from 'vitest';
import { terminalPeers } from './terminalPeers';

const nodes = [
  { id: 'MC1', data: { deviceType: 'mitsubishi.s-t10.ac200v' } },
  { id: 'PB1', data: { deviceType: 'fuji.ar22f0r-11' } },
  { id: 'PB2', data: { deviceType: 'fuji.ar22f0r-11' } },
  { id: 'LK1', data: { deviceType: 'generic.link', params: { name: 'R2' } } },
];
const edge = (source: string, sourceHandle: string, target: string, targetHandle: string, wireNo?: string) => ({ source, sourceHandle, target, targetHandle, data: { wireNo } });

describe('端子のつなぎ先', () => {
  const edges = [edge('PB1', '2', 'MC1', '13', '101'), edge('MC1', '13', 'PB2', '3', '101'), edge('MC1', '14', 'PB2', '4', '102'), edge('LK1', 'T', 'PB1', '1', 'R2'), edge('MC1', 'A1', 'PB2', '4')];

  it('相手の端子を、線番ごとにまとめて書く（電線の向きは問わない）', () => {
    expect(terminalPeers('MC1', '13', edges, nodes)).toBe('PB1.2・PB2.3（101）');
    expect(terminalPeers('MC1', '14', edges, nodes)).toBe('PB2.4（102）');
  });

  it('相手がリンクなら、リンクの名前で書く。線番のない電線は、相手だけ', () => {
    expect(terminalPeers('PB1', '1', edges, nodes)).toBe('〈R2〉（R2）');
    expect(terminalPeers('MC1', 'A1', edges, nodes)).toBe('PB2.4');
  });

  it('つないでいない端子は空', () => {
    expect(terminalPeers('MC1', 'A2', edges, nodes)).toBe('');
  });
});
