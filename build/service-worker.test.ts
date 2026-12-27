import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listFiles, serviceWorkerSource, versionOf } from './service-worker';

const dirs: string[] = [];

function site(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'sw-test-'));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
  }
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('listFiles', () => {
  it('lists every built file, sorted, except the service worker itself', () => {
    const dir = site({
      'index.html': '<html>',
      'assets/index-abc.js': 'js',
      'icons/icon-192.png': 'png',
      'sw.js': 'old',
    });
    expect(listFiles(dir)).toEqual(['assets/index-abc.js', 'icons/icon-192.png', 'index.html']);
  });
});

describe('versionOf', () => {
  it('changes when any file changes, and only then', () => {
    const a = site({ 'index.html': '<html>', 'assets/x.js': '1' });
    const b = site({ 'index.html': '<html>', 'assets/x.js': '1' });
    const c = site({ 'index.html': '<html>', 'assets/x.js': '2' });
    const v = (dir: string) => versionOf(dir, listFiles(dir));
    expect(v(a)).toBe(v(b));
    expect(v(a)).not.toBe(v(c));
    expect(v(a)).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe('serviceWorkerSource', () => {
  const source = serviceWorkerSource(['assets/index-abc.js', 'index.html', 'manifest.webmanifest'], 'v1');

  it('precaches the page as "./" and every other file', () => {
    expect(source).toContain('"./"');
    expect(source).toContain('"./assets/index-abc.js"');
    expect(source).toContain('"./manifest.webmanifest"');
    expect(source).not.toContain('"./index.html"');
  });

  it('names its cache after the version', () => {
    expect(source).toContain('const VERSION = "v1";');
  });

  it('waits to take over until asked', () => {
    expect(source).toContain("event.data.type === 'SKIP_WAITING'");
    expect(source).not.toMatch(/install[\s\S]*skipWaiting\(\)[\s\S]*activate/);
  });

  it('keeps the version before for a tab that still runs it, and no older', async () => {
    const stored = new Map<string, Map<string, string>>([
      ['another-app-1', new Map()],
      ['circus-maximus-v-1', new Map([['./assets/host-older.js', 'older']])],
      ['circus-maximus-v0', new Map([['./assets/host-old.js', 'old'], ['./', 'old page']])],
      ['circus-maximus-v1', new Map([['./', 'new page']])],
    ]);
    const listeners: Record<string, (event: unknown) => void> = {};
    const self = {
      addEventListener: (type: string, listener: (event: unknown) => void) => (listeners[type] = listener),
      location: { origin: 'https://game.test' },
      clients: { claim: async () => {} },
    };
    const caches = {
      keys: async () => [...stored.keys()],
      delete: async (key: string) => stored.delete(key),
      open: async (key: string) => ({
        match: async (request: string | { url: string }) =>
          stored.get(key)!.get(typeof request === 'string' ? request : request.url.replace('https://game.test/', './')),
      }),
    };
    new Function('self', 'caches', 'fetch', source)(self, caches, async () => 'fetched');
    let work: Promise<unknown> = Promise.resolve();
    listeners.activate!({ waitUntil: (promise: Promise<unknown>) => (work = promise) });
    await work;
    expect([...stored.keys()]).toEqual(['another-app-1', 'circus-maximus-v0', 'circus-maximus-v1']);
    const get = async (path: string, mode = 'cors') => {
      let reply: unknown;
      const request = { method: 'GET', mode, url: `https://game.test/${path}` };
      listeners.fetch!({ request, respondWith: (promise: unknown) => (reply = promise) });
      return reply;
    };
    expect(await get('assets/host-old.js')).toBe('old');
    expect(await get('', 'navigate')).toBe('new page');
    expect(await get('assets/never.js')).toBe('fetched');
  });

  it('is valid JavaScript', () => {
    expect(() => new Function(source)).not.toThrow();
  });
});
