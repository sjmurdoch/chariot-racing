import { afterEach, expect, it, vi } from 'vitest';
import { setUpUpdates, type OfflineStatus } from './updates';

class Worker extends EventTarget {
  state = 'installing';
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

afterEach(() => vi.unstubAllGlobals());

async function start(active: Worker | null, installing: Worker | null) {
  const container = { controller: active as Worker | null, register: () => Promise.resolve(registration) };
  const registration = Object.assign(new EventTarget(), { active, installing, waiting: null as Worker | null });
  vi.stubGlobal('navigator', { serviceWorker: container });
  vi.stubGlobal('document', new EventTarget());
  const seen: OfflineStatus[] = [];
  setUpUpdates(true, (status) => seen.push(status));
  await Promise.resolve();
  await Promise.resolve();
  return { container, registration, seen };
}

it('does not call a first visit an update, even if the worker takes charge before it is reported as installed', async () => {
  const first = new Worker();
  const { container, seen } = await start(null, first);
  container.controller = first; // WebKit can do this first.
  first.become('installed');
  expect(seen).toEqual(['installing', 'ready']);
});

it('offers a new version once it is installed', async () => {
  const { registration, seen } = await start(new Worker(), null);
  const next = new Worker();
  registration.installing = next;
  registration.dispatchEvent(new Event('updatefound'));
  next.become('installed');
  expect(seen).toEqual(['installing', 'ready', 'update']);
});
