# CCC extensions

For authors of extensions. This guide is shipped as `README.md` of the kit, a folder in every CCC installation. CCC shows its path under **계정 및 설정 → 확장 → 확장 추가 → 직접 만들려면**. In the source tree the kit is `dist/packages/extension-sdk` after a build. It holds:

| Name | Content |
| --- | --- |
| `example/` | A complete extension: a screen, a widget, settings, an automation step and a session event |
| `dist/*.d.ts` | The types, with comments on every field |
| `check.mjs` | Reads, starts and registers an extension like CCC does, without a server |

The SDK is not in a public registry. Nothing has to be published to write or use an extension.

## Start

An extension is a folder with `ccc-extension.json` and an ES module. Keep tools such as TypeScript in the folder above it, because everything inside becomes part of the extension.

```bash
KIT=<path shown by CCC>
mkdir my-extension && cd my-extension
cp -R "$KIT/example" extension
node "$KIT/check.mjs" extension
```

Then change `id` and `name` in `extension/ccc-extension.json`. For completion and type checks in the editor:

```bash
npm init -y
npm install --save-dev typescript @types/node "$KIT"
npx tsc --noEmit --allowJs --checkJs --strict --target es2022 --module nodenext --types node extension/main.mjs
```

To install it, enter the full path of `extension` at **확장 추가 → 폴더** and confirm. Each saved change is loaded from then on. To pass it on, use **파일로 저장** in the list of versions, or a Git repository with `ccc-extension.json` at its top.

## Manifest

| Field | Meaning |
| --- | --- |
| `manifest` | `1` |
| `id` | Lower case with dots or dashes, such as `example.session-notes`. Not `ccc` at the start |
| `name`, `description`, `version` | Shown to the user. The version has the form `1.0.0` |
| `sdk` | Lowest SDK version needed, now `1.0`. A different major version is refused |
| `main` | The `.js` or `.mjs` file that exports `activate(context)`, and optionally `deactivate()` |
| `capabilities` | The kinds it registers, see below |
| `permissions` | What it asks CCC for, see below |
| `queries` | Read operations that its pages may use |
| `platforms` | `darwin`, `linux`, `win32`. Default: all |

`activate` registers contributions with `context.register(kind, item)` and has 10 seconds. IDs are local. Others see `<extension>/<id>`. The kinds are `settings`, `widgets`, `panels`, `steps`, `triggers`, `issueTrackers`, `repositoryProviders`, `sessionListeners`, `queries`, `gitActions`, `runtimes` and `environments`. The last two need the permission `session.provide`. A session listener needs `session.events` for `session.*`, `git.read` for `git.*` and `project.read` for `project.*`.

## Requests to CCC

`await context.call(operation, input)` works only with the permission. IDs of projects, checkouts and sessions come from other answers and events.

| Operation | Permission | Input | Answer |
| --- | --- | --- | --- |
| `projects.list` | `project.read` | none | `[{id, name, checkouts: [{id, state}]}]` |
| `sessions.list` | `session.read` | `project` | `[{id, title, state, runtime, parent?}]` |
| `git.summary` | `git.read` | `project`, `checkout` | `{head, branch?, dirty, operation?}` |
| `sessions.start` | `session.start` | `project`, `environment`, `runtime`, `requestId`, and optionally `checkout`, `checkouts`, `profile`, `parent`, `prompt` | `{id}` |
| `notices.raise` | `notice.write` | `key`, `kind` (`completed` or `failed`), `title`, and optionally `text`, `project`, `session` | `{id}` |
| `automations.start` | `automation.start` | `rule`, `requestId`, and optionally `input` | `{run}` |

- For `sessions.start` the `requestId` is a UUID. For `automations.start` it is any text up to 200 characters. The same one never starts twice.
- `environment` is `local`, `docker` or `<extension>/<id>`. `runtime` is `shell`, `claude`, `codex`, `antigravity` or `<extension>/<id>`. `prompt` is the first input of Claude or Codex, `checkouts` are further folders.
- The same `key` updates an open notice instead of adding one.
- An error has a `code`, such as `permission-denied` or `invalid`. Its message names every wrong field.

## Pages and widgets

A page is one self-contained HTML file of up to 1 MB. It has no network and no access to CCC. Use script elements, not `onclick` attributes: inline handlers are blocked.

- `ccc.query(name, parameters)` asks a query that the extension registers, or a read operation in `queries` of the manifest.
- `ccc.onRefresh(listener)` calls when the page is shown, when its scope or settings change, and when a session starts or ends. Read `ccc.scope` and `ccc.settings` there: they are empty before the first call.
- `ccc.scope` is `{project?, checkout?, session?}`, what the user looks at. A field is missing if nothing is selected.
- `ccc.settings` are the settings of this widget with their defaults. For a panel it is empty.
- The page gets the light or dark colors of CCC and follows a change without loading again. Use them as CSS variables: `--ccc-bg`, `--ccc-bg-raised`, `--ccc-text`, `--ccc-muted`, `--ccc-border`, `--ccc-border-strong`, `--ccc-main`, `--ccc-on-main`, `--ccc-focus`, `--ccc-green`, `--ccc-yellow` and `--ccc-red`. The text color and `color-scheme` are set already.
- CCC may move the page while the user types and then gives the field its focus back. In a web component this works only with an open shadow root (`attachShadow({mode: "open"})`).
- A query knows its project only if the page passes it: `ccc.query("items", {project: ccc.scope.project})` sets `context.project` in `run(parameters, context)`.

A widget shows a page (`source: {page}`) or the answer of a query (`source: {query}`). Such a query gets `{project?, settings}` as parameters. Its answer is a list, or an object with a list in `rows`. Up to 100 rows are shown: the first text, number or boolean of a row is its title, the others stand beside it. Any other answer is shown as text.

Settings of a widget are saved in the layout, which can be exported, so `secret` is refused there. Register secrets with the kind `settings`.

## Rules

- Bundle dependencies into the folder. Links are refused. The limit is 2000 files and 20 MB.
- `.git`, `.DS_Store`, `node_modules/.bin` and `node_modules/.cache` are not copied. Private files are neither copied nor packed: `.env` files, `.npmrc`, `.netrc` and similar logins, `.key`, `.p12`, `.pfx` and other key stores, SSH keys, files named `credentials` or `secrets` that are no code, page, picture or Markdown (inside `node_modules` only data such as `.json`, `.yaml` and `.csv`), the same kinds of files in folders named `secrets` or `credentials` outside `node_modules`, folders such as `.ssh`, `.aws` and `.env`, and files up to 200 KB that hold a private key. A key inside code, a page or Markdown is not found. CCC lists what it left out. Code is a script, source or definition in any common language, such as `.sh`, `.py`, `.sql` and `.proto`. Templates such as `.env.example` stay. Rename a file that is not private.
- This goes by names and key headers. CCC copies a file such as `tokens.json` or `secrets.sh` and marks it in the review, on the card and in the list before a package is saved. A secret value in a file with an ordinary name is not noticed, so look at that list.
- The working folder is private to the extension. All versions share it, it survives reloads and restarts, and it is deleted with the extension. Keep state there with relative paths. Several versions can run at once, so write in a way that allows it. The example appends one line per fact.
- The process gets only these environment variables of the CCC server: `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_*`, `TZ`, `TMPDIR`, `TEMP`, `TMP`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `SystemRoot`, `ComSpec`, `PATHEXT`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and `ALL_PROXY`. A key of the user is not among them. Register a `secret` setting for it. The extension still runs as the user and can read the user's files.
- Do not write next to your own code. The copy then no longer matches its hash and is refused at the next start.
- React to `signal`. It is the last argument, or a field of the context argument. Code that ignores a cancelled call for 4 seconds is ended.
- A session listener has 10 seconds per event. After that its signal is aborted and the next event follows. The process is not ended for it.
- A write step or action whose result cannot be sent, for example because it is larger than 1 MB, counts as unconfirmed: the work was done. Return a short result. A write step or action that returns nothing counts as done, with an empty output or the text "완료했습니다.".
- Limits: 1 MB for one input or answer, 100 characters for an operation name, 1 to 300 characters for the ID of a trigger event. A trigger event that breaks a limit is skipped and reported.
- Changes of what is registered are sent at most four times per second. More than 220 changes or problems in a minute end the process.
- A saved setting is used only if it fits the current definition, otherwise the default. A saved secret is never used for a setting of another type. This also holds during `activate`: `context.settings` contains a setting as soon as it is registered, not before.
- Mark a setting that decides which service is asked with `address: true`, also a plain name such as a site. CCC then never uses a saved secret with another value than the saved one. Mark filters and names with `address: false`, so that nobody has to confirm them.

## Finding errors

- `node "$KIT/check.mjs" extension` prints the files, what is registered, the output and every problem. It ends with exit code 1 if the extension cannot be used. The code really runs. The permission and input of each request to CCC are checked, but nothing is carried out: the answer is an example, with one project, one checkout and one session. Code that needs a certain project or rule may therefore fail only here. The check says so when a problem follows such an answer.
- The card of the extension shows why a version did not start, as `<file>:<line> <message>` with the cause, and what that version printed.
- **출력** on the card shows the last 8000 characters that the running version printed, without saved secrets. An error of a function without a `code` is printed there with its stack. Give an error that is meant for the user a `code`: then only its message is used.

## Versions

| Event | Result |
| --- | --- |
| A file in a connected folder is saved | The folder is copied and loaded as a new version. |
| The new version fails to load | The earlier one keeps running and the reason is shown. |
| It asks for more permissions | It waits for the user. The earlier one keeps running. |
| **업데이트 확인** finds another commit in Git, or a package file is added | Nothing of it runs. CCC shows version, commit, permissions and changed files, and runs it after the user agrees. |
| A session started with an earlier version | That version hears about this session until it ends. |
| The user returns to an earlier version | The folder is not followed, also not a change made meanwhile, until the user reloads it or accepts the newest version. |
| The user declines a version | It is offered again only after an explicit reload. |
| A Git server does not answer | The running version stays, and it can be turned off or removed at once. |
| A copy differs from its hash | It is not run. |
| The process crashes, floods or hangs | It is ended and restarted up to three times in ten minutes. After that it stays off, and waiting events are dropped. |
| CCC stops | Every process and folder watch ends, also if the saved state cannot be read. Work under way starts nothing more. |
| A built-in module has the same ID | The built-in module is used. The extension stays off with a message. |

A process boundary contains errors. It does not limit what the code may access: it runs with the rights of the user. The hash of a package proves that it is undamaged, not who made it. Pages cannot load or send anything by script or navigation, but their own extension code can use the network.
