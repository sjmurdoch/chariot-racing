// Sharing the player's faction, difficulty and best times between their
// devices. The browser's storage stays what the game reads, so nothing waits
// for this: two sets of best times can always be put together, by keeping the
// faster of each. Whether there is sound is up to each device.

import type { Host } from '../../kit/src/sync/host.ts';
import { wasOn, watchLinks, type Link } from '../../kit/src/sync/link.ts';
import type { Kinds, Plain } from '../../kit/src/sync/merge.ts';
import { isFactionId } from '../sim/factions';
import { isDifficulty, type Choices, type ChoiceStorage } from './choices';
import { allBests, keepFaster, type Bests } from './records';

const RELAY = 'https://sync.dcs2002.org';

export const KINDS: Kinds = {
  choices: {},
  best: { time: { safest: (times: number[]) => Math.min(...times) } },
};

type SharedChoices = Partial<Pick<Choices, 'faction' | 'difficulty'>>;
export interface Shared {
  bests: Bests;
  /** Only when the player has just chosen; otherwise what is already shared stays. */
  choices?: SharedChoices;
}

/** Never replaces a shared time with a slower one, or leaves one out. */
export function toPlain({ bests, choices }: Shared, shared: Plain = {}): Plain {
  const best: Plain[string] = { ...shared.best };
  for (const [race, time] of Object.entries(bests)) {
    const id = `best:${race}`;
    if (!(best[id]?.time <= time)) best[id] = { time };
  }
  return {
    best,
    choices: choices ? { choices: { ...shared.choices?.choices, ...choices } } : (shared.choices ?? {}),
  };
}

export function fromPlain(plain: Plain): Shared {
  const { faction, difficulty } = plain.choices?.choices ?? {};
  const choices: SharedChoices = {};
  if (typeof faction === 'string' && isFactionId(faction)) choices.faction = faction;
  if (typeof difficulty === 'string' && isDifficulty(difficulty)) choices.difficulty = difficulty;
  const bests = Object.entries(plain.best ?? {}).flatMap(([id, { time }]): [string, number][] =>
    time > 0 ? [[id.slice('best:'.length), time]] : [],
  );
  return { bests: Object.fromEntries(bests), choices };
}

export interface Sharing {
  /** The player chose something, which has been saved here. */
  chose(choices: Choices): void;
  /** A best time has been saved here. */
  raced(): void;
  isOn(): boolean;
  /** Stops sharing, and forgets the copy that sync keeps here. */
  leave(): Promise<void>;
}

/** Fills `section`, and calls `reveal` when a link should bring the player to it. */
export function setUpSharing(options: {
  storage: ChoiceStorage | null;
  section: HTMLElement;
  choices(): Choices;
  /** Chosen on another device. */
  received(choices: SharedChoices): void;
  reveal(): void;
}): Sharing {
  const { storage, section } = options;
  const body = section.querySelector<HTMLElement>('.sync')!;
  let host: Host<Shared> | undefined;
  let opening: Promise<void> | undefined;

  const mine = (): Shared => {
    const { faction, difficulty } = options.choices();
    return { bests: allBests(storage), choices: { faction, difficulty } };
  };
  const send = (data: Shared) => {
    // Kept in this browser whatever happens here, and sent again when next opened.
    if (host?.on) host.save(data).catch((error: unknown) => console.warn('not shared: %s', error));
  };

  const start = async (link?: Link): Promise<void> => {
    try {
      const { openSync } = await import('../../kit/src/sync/host.ts');
      host = await openSync<Shared>(
        {
          app: 'chariot-racing',
          version: 1,
          kinds: KINDS,
          relay: RELAY,
          toPlain,
          fromPlain,
          current: mine,
          isEmpty: ({ bests }) => Object.keys(bests).length === 0,
          describe({ bests }) {
            const n = Object.keys(bests).length;
            return n === 1 ? '1 best time' : `${n} best times`;
          },
          combine: async (here, there) => ({ bests: { ...there.bests, ...here.bests }, choices: there.choices }),
          show({ bests, choices = {} }) {
            keepFaster(storage, bests);
            options.received(choices);
          },
          forget() {},
          keep: ({ bests }) => keepFaster(storage, bests),
          exportCopy() {},
        },
        link,
      );
      // A time may have been set while sync could not be opened.
      send({ bests: allBests(storage) });
      body.replaceChildren(host.section);
    } catch (error) {
      console.warn('sync could not be opened: %s', error);
      body.textContent = 'Sync can’t be opened on this device just now. The game still works.';
    }
  };
  const open = (link?: Link) => (opening ??= start(link));

  body.querySelector('button')!.addEventListener('click', () => void open());
  // Typing a name must not steer the chariot.
  section.addEventListener('keydown', (event) => {
    if (event.target instanceof HTMLInputElement && event.code !== 'Escape') event.stopPropagation();
  });
  const link = watchLinks('chariot-racing', (found) => {
    if (host) host.follow(found);
    else void open(found);
    options.reveal();
  });
  if (link || wasOn('chariot-racing')) void open(link);
  if (link) options.reveal();

  return {
    chose: ({ faction, difficulty }) => send({ bests: {}, choices: { faction, difficulty } }),
    raced: () => send({ bests: allBests(storage) }),
    isOn: () => host?.on ?? wasOn('chariot-racing'),
    async leave() {
      await opening;
      if (host?.on) await host.leave();
      else if (wasOn('chariot-racing')) throw new Error('sync could not be opened');
    },
  };
}
