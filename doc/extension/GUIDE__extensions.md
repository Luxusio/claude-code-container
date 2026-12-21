# CCC extensions

An extension is a folder with `ccc-extension.json` and an ES module. [examples/extension-sample](../../examples/extension-sample) adds a screen, settings, an automation step and a session event. Types are in [packages/extension-sdk](../../packages/extension-sdk/src/extension.ts).

## Rules for authors

- `activate(context)` registers contributions with `context.register(kind, item)`. Only kinds in `capabilities` are accepted. The function has 10 seconds.
- `sdk` is the lowest SDK version needed. A different major version is refused.
- IDs are local. Others see `<extension>/<id>`.
- Bundle dependencies into the folder. Links are refused. The limit is 2000 files and 20 MB.
- A page is one self-contained HTML file of up to 1 MB. It has no network and no access to CCC. It uses `ccc.query(name, parameters)`, `ccc.onRefresh(listener)`, `ccc.scope` and `ccc.settings`. Use script elements, not `onclick` attributes: inline handlers are blocked. A query is one that the extension registers, or a read operation in `queries` of the manifest.
- `context.call(operation, input)` works only with the matching permission. The list is in [operations.ts](../../src/extension/domain/operations.ts).
- Keep state outside the process if it must survive. Each version has its own process, and a reload starts a new one.
- React to `signal`. Code that ignores a cancelled call for 4 seconds is ended.

## Versions

| Event | Result |
| --- | --- |
| A file in a connected folder is saved | The folder is copied and loaded as a new version. |
| The new version fails to load | The earlier one keeps running and the reason is shown. |
| It asks for more permissions | It waits for the user. The earlier one keeps running. |
| A session started with an earlier version | That version hears about this session until it ends. |
| The user returns to an earlier version | The folder is not followed until the user reloads it. |
| A copy differs from its hash | It is not run. |
| The process crashes, floods or hangs | It is ended and restarted up to three times in ten minutes. |

A process boundary contains errors. It does not limit what the code may access: it runs with the rights of the user. The hash of a package proves that it is undamaged, not who made it. Pages cannot load or send anything by script or navigation, but their own extension code can use the network.

## Rules for the core

- Read contributions through `context.services.extensions`. Listen to `changed` and read the list again.
- For work that outlives a reload, keep `extension.revision`, call `hold(holder, extension, revision)`, pass the revision to `get`, and call `release(holder)` at the end.
- A lost answer of a write has the code `unconfirmed`. Ask `reconcile` or the user.
- Trigger watches move to a new version by themselves. They end when the extension is turned off.
- Show pages only with `mountExtensionPage` from [web/extensions/frame.ts](../../web/extensions/frame.ts).

## Tests

`npx vitest run src/__tests__/extension-lifecycle.test.ts src/__tests__/extension-install.test.ts` uses real processes and a local Git server. `scripts/real-tests/extension-web.mjs` uses a built server and Chromium.
