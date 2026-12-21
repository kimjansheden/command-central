import { describe, expect, it } from 'vitest';
import { indexUsage } from './threadUsage';

const row = {
  id: 'root',
  parent: null,
  tokens: 30,
  credits: 3,
  usd: 0.1,
  weight: 1,
};
const sample = {
  version: 1,
  provider: 'codex',
  asOf: 701000,
  window: { reset: 800000, observed: 701000, used: 50 },
  threads: [
    row,
    {
      ...row,
      id: 'child',
      parent: 'root',
      weight: 2,
      usd: null,
      fallback: true,
    },
    { ...row, id: 'nested', parent: 'child', weight: 3 },
    { ...row, id: 'other', weight: 4 },
  ],
};
describe('local usage per thread', () => {
  it('counts descendants once and uses the entire local provider window', () => {
    const get = indexUsage(sample, 'codex', 702000);
    const usage = get('root')!;
    expect(usage.parts.map((p) => [p.depth, p.weekly])).toEqual([
      [0, 5],
      [1, 10],
      [2, 15],
    ]);
    expect(usage.parts[1]?.usd).toBeNull();
    expect(usage.fallback).toBe(true);
    expect(get('child')?.parts).toHaveLength(2);
    expect(get('missing')).toBeUndefined();
  });
  it('keeps totals after reset without reporting a stale or fabricated percentage', () => {
    expect(indexUsage(sample, 'codex', 800000)('root')?.parts[0]).toMatchObject(
      { credits: 3, weekly: null },
    );
    expect(
      indexUsage({ ...sample, window: null }, 'codex', 702000)('root')?.reset,
    ).toBeNull();
  });
  it('rejects duplicate IDs, invalid numbers and mismatched providers', () => {
    expect(() =>
      indexUsage({ ...sample, threads: [row, row] }, 'codex', 702000),
    ).toThrow();
    expect(() =>
      indexUsage(
        { ...sample, threads: [{ ...row, usd: -1 }] },
        'codex',
        702000,
      ),
    ).toThrow();
    expect(() => indexUsage(sample, 'claude', 702000)).toThrow();
  });
  it('terminates on cyclic parent links and omits unrelated report fields', () => {
    const lookup = indexUsage(
      { ...sample, threads: [{ ...row, parent: 'root', title: 'example' }] },
      'codex',
      702000,
    );
    expect(lookup('root')?.parts).toHaveLength(1);
    expect(lookup('root')?.parts[0]).not.toHaveProperty('title');
  });
});
