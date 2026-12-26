import { describe, expect, it } from 'vitest';
import { apply, blank, diff, view } from '../../kit/src/sync/merge.ts';
import { fromPlain, KINDS, toPlain, type Shared } from './shared';

/** Two devices change the same shared data without seeing each other's change. */
function meet(start: Shared, a: Shared, b: Shared): Shared {
  const state = blank();
  const batch = (device: string, at: number, changes: ReturnType<typeof diff>) => ({ device, n: 1, v: 1, at, changes });
  apply(state, batch('s', 1, diff(view(state.records, KINDS), toPlain(start), KINDS)));
  const seen = view(state.records, KINDS);
  const changes = [a, b].map((data) => diff(seen, toPlain(data, seen.data), KINDS));
  changes.forEach((change, i) => apply(state, batch(`d${i}`, 2 + i, change)));
  return fromPlain(view(state.records, KINDS).data);
}

describe('shared data', () => {
  it('comes back as it was', () => {
    const data: Shared = { bests: { '7:hard': 120.5 }, choices: { faction: 'veneta', difficulty: 'hard' } };
    expect(fromPlain(toPlain(data))).toEqual(data);
  });

  it('keeps the faster time, whichever arrives last', () => {
    const start = { bests: { '7:normal': 130 } };
    expect(meet(start, { bests: { '7:normal': 110 } }, { bests: { '7:normal': 120 } }).bests).toEqual({ '7:normal': 110 });
    expect(meet(start, { bests: { '7:normal': 120 } }, { bests: { '7:normal': 110 } }).bests).toEqual({ '7:normal': 110 });
  });

  it('is not undone by a device with slower times, or without some', () => {
    const shared = toPlain({ bests: { '3:easy': 50, '7:normal': 110 }, choices: { faction: 'albata' } });
    const next = toPlain({ bests: { '7:normal': 125 } }, shared);
    expect(next).toEqual(shared);
  });

  it('ignores choices it does not know', () => {
    const plain = { choices: { choices: { faction: 'purpurea', difficulty: 'mad' } }, best: {} };
    expect(fromPlain(plain)).toEqual({ bests: {}, choices: {} });
  });
});
