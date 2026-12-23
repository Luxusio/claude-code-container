# Plugins inside CCC

For work on CCC itself. Authors of plugins read [CCC plugins](GUIDE__plugins.md). The reasons are in [the design](../architecture/DESIGN__next-stage.md#모두-플러그인-하나로).

## Rules for the core

- One plugin has up to three running parts: skills and servers for the projects it is on in, and `main`, one process for all of CCC. [installed.ts](../../src/plugin/composition/installed.ts) puts them together. `needsReview` in [state.ts](../../src/plugin/domain/state.ts) decides alone whether a version may run without a question. Only a connected folder loads new code by itself.
- Read what `main` registered through `context.services.contributions`. Listen to `changed` and read the list again. Skills, servers and views come from `context.services.plugins`.
- For work that outlives a reload, keep `plugin.revision`, call `hold(holder, plugin, revision)`, pass the revision to `get`, and call `release(holder)` at the end. A session holds the version whose skills it was started with.
- A lost answer of a write has the code `unconfirmed`. Ask `reconcile` or the user.
- An automation step that queues work elsewhere and answers with `wait` needs `cancel`. CCC calls it when the user cancels or pauses the run.
- Trigger watches move to a new version by themselves. They end when the plugin is turned off.
- Issue trackers and repository providers of plugins are kinds of connections in the integration area, next to the built-in ones. See [integrations](../integration/GUIDE__integrations.md).
- After a crash CCC starts the process again and lists what it registers then. A watched trigger may be registered late or again: it is watched as soon as it exists.
- Show views only with `mountPluginView` from [web/plugins/view.ts](../../web/plugins/view.ts).
- Codex gets its skills through a folder in its plugin cache and a setting for this one session, see [skill-copies.ts](../../src/plugin/adapters/skill-copies.ts). That layout is no documented interface of Codex. `scripts/real-tests/plugin-agents.mjs` checks it against the installed one.
- The types of `context.call` in [operations.ts](../../packages/plugin-sdk/src/operations.ts) and the checks in [core-operations.ts](../../src/plugin/adapters/core-operations.ts) must describe the same input. TypeScript refuses a difference.
- The kit for authors is put together by `scripts/workspace-build.mjs` from `packages/plugin-sdk` and the guide. The guide is read in two places, so it has no relative links.

## Tests

`npx vitest run src/__tests__/plugin-*.test.ts` uses real processes and a local Git server. After a build, with `PW` and `BIN` for Playwright and Chromium:

| Script in `scripts/real-tests` | What it covers |
| --- | --- |
| `plugin-agents.mjs` | Real Claude and Codex: tools and skills of one plugin |
| `plugin-author.mjs` | The packed CCC: guide, example, types and check from a clean installation |
| `plugin-cards.mjs` | Cards and the dialog for adding while something changes behind them: focus, a plugin that is off, a request that ends late |
| `plugin-install.mjs` | The whole way in the real page: review, projects, settings, updates, a view that never ends its work, a killed server, removal and a package file |
| `plugin-page.mjs` | Views in a real browser: isolation, lost connections, updates |
| `web-plugins.cjs` | Panels, runtimes and environments of a plugin with a real server |
| `plugin-shell.mjs` | A shell in a real CCC container |
| `web-moves.cjs` | Panels and widgets that move and get new versions |

`scripts/acceptance/5.mjs` goes through the life of one plugin as a user. `plugin-kit.cjs` writes the small plugins that these checks need.
