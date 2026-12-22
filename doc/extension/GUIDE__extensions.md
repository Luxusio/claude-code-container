# CCC extensions

An extension is a folder with `ccc-extension.json` and an ES module. [examples/extension-sample](../../examples/extension-sample) adds a screen, settings, an automation step and a session event. Types are in [packages/extension-sdk](../../packages/extension-sdk/src/extension.ts).

## Rules for authors

- `activate(context)` registers contributions with `context.register(kind, item)`. Only kinds in `capabilities` are accepted. The function has 10 seconds.
- `sdk` is the lowest SDK version needed. A different major version is refused.
- IDs are local. Others see `<extension>/<id>`.
- Bundle dependencies into the folder. Links are refused. The limit is 2000 files and 20 MB.
- A page is one self-contained HTML file of up to 1 MB. It has no network and no access to CCC. It uses `ccc.query(name, parameters)`, `ccc.onRefresh(listener)`, `ccc.scope` and `ccc.settings`. Use script elements, not `onclick` attributes: inline handlers are blocked. A query is one that the extension registers, or a read operation in `queries` of the manifest.
- `context.call(operation, input)` works only with the matching permission. The list is in [operations.ts](../../src/extension/domain/operations.ts).
- The working folder is private to the extension. All versions share it, it survives reloads and restarts, and it is deleted with the extension. Keep state there with relative paths. Several versions can run at once, so write in a way that allows it. The sample appends one line per fact.
- Do not write next to your own code. The copy then no longer matches its hash and is refused at the next start.
- React to `signal`. It is the last argument, or a field of the context argument. Code that ignores a cancelled call for 4 seconds is ended.
- A session listener has 10 seconds per event. After that its signal is aborted and the next event follows. The process is not ended for it.
- A write step or action whose result cannot be sent, for example because it is larger than 1 MB, counts as unconfirmed: the work was done. Return a short result. A write step or action that returns nothing counts as done, with an empty output or the text "완료했습니다.".
- Limits: 1 MB for one input or answer, 100 characters for an operation name, 1 to 300 characters for the ID of a trigger event. A trigger event that breaks a limit is skipped and reported.
- Changes of what is registered are sent at most four times per second. More than 220 changes or problems in a minute end the process.
- A saved setting is used only if it fits the current definition, otherwise the default. A saved secret is never used for a setting of another type. This also holds during `activate`: `context.settings` contains a setting as soon as it is registered, not before.
- Mark a setting that decides which service is asked with `address: true`, also a plain name such as a site. CCC then never uses a saved secret with another value than the saved one. Mark filters and names with `address: false`, so that nobody has to confirm them.
- `sessions.start` takes `prompt` as the first input of Claude or Codex, `checkouts` for further folders, and runtimes and environments of extensions as `<extension>/<id>`.

## Versions

| Event | Result |
| --- | --- |
| A file in a connected folder is saved | The folder is copied and loaded as a new version. |
| The new version fails to load | The earlier one keeps running and the reason is shown. |
| It asks for more permissions | It waits for the user. The earlier one keeps running. |
| A session started with an earlier version | That version hears about this session until it ends. |
| The user returns to an earlier version | The folder is not followed, also not a change made meanwhile, until the user reloads it or accepts the newest version. |
| The user declines a version | It is offered again only after an explicit reload. |
| A Git server does not answer | The running version stays, and it can be turned off or removed at once. |
| A copy differs from its hash | It is not run. |
| The process crashes, floods or hangs | It is ended and restarted up to three times in ten minutes. After that it stays off, and waiting events are dropped. |
| CCC stops | Every process and folder watch ends, also if the saved state cannot be read. Work under way starts nothing more. |
| A built-in module has the same ID | The built-in module is used. The extension stays off with a message. |

A process boundary contains errors. It does not limit what the code may access: it runs with the rights of the user. The hash of a package proves that it is undamaged, not who made it. Pages cannot load or send anything by script or navigation, but their own extension code can use the network.

## Rules for the core

- Read contributions through `context.services.extensions`. Listen to `changed` and read the list again.
- For work that outlives a reload, keep `extension.revision`, call `hold(holder, extension, revision)`, pass the revision to `get`, and call `release(holder)` at the end.
- A lost answer of a write has the code `unconfirmed`. Ask `reconcile` or the user.
- An automation step that queues work elsewhere and answers with `wait` needs `cancel`. CCC calls it when the user cancels or pauses the run.
- Trigger watches move to a new version by themselves. They end when the extension is turned off.
- Issue trackers and repository providers of extensions are kinds of connections in the integration area, next to the built-in ones. See [integrations](../integration/GUIDE__integrations.md).
- After a crash CCC starts the process again and lists what it registers then. A watched trigger may be registered late or again: it is watched as soon as it exists.
- Show pages only with `mountExtensionPage` from [web/extensions/frame.ts](../../web/extensions/frame.ts). Name a panel by its ID, because each version names its own file. The page may move a panel or widget in the document.

## Tests

`npx vitest run src/__tests__/extension-lifecycle.test.ts src/__tests__/extension-install.test.ts src/__tests__/extension-recovery.test.ts` uses real processes and a local Git server. `scripts/real-tests/extension-web.mjs` uses a built server and Chromium. `scripts/real-tests/extension-page.mjs` checks the panel inside the real page, next to the style sheets of all other panels. `scripts/real-tests/web-moves.cjs` moves panels and widgets with extension pages and loads new versions.
