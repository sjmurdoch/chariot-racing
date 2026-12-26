import { defineConfig } from 'vitest/config';
import { buildInfo } from './build/build-info.ts';
import { serviceWorker } from './build/service-worker.ts';
import { csp } from './kit/build/csp.ts';
import { tomlConfig } from './build/toml-config.ts';

export default defineConfig({
  // The policy lets only the game's own code run, and send only to itself and the relay.
  // Relative asset paths, so the build works under a GitHub Pages subpath.
  base: './',
  plugins: [tomlConfig(), buildInfo(), csp({ 'connect-src': ['https://sync.dcs2002.org'] }), serviceWorker()],
  build: {
    target: 'es2022',
    // Three.js alone is about 530 kB minified (130 kB gzipped), within budget.
    chunkSizeWarningLimit: 800,
  },
  test: {
    include: ['src/**/*.test.ts', 'build/**/*.test.ts'],
  },
});
