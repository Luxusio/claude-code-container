# Extensions inside CCC

For work on CCC itself. Authors of extensions read [CCC extensions](GUIDE__extensions.md).

## Rules for the core

- Read contributions through `context.services.extensions`. Listen to `changed` and read the list again.
- For work that outlives a reload, keep `extension.revision`, call `hold(holder, extension, revision)`, pass the revision to `get`, and call `release(holder)` at the end.
- A lost answer of a write has the code `unconfirmed`. Ask `reconcile` or the user.
- An automation step that queues work elsewhere and answers with `wait` needs `cancel`. CCC calls it when the user cancels or pauses the run.
- Trigger watches move to a new version by themselves. They end when the extension is turned off.
- Issue trackers and repository providers of extensions are kinds of connections in the integration area, next to the built-in ones. See [integrations](../integration/GUIDE__integrations.md).
- After a crash CCC starts the process again and lists what it registers then. A watched trigger may be registered late or again: it is watched as soon as it exists.
- Show pages only with `mountExtensionPage` from [web/extensions/frame.ts](../../web/extensions/frame.ts). Name a panel by its ID, because each version names its own file. The page may move a panel or widget in the document. If the browser takes the focus from a field in the frame during a move, the frame gives it back itself, because nobody outside can see that.
- `needsReview` in [state.ts](../../src/extension/domain/state.ts) decides alone whether a version may run without a question. Only a connected folder loads new code by itself.
- The types of `context.call` in [operations.ts](../../packages/extension-sdk/src/operations.ts) and the checks in [core-operations.ts](../../src/extension/adapters/core-operations.ts) must describe the same input. TypeScript refuses a difference.
- The kit for authors is put together by `scripts/workspace-build.mjs` from `packages/extension-sdk` and the guide. The guide is read in two places, so it has no relative links.

## Tests

`npx vitest run src/__tests__/extension-*.test.ts` uses real processes and a local Git server. After a build, with `PW` and `BIN` for Playwright and Chromium:

| Script in `scripts/real-tests` | What it covers |
| --- | --- |
| `extension-author.mjs` | The packed CCC: guide, example, types and check from a clean installation |
| `extension-cards.mjs` | Cards and the dialog for adding while something changes behind them: focus, an extension that is off, a request that ends late |
| `extension-page.mjs` | The panel in the real page: updates, packages, drafts, a silent Git server, a damaged state |
| `extension-web.mjs` | Pages, isolation, sessions and recovery with a real server |
| `web-moves.cjs` | Panels and widgets with extension pages that move and get new versions |
