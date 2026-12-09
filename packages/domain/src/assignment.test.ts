import { describe, expect, it } from 'vitest';

import { minCostMaxMatching } from './assignment.js';

describe('minCostMaxMatching', () => {
  it('pairs as many as possible before looking at cost', () => {
    // a can take x or y, b only x: the cheap a→x would leave b alone.
    const result = minCostMaxMatching([
      { left: 'a', right: 'x', cost: 0 },
      { left: 'a', right: 'y', cost: 10 },
      { left: 'b', right: 'x', cost: 5 },
    ]);
    expect([...result].sort()).toEqual([
      ['a', 'y'],
      ['b', 'x'],
    ]);
  });

  it('picks the cheapest of the complete pairings', () => {
    const result = minCostMaxMatching([
      { left: 'a', right: 'x', cost: 1 },
      { left: 'a', right: 'y', cost: 1 },
      { left: 'b', right: 'x', cost: 1000 },
      { left: 'b', right: 'y', cost: 1 },
    ]);
    expect([...result].sort()).toEqual([
      ['a', 'x'],
      ['b', 'y'],
    ]);
  });

  it('handles longer augmenting paths and leaves the unpairable alone', () => {
    const result = minCostMaxMatching([
      { left: 'a', right: 'x', cost: 0 },
      { left: 'b', right: 'x', cost: 0 },
      { left: 'b', right: 'y', cost: 3 },
      { left: 'c', right: 'y', cost: 0 },
      { left: 'c', right: 'z', cost: 7 },
      { left: 'd', right: 'x', cost: 0 },
    ]);
    expect(result.size).toBe(3);
    expect(new Set(result.values()).size).toBe(3);
    expect(result.get('a') ?? result.get('d')).toBe('x');
    expect(result.get('b')).toBe('y');
    expect(result.get('c')).toBe('z');
  });

  it('returns nothing without edges', () => {
    expect(minCostMaxMatching([]).size).toBe(0);
  });
});
