// Best times, kept in the browser for each race length and difficulty.

import type { ChoiceStorage } from './choices';

const STORAGE_KEY = 'circus-maximus.best';

/** Times in seconds, for each "laps:difficulty". */
export type Bests = Record<string, number>;

function key(laps: number, difficulty: string): string {
  return `${laps}:${difficulty}`;
}

/** Every best time. */
export function allBests(storage: ChoiceStorage | null): Bests {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (typeof parsed !== 'object' || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0,
      ),
    );
  } catch {
    return {};
  }
}

/** The best time so far for this race length and difficulty, or null. */
export function bestTime(storage: ChoiceStorage | null, laps: number, difficulty: string): number | null {
  return allBests(storage)[key(laps, difficulty)] ?? null;
}

export interface RecordResult {
  /** The best time before this race, or null if this was the first. */
  previous: number | null;
  /** Whether this race set a new best. */
  isBest: boolean;
}

/** Records a finishing time, keeping it if it is the best so far. */
export function recordTime(
  storage: ChoiceStorage | null,
  laps: number,
  difficulty: string,
  time: number,
): RecordResult {
  const previous = bestTime(storage, laps, difficulty);
  const isBest = previous === null || time < previous;
  if (isBest) keepFaster(storage, { [key(laps, difficulty)]: time });
  return { previous, isBest };
}

/** Forgets every best time. */
export function forgetBests(storage: Storage): void {
  storage.removeItem(STORAGE_KEY);
}

/** Puts times together with those already here, keeping the faster of each. */
export function keepFaster(storage: ChoiceStorage | null, times: Bests): void {
  const bests = allBests(storage);
  for (const [race, time] of Object.entries(times)) bests[race] = Math.min(time, bests[race] ?? time);
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(bests));
  } catch {
    // Storage full or blocked: the record just isn't kept.
  }
}
