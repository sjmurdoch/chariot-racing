import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fromFile, toFile, type Saved } from './your-data';

const saved: Saved = {
  bests: { '7:normal': 121.5, '3:hard': 60 },
  choices: { faction: 'veneta', difficulty: 'hard', sound: false },
};

describe('exported data', () => {
  it('comes back as it was', () => {
    expect(fromFile(toFile(saved))).toEqual(saved);
  });

  it('can be read from every released version', () => {
    const v1 = readFileSync(new URL('../../tests/fixtures/export-v1.json', import.meta.url), 'utf8');
    expect(fromFile(v1)).toEqual(saved);
  });

  it('is refused if it is something else, and cleaned if it is damaged', () => {
    expect(() => fromFile('{}')).toThrow('not an export from this app');
    expect(() => fromFile('{"app":"cusp","version":1,"data":{}}')).toThrow('another app');
    expect(() => fromFile('{"app":"chariot-racing","version":2,"data":{}}')).toThrow('newer version');
    const odd = { bests: { '7:normal': -1, x: 5, '3:easy': 'fast' }, choices: { faction: 'purpurea' } };
    const text = JSON.stringify({ app: 'chariot-racing', version: 1, data: odd });
    expect(fromFile(text)).toEqual({ bests: {}, choices: {} });
  });
});
