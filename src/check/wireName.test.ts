import { describe, expect, it } from 'vitest';
import { wireName } from './wireName';

describe('指摘の文での電線の呼び方', () => {
  const from = { device: 'ELB1', terminal: '2' };
  const to = { device: 'MC1', terminal: '1/L1' };
  it('線番があれば線番と端子、なければ端子だけ（電線 ID は出さない）', () => {
    expect(wireName({ wireNo: 'R1', from, to })).toBe('R1（ELB1.2 – MC1.1/L1）');
    expect(wireName({ from, to })).toBe('ELB1.2 – MC1.1/L1');
  });
});
