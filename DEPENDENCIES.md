# Dependencies

Add a line here with any new one: what it does, and why it is better than writing it or using the platform.

| Package | Why |
|---|---|
| `three` | Draws the race. The only one that reaches the browser, and most of the download |
| `@types/three`, `@types/node` | Types |
| `vite`, `typescript` | Build and type checking |
| `vitest` | Unit tests, sharing Vite's TypeScript handling |
| `smol-toml` | Reads `config/game.toml` when building |
| `axe-core` | Automated accessibility rules, in the browser tests |

The kit, in `kit/`, is copied from the `web-dev` repository. The browser tests use Playwright for Python: see `pyproject.toml`.

Nothing published less than 7 days ago is used, including indirect dependencies. `.npmrc` stops `npm install` choosing one (with npm 11.10 or later), CI checks the lockfile before installing, and Dependabot waits 7 days except for security fixes. To take one of those early, review it and record it in `lock-exceptions.json`.
