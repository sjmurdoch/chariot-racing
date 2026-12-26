// "Your data" on the About screen: export, import and delete everything.
//
// The file is in the kit's format, with a version, so that a later version of
// the game can still read it. What is saved in the browser keeps its own names.

import { createStore, DataError, type DataFormat } from '../../kit/src/data.ts';
import { ask, make } from '../../kit/src/dom.ts';
import { isFactionId } from '../sim/factions';
import { isDifficulty, type Choices } from './choices';
import type { Bests } from './records';

export interface Saved {
  bests: Bests;
  choices: Partial<Pick<Choices, 'faction' | 'difficulty' | 'sound'>>;
}

export const format: DataFormat<Saved> = {
  app: 'chariot-racing',
  version: 1,
  migrations: {},
  validate(data) {
    const { bests, choices } = data as { bests?: unknown; choices?: Record<string, unknown> };
    if (typeof bests !== 'object' || bests === null) throw new Error('no best times');
    const { faction, difficulty, sound } = choices ?? {};
    return {
      bests: Object.fromEntries(
        Object.entries(bests).filter(
          ([race, time]) => /^\d+:\w+$/.test(race) && Number.isFinite(time) && time > 0,
        ),
      ) as Bests,
      choices: {
        ...(typeof faction === 'string' && isFactionId(faction) && { faction }),
        ...(typeof difficulty === 'string' && isDifficulty(difficulty) && { difficulty }),
        ...(typeof sound === 'boolean' && { sound }),
      },
    };
  },
};

const files = createStore(format, { getItem: () => null, setItem() {} } as unknown as Storage);
export const toFile = (saved: Saved): string => files.exportText(saved);
export const fromFile = (text: string): Saved => files.readExport(text).data;

const times = (bests: Bests): string => {
  const n = Object.keys(bests).length;
  return n === 1 ? '1 best time' : `${n} best times`;
};

export function setUpYourData(
  section: HTMLElement,
  options: {
    current(): Saved;
    /** Adds what was in a file to what is here. */
    add(saved: Saved): void;
    shared(): boolean;
    /** Deletes it all here, and stops sharing it. */
    remove(): Promise<void>;
  },
): void {
  const status = make('p');
  status.setAttribute('role', 'status');
  const say = (text: string) => (status.textContent = text);

  const save = () => {
    const url = URL.createObjectURL(new Blob([toFile(options.current())], { type: 'application/json' }));
    make('a', { href: url, download: `chariot-racing-${new Date().toISOString().slice(0, 10)}.json` }).click();
    // Revoking at once can cancel the download.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    say(`Exported ${times(options.current().bests)}. Check that the file has been saved.`);
  };

  const file = make('input', { type: 'file', accept: '.json,application/json', hidden: true });
  file.addEventListener('change', async () => {
    const text = await file.files?.[0]?.text();
    file.value = ''; // so that choosing the same file again is noticed
    if (text === undefined) return;
    try {
      const saved = fromFile(text);
      options.add(saved);
      say(`Imported ${times(saved.bests)}. Where there were two for the same race, the faster is kept.`);
    } catch (error) {
      say(error instanceof DataError ? error.message : 'That did not work.');
    }
  });

  const remove = async () => {
    const agreed = await ask(
      'Delete everything?',
      [
        `This deletes ${times(options.current().bests)} and your choices from this browser.`,
        ...(options.shared() ? ['Your other devices keep their copies. This one stops syncing.'] : []),
        'It cannot be undone. Export first if you might want them again.',
      ],
      'Delete everything',
    );
    if (!agreed) return;
    try {
      await options.remove();
      say('Everything has been deleted from this browser.');
    } catch (error) {
      console.warn('not deleted: %s', error);
      say('That did not work. Nothing was deleted.');
    }
  };

  const button = (textContent: string, onclick: () => void) => make('button', { type: 'button', textContent, onclick });
  section.append(
    button('Export', save), ' ',
    button('Import…', () => file.click()), ' ',
    button('Delete everything…', () => void remove()),
    file, status,
  );
}
