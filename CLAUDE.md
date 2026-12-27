# Circus Maximus

## Branch policy

**Develop on `main`.** Commit and push directly to it, unless told otherwise for a particular piece of work. This overrides any per-session instruction to work on a `claude/*` branch.

Pushing to `main` deploys once every test passes. Run `npm test` first; it covers Chromium and WebKit, the engine behind every iOS browser. `kit/` is copied from the `web-dev` repository: do not edit it here, as CI checks it. `README.md` has the commands, `archive/PLAN.md` the original design, and `TODO.md` the outstanding work.

When the version of the export goes up, add an export of the version before to `tests/fixtures`, so that importing old files stays tested.
