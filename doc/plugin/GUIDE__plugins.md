# CCC plugins

For authors of plugins. This guide is shipped as `README.md` of the kit, a folder in every CCC installation. CCC shows its path under **계정 및 설정 → 플러그인 → 플러그인 추가 → 직접 만들려면**. In the source tree the kit is `dist/packages/plugin-sdk` after a build. It holds:

| Name | Content |
| --- | --- |
| `example/` | A complete plugin: a skill, an MCP server with a view, settings, automation steps and a session event |
| `dist/*.d.ts` | The types for `main`, with comments on every field |
| `check.mjs` | Reads and starts a plugin like CCC does, without a server of CCC |

The SDK is not in a public registry. Nothing has to be published to write or use a plugin.

## What a plugin is

A folder in the open format [Agent Plugins 1.0.0](https://agent-plugins.org). One folder works for every session of CCC, whatever CLI runs in it, and other clients of the format can open it too. All parts are optional:

| Part | File | Who uses it |
| --- | --- | --- |
| Skills | `skills/<name>/SKILL.md` | Claude and Codex. CCC converts them for each session |
| Tools | `mcp.json` and the server it names | Claude and Codex, and the views |
| Views | a tool with a `ui://` resource, named in `views` | The user, as a panel or a widget |
| Code inside CCC | `main` | CCC itself: steps, triggers, issue trackers and more |

Start with skills and tools. `main` is only for what changes CCC itself.

## Start

Keep tools such as TypeScript in the folder above the plugin, because everything inside becomes part of it.

```bash
KIT=<path shown by CCC>
mkdir my-work && cd my-work
cp -R "$KIT/example" plugin
node "$KIT/check.mjs" plugin
```

Then change `name` and `title` in `plugin/plugin.json`. For completion and type checks of `main` in the editor:

```bash
npm init -y
npm install --save-dev typescript @types/node "$KIT"
npx tsc --noEmit --allowJs --checkJs --strict --target es2022 --module nodenext --types node plugin/main.mjs
```

To install it, enter the full path of `plugin` at **플러그인 추가 → 폴더**, choose the projects and confirm. Each saved change is loaded from then on. To pass it on, use **파일로 저장** in the list of versions, or a Git repository with `plugin.json` at its top.

## `plugin.json`

`$schema`, `name`, `version`, `description`, `author`, `homepage`, `repository`, `license` and `keywords` belong to the format. `name` is lower case with dots or dashes and does not start with `ccc`. What only CCC reads stands under `extensions` in `io.github.luxusio.ccc`:

| Field | Meaning |
| --- | --- |
| `api` | Lowest version of this contract needed, now `0.2`. `choices`, `choicesFrom`, `past`, `automations` and `needs` came with it. Required. It is experimental: a later version may change it |
| `title` | Name for the user |
| `permissions` | What it asks CCC for, see below |
| `settings` | What the user fills in: `key`, `title`, `type` (`text`, `number`, `boolean`, `choice` with `choices`, `secret`), and optionally `default`, `description`, `address`, `required`, `env`. With `required: false` nobody is told that the value is missing. The settings of a trigger may also have `choicesFrom`, see [Names instead of IDs](#names-instead-of-ids) |
| `views` | Screens: `id`, `title`, `tool`, and `place` with `panel`, `widget` or both. Default: `panel` |
| `state` | Resources whose changes the views hear about. `{project}` is replaced by the ID of the project |
| `domains` | Addresses of other computers that the views use, such as `https://api.example.com` |
| `server` | The server of `mcp.json` that `views`, `state` and `sessionState` belong to. Needed only with several servers |
| `sessionState` | A tool that CCC alone may call. Reserved for reports about sessions, which this version does not send yet. Needs `session.read` |
| `main` | The `.js` or `.mjs` file with code for CCC itself |
| `provides` | The kinds `main` registers |
| `automations` | Files with finished automations, see [Automations](#automations) |
| `needs` | Other plugins that these automations use: `plugin`, and `from` with the address of its Git repository |
| `platforms` | `darwin`, `linux`, `win32`. Default: all |

An unknown field is refused, so that nothing is left out silently.

## Servers and tools

- `mcp.json` names servers of the type `stdio` or `streamable-http`. `command` is the name of a program, or a file of the plugin with `./` in front. Use `${PLUGIN_ROOT}` for the plugin and `${PLUGIN_DATA}` for its data. Not `./`: other clients do not replace it in `args`.
- CCC runs one server for all sessions and views. Keep data in `PLUGIN_DATA`. It survives updates, so a new version must read what an earlier one wrote. It is deleted with the plugin.
- The `_meta` of a call says who calls, in `io.github.luxusio.ccc/caller`: `{session, project}` for a session, `{user: true, project}` for a view, `{main: true, project}` for `main`. CCC sets it. Never take such an ID from the input of a tool.
- Mark a tool that changes nothing with `annotations.readOnlyHint`. Every other one counts as a change. `_meta.ui.visibility` with `["app"]` hides a tool from the model, `["model"]` hides it from the views.
- A setting with `env` reaches a `stdio` server as this environment variable. When it changes, the server starts again.
- In a terminal, `ccc agent` connects the servers but not the skills. Sessions that the page starts get both.

## Views

A view follows [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) (2026-01-26). `tool` opens it: it must have `readOnlyHint` and name a resource `ui://…` of the type `text/html;profile=mcp-app` in `_meta.ui.resourceUri`. The page is one self-contained HTML document.

- It can call the tools of its own plugin, read its resources, and open a link after the user agreed. It has no key, API or file of CCC, and reaches only the addresses in `domains` that the resource also declares in `_meta.ui.csp`.
- Colors come as the standard variables of MCP Apps, such as `--color-background-primary` and `--color-text-primary`, in the host context and again when they change.
- A change carries a request ID in `_meta["io.github.luxusio.ccc/request"]`, the same for one press of a button. If the answer is lost, CCC asks what became of it and never sends it again.
- `io.github.luxusio.ccc/notifications/state-changed` with `{uri}` says that a resource in `state` changed. Read it again. The server announces it with the usual `notifications/resources/updated`. The field `io.github.luxusio.ccc/online` of the host context is false while the page has no connection.
- Keep state in the server, not in the page: several devices may show the same view. Before another version takes its place, the page gets `ui/resource-teardown` and has 1.5 seconds to save a draft.

## Automations

A plugin can carry finished automations. It needs no code for that. Installing it starts nothing: the user picks one under **자동화 → 새 자동화**, fills in the blanks and gets a copy that is off. The copy belongs to the user. It remembers plugin, automation and version, and an update of the plugin never changes it; the page only says that there is another version.

```json
{
  "id": "alert-cause", "title": "장애 알림 원인 찾기",
  "blanks": [{"id": "channel", "title": "알림 채널", "type": "slack/channel"}],
  "definition": {"trigger": {"type": "slack/message", "settings": {"channel": "{{blank.channel}}", "from": "*"}}, "steps": ["…"], "limit": 1}
}
```

- `definition` is the document that **고급 → 전체 코드** shows. `{{blank.<id>}}` stands for a value of the user. Each blank must be used, and each one that is used must be declared.
- `type` of a blank: `text`, `connection`, `checkouts`, `repositories`, `profiles`, `accounts`, or a list of a plugin such as `slack/channel`. With `optional: true` an empty one leaves its field out. The project is always asked and is no blank.
- A step, start, skill or list of another plugin needs an entry in `needs`. A skill without `plugin` is refused, because only its author has it.
- **공유하기** in the menu of an automation writes such a plugin (`src/plugin/domain/share.ts`). What differs from person to person is found by what a field is for, not by what its value looks like: every field with a list, connections, accounts and addresses. Texts are offered. A text with the form of a known token, a skill of the author and a leftover ID stop it; paths and mail addresses are pointed out. Names inside a sentence for an agent cannot be found for sure, so the user sees every file before it is saved.

## Names instead of IDs

A service knows a channel by an ID and the user by its name. A plugin that provides `choices` registers `{id, title, uses?, list(given, signal)}` and returns `{value, label}` for each. A field takes its values from it with `choicesFrom: "<plugin>/<id>"` in the settings of a trigger, or `"x-ccc-choices"` in the schema of a step. The rule keeps only the value, and the page asks for the name when it shows it. `uses` names fields of the same form that the list depends on; they come in `given`.

A trigger may also have `past(settings, limit, signal)`: the latest events it would have reported, the newest first and each with `at`. CCC uses them to try a rule and starts nothing by them.

## Code inside CCC: `main`

`main` exports `activate(context)`, which has 10 seconds, and optionally `deactivate()`. It runs in a process of its own, once for all of CCC, whatever projects the plugin is on in. `context.register(kind, item)` accepts only the kinds in `provides`: `steps`, `triggers`, `choices`, `issueTrackers`, `repositoryProviders`, `sessionListeners`, `gitActions`, `runtimes` and `environments`. The last two need the permission `session.provide`. A session listener needs `session.events` for `session.*`, `git.read` for `git.*` and `project.read` for `project.*`. IDs are local. Others see `<plugin>/<id>`. The kinds `settings` and `widgets` exist only for modules of CCC itself: a plugin declares `settings` and `views` in `plugin.json`.

## Requests to CCC

`await context.call(operation, input)` works only with the permission. IDs of projects, checkouts and sessions come from other answers and events.

| Operation | Permission | Input | Answer |
| --- | --- | --- | --- |
| `projects.list` | `project.read` | none | `[{id, name, checkouts: [{id, state}]}]` |
| `sessions.list` | `session.read` | `project` | `[{id, title, state, runtime, parent?}]` |
| `git.summary` | `git.read` | `project`, `checkout` | `{head, branch?, dirty, operation?}` |
| `sessions.start` | `session.start` | `project`, `environment`, `runtime`, `requestId`, and optionally `checkout`, `checkouts`, `profile`, `parent`, `prompt` | `{id}` |
| `notices.raise` | `notice.write` | `key`, `kind` (`completed` or `failed`), `title`, and optionally `text`, `project`, `session` | `{id}` |
| `tools.call` | none | `project`, `tool`, and optionally `input` | the result of the tool: `{content, structuredContent?, isError?}` |
| `automations.start` | `automation.start` | `rule`, `requestId`, and optionally `input` | `{run}` |

- For `sessions.start` the `requestId` is a UUID. For `automations.start` it is any text up to 200 characters. The same one never starts twice.
- `environment` is `local`, `docker` or `<plugin>/<id>`. `runtime` is `shell`, `claude`, `codex`, `antigravity` or `<plugin>/<id>`. `prompt` is the first input of Claude or Codex, `checkouts` are further folders.
- The same `key` updates an open notice instead of adding one.
- `tools.call` reaches the server of the same plugin, in a project where it is on. Let the server keep the data, so that two processes never write one file.
- An error has a `code`, such as `permission-denied` or `invalid`. Its message names every wrong field.

## Rules

- Bundle dependencies into the folder. Links are refused. The limit is 2000 files and 20 MB.
- `.git`, `.DS_Store`, `node_modules/.bin` and `node_modules/.cache` are not copied. Private files are neither copied nor packed: `.env` files, `.npmrc`, `.netrc` and similar logins, `.key`, `.p12`, `.pfx` and other key stores, SSH keys, files named `credentials` or `secrets` that are no code, page, picture or Markdown (inside `node_modules` only data such as `.json`, `.yaml` and `.csv`), the same kinds of files in folders named `secrets` or `credentials` outside `node_modules`, folders such as `.ssh`, `.aws` and `.env`, and files up to 200 KB that hold a private key. A key inside code, a page or Markdown is not found. CCC lists what it left out. Code is a script, source or definition in any common language, such as `.sh`, `.py`, `.sql` and `.proto`. Templates such as `.env.example` stay. Rename a file that is not private.
- This goes by names and key headers. CCC copies a file such as `tokens.json` or `secrets.sh` and marks it in the review, on the card and in the list before a package is saved. A secret value in a file with an ordinary name is not noticed, so look at that list.
- The working folder of `main` is private to the plugin. All versions share it, it survives reloads and restarts, and it is deleted with the plugin. Keep state there with relative paths. Several versions can run at once, so write in a way that allows it.
- The process gets only these environment variables of the CCC server: `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_*`, `TZ`, `TMPDIR`, `TEMP`, `TMP`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `SystemRoot`, `ComSpec`, `PATHEXT`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and `ALL_PROXY`. CCC adds `PYTHONDONTWRITEBYTECODE`, so Python writes nothing into the folder of the plugin. If a proxy is set, CCC adds `NODE_USE_ENV_PROXY`, so Node.js uses it, and keeps connections to this computer out of it with `NO_PROXY`. On Windows, Node.js adds `HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `SYSTEMDRIVE`, `USERDOMAIN`, `USERNAME` and `WINDIR`, and CCC adds `NoDefaultCurrentDirectoryInExePath`. A key of the user is not among them. Declare a `secret` setting for it. The plugin still runs as the user and can read the user's files.
- Do not write next to your own code. The copy then no longer matches its hash and is refused at the next start.
- React to `signal`. It is the last argument, or a field of the context argument. Code that ignores a cancelled call for 4 seconds is ended.
- A session listener has 10 seconds per event. After that its signal is aborted and the next event follows. The process is not ended for it.
- A write step or action whose result cannot be sent, for example because it is larger than 1 MB, counts as unconfirmed: the work was done. Return a short result. A write step or action that returns nothing counts as done, with an empty output or the text "완료했습니다.".
- Limits: 1 MB for one input or answer, 100 characters for an operation name, 1 to 300 characters for the ID of a trigger event. A trigger event that breaks a limit is skipped and reported.
- Changes of what is registered are sent at most four times per second. More than 220 changes or problems in a minute end the process.
- A saved setting is used only if it fits the current definition, otherwise the default. A saved secret is never used for a setting of another type.
- Mark a setting that decides which service is asked with `address: true`, also a plain name such as a site. CCC then never uses a saved secret with another value than the saved one. Mark filters and names with `address: false`, so that nobody has to confirm them.

## Finding errors

- `node "$KIT/check.mjs" plugin` prints the files, the tools and views of its servers, what `main` registers, the output and every problem. It ends with exit code 1 if the plugin cannot be used. The code really runs. The permission and input of each request to CCC are checked, but nothing is carried out: the answer is an example, with one project, one checkout and one session. Code that needs a certain project or rule may therefore fail only here. The check says so when a problem follows such an answer.
- The card of the plugin shows why a version did not start, as `<file>:<line> <message>` with the cause, and what that version printed.
- **출력** on the card shows the last 8000 characters that the running version printed, without saved secrets. An error of a function without a `code` is printed there with its stack. Give an error that is meant for the user a `code`: then only its message is used.

## Versions

| Event | Result |
| --- | --- |
| A file in a connected folder is saved | The folder is copied and loaded as a new version. If a session in a container works or worked in a project that holds this folder, it waits for the user first: a program in the container could have changed it. |
| The new version fails to load | The earlier one keeps running and the reason is shown. |
| It asks for more permissions, provides more kinds, uses more addresses, or has code or a server for the first time | It waits for the user. The earlier one keeps running. |
| A new version starts | Its server replaces the earlier one for every session. The skills of a running session stay as they were. |
| **업데이트 확인** finds another commit in Git, or a package file is added | Nothing of it runs. CCC shows version, commit, permissions and changed files, and runs it after the user agrees. |
| A session started with an earlier version | That version hears about this session until it ends. |
| The user returns to an earlier version | The folder is not followed, also not a change made meanwhile, until the user reloads it or accepts the newest version. |
| The user declines a version | It is offered again only after an explicit reload. |
| A Git server does not answer | The running version stays, and it can be turned off or removed at once. |
| A copy differs from its hash | It is not run. |
| The process crashes, floods or hangs | It is ended and restarted up to three times in ten minutes. After that it stays off, and waiting events are dropped. |
| CCC stops | Every process and folder watch ends, also if the saved state cannot be read. Work under way starts nothing more. |
| A built-in module has the same ID | The built-in module is used. The plugin stays off with a message. |

A process boundary contains errors. It does not limit what the code may access: it runs with the rights of the user. The hash of a package proves that it is undamaged, not who made it. A view reaches only the declared addresses, but the code of the same plugin can use the whole network.

## 옛 형식에서 옮기기

CCC once read `ccc-extension.json`. It is not read any more. Write `plugin.json` instead:

| Before | Now |
| --- | --- |
| `id`, `name` | `name`, `title` |
| `sdk`, `capabilities` | `api` (`0.2`), `provides` |
| `manifest` | gone |
| `register("settings", …)` | `settings` in `plugin.json` |
| `register("panels", …)`, `register("widgets", …)` and their pages | a view: a tool of an MCP server with a `ui://` resource |
| `register("queries", …)` and `ccc.query` | a tool with `readOnlyHint` and the visibility `["app"]` |
