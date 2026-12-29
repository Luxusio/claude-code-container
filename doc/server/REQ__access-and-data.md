# Access and data of the CCC server

What the server must keep, the one place in the code that ensures it, and the test that fails without it. Whoever changes one of these places keeps the test. Paths of code are below `src`, tests are in `src/__tests__`.

| Requirement | Ensured in | Test |
| --- | --- | --- |
| The page listens on loopback only. | `startPage` in `web/presentation/server.ts` | `system-requirements` |
| Only the door listens to other computers, and only while the user has turned it on. It speaks TLS 1.3 with a key on both sides. A computer that was not let in with the code can only offer a proof of the code. | `createDoor` in `computer/adapters/door.ts`, `createComputerFeature` in `server/composition/computers.ts` | `computers` |
| A page that another computer shows cannot let in or remove computers, stop the server or open a folder on the screen here, and never reaches `/control` or `/hooks/`. | `here` in `server/presentation/feature.ts`, `sessionApi` in `server/presentation/api.ts`, `web/presentation/server.ts` | `computers` |
| The page of another computer, and what a program shows only there, get loopback addresses of this computer. The page shows such frames from loopback only (`frame-src`). | `computer/adapters/tunnel.ts`, `computer/adapters/ports.ts`, `web/presentation/server.ts` | `computers` |
| The connection for agents listens on loopback only. | `listen` in `server/composition/agent-ports.ts` | `system-requirements` |
| On Linux nobody else gets the port that agents know while the server is away. The owner of the terminals holds it and leads it to a private socket of the server. | `terminal/adapters/held-ports.ts` | `agent-ports` |
| The page answers only for its own Host. It changes something only for its own Origin. `/control` and `/hooks/` refuse every page and ask for a key or a signature. | `answer` in `web/presentation/server.ts`, `server/composition/outside-requests.ts` | `web-page`: "serves one private address" |
| Requests of agents need a key and one of the two host names that CCC gives them. A request with an Origin is refused. | `agent/adapters/server.ts`, names in `agent/adapters/launch.ts` | `system-requirements` |
| Folders and files of state are for this user only. | `preparePrivateDirectory` in `terminal/adapters/state.ts`, `featureDirectory` in `feature-directory.ts`, `writeJsonFileAtomically` | `system-requirements` |
| A state file that others could read or write is not used. | `private-json.ts` | `terminal-recovery`: "tells a missing, unsafe, damaged" |
| The local socket and the key of the terminals are for this user only. | `terminal/composition/owner-process.ts` | `terminal-owner`: "keeps the socket, key and journal private" |
| A plugin gets only the [documented variables](../plugin/GUIDE__plugins.md#rules). | `environment` in `plugin/adapters/process.ts` | `system-requirements` |
| A plugin gets data only with the permission for it, and only the documented fields. | `plugin/adapters/core-operations.ts` | `plugin-lifecycle`, `plugin-author` |
| A view of a plugin runs in a closed frame under another address. It reaches the tools of its own plugin and the declared addresses, nothing of CCC. | `web/presentation/views.ts`, `web/plugins/view.ts`, `plugin/adapters/views.ts` | `plugin-views`, `scripts/real-tests/plugin-page.mjs` |
| A code step of an automation gets its input and the offered requests, no environment. | `automation/adapters/sandbox.ts` | `automation-sandbox` |
| A session on this computer gets the user's environment, without what belongs to another terminal or agent. | `terminalEnvironment` in `terminal/adapters/shell.ts` | `terminal-recovery`: "gives a shell neither" |
| Answers about sessions have only the [documented fields](../terminal/GUIDE__session-api.md): no command, environment, cleanup, process handle or lease. | `describe` in `terminal/application/sessions.ts` | `system-requirements` |
| Answers about accounts have no token, identity or path. | `account/presentation/feature.ts` | `account-feature`: "answers without identities" |
| The log and the answer to a defect have no message of an exception and no parameters. | `failed` and `noted` in `failure/adapters/incidents.ts` | `failure-answers`, `system-requirements` |
| A new container has no Docker socket unless the user turned it on for its folder, or `CCC_DOCKER_SOCKET=1` is set. Only `~/.ccc/config.json` says so, no file of a project. | `hostSocketAllowed` in `docker-access.ts` | the setting: `system-requirements`; what a new container gets: `container-create-lifecycle-facade`; the remote start: `remote-cache-identity.integration` |
| A folder outside of the project is in a container only after the user allowed exactly that path. It is checked again before each start, so a link in its place is not followed. | `folder-access.ts`, `environment/presentation/folders.ts` | `folder-access` |
| An existing container with the socket is not used without that choice. | `docker.ts`, `environment/composition/container-jobs.ts` | `docker`: "refuses legacy" |
| The page and its agents replace a container only after the user confirmed the effects shown for exactly this container. | `replacementGuard` in `environment/composition/container-jobs.ts` and `prepared-container.ts`, `environment/application/environments.ts` | `environment-jobs`, `environment-prepared`, `environment-operations`: "stops and replaces only what the user has seen" |
| Every state file is listed below. | this document | `system-requirements` |
| A changed format of a state file has a new version. Otherwise an earlier CCC would remove what it does not know. | `version` of each file, recorded in `fixtures/state-formats.json` | `state-formats` |
| The original of a state file that a later CCC converts is kept, but no secret that the user removed since. | `jsonStore` and `removeOldBackups` in `server/adapters/json-store.ts` | `json-store` |
| The page says where something runs with all rights of the user: new session, extra terminal, execution environments, automation steps, integrations, first start of a plugin. | `notes` in `web/sessions/create.ts`, `environment` in `automation/adapters/steps.ts`, and the texts of the other places | `system-requirements` for a new session and automation steps |

## Limits

- `ccc` in a terminal is not the page. It can replace an outdated container without a question when no session uses it, see [execution environments](../environment/GUIDE__execution-environments.md).
- Startup errors and errors about the list of sessions are written with their message, so that the user can correct the cause. They come from CCC or name a file of CCC.
- What a plugin prints is shown on its card without saved secrets. It is not in the log of the server.

## State files

`~/.ccc/projects` and `~/.ccc/sessions` hold the files of projects and sessions that began without a folder. They belong to the user, are readable only by them, and CCC never deletes them. The page keeps in the browser only what it showed last, the theme, and the tool and place of the last new session, never a text or login.

Below `~/.ccc/server`, without locks and local sockets. Logins and text of conversations are stored only where the last column gives the reason. A `pty/sessions.json` or `state/coordinator-<project>.json` that cannot be read is set aside as `<name>.<time>.unreadable`. It holds the same as the original and stays until the user deletes it.

### After an update

A file of an earlier version is converted when it is read and saved in the new format at its next change. Before that save its original is kept beside it as `<name>.json.v<version>`, private like the file. An earlier CCC refuses the converted file and leaves it unchanged. To go on with the earlier CCC, stop the server and put the original back under its own name. What was changed after the update is then missing.

Originals go at the first start of the server after 30 days, and earlier together with their file where CCC itself deletes that. A file of secrets loses its original as soon as one of these secrets is removed or replaced.

### Changing a format

Every change of a schema counts, also a new optional field, one more allowed value or a higher limit. Raise the version, let `migrate` read the one before, and run `CCC_RECORD_FORMATS=1 npx vitest run src/__tests__/state-formats.test.ts` once. It adds the new format to `src/__tests__/fixtures/state-formats.json` and never changes a recorded one. Delete an entry there only if nobody ever had a file of that version. Files with a version of their own, such as `projects.json`, call `keepBackup` before they save a converted file. The test does not see rules that are functions, such as `refine`.

### List

| File | Holds | Login or text, and why |
| --- | --- | --- |
| `account/connections.json` | Accounts of each profile, own settings | No. Names and hashes |
| `account/conversations.json` | ID of the conversation of a session, hash of its login | No |
| `account/copied-servers.json` | Names of copied MCP servers | No |
| `account/logins/<profile>/` | Codex login that an earlier version held, until it is [back in its profile](../account/GUIDE__profiles-and-accounts.md#from-earlier-versions) | Login |
| `account/sessions.json` | Account of each session | No |
| `account/usage.json` | What Claude and Codex last said about the limits of an account: percent, reset time and address, by login hash | Address |
| `assistant/conversation.jsonl` | The conversation of the user with their main agent | Text. [It outlives the CLI that answers, and a restart](../assistant/GUIDE__main-agent.md) |
| `assistant/folder/` | Working folder of the main agent, which writes no files | No |
| `assistant/state.json` | Session of the main agent, sessions that got work from it, turns that are left, last entry that the user saw | Result or reason of the last report of each session, as in `tasks/<project>.json` |
| `borrow/android/` | The first start of the Android emulator, from which every new one begins | No. [Nothing of the user is on it](../borrow/REQ__clean-android.md) |
| `borrow/browsers.json` | Browsers that the user lends to agents: name, address, projects that need not ask for a site | No |
| `borrow/phones.json` | Phones that the user lends to agents: name, serial number, projects that need not ask for an app, apps that agents put there | No |
| `borrow/phone-key` | Key with which CCC signs in to those phones | Key. [Only the phones that the user allowed take it](../borrow/REQ__own-phone.md) |
| `borrow/windows/<id>/` | Folders that a new Windows shares with CCC, removed with it | No. [Nothing of the user is on it](../borrow/REQ__clean-windows.md) |
| `borrow/browsers/<id>/` | Folder of such a browser | Login. [It is what the user lends](../borrow/REQ__signed-in-browser.md), and goes when they delete the browser |
| `borrow/notes.json` | Sessions that have a device or wait for one | No |
| `claude-link/` | Copy of the extension that hands messages of CCC to Claude, and what Claude writes next to it. In `hooks/` the copies of `scripts/agent-hooks` that running sessions use, and in `hooks/states/` what each running Antigravity last did, without any text | No |
| `automation/rules.json` | Automation rules: triggers, steps with their prompts and code, earlier versions | Text that the user entered. [A rule starts by itself, also after a restart](../automation/GUIDE__automation-engine.md#rules) |
| `automation/before.json` | IDs of events that were there before CCC began to watch for an automation, and whether they may start it | No |
| `automation/sessions.json` | Sessions that were open, to notice their end | No |
| `automation/webhook-origins.json` | Address of the server that each sender was told | No |
| `automation/webhooks.json` | Secret of each webhook | Secret. [A signature cannot be checked without it](../automation/GUIDE__automation-engine.md) |
| `computer/computers.json` | Computers that may use this one and those that it uses: name, ID, address, times. Whether the door is open, its port | Names and addresses in the user's network |
| `computer/identity.json` | Key and certificate of this computer | Key. [The connected computers know it by this key](../computer/DESIGN__other-computers.md) |
| `containers/folders.json` | Folders of this computer that a container could write in at any time, so that a plugin in one of them is confirmed before it runs | Paths on this computer |
| `dashboard/documents.json` | Screens and layouts | No. [Settings of widgets are no secrets](../dashboard/GUIDE__screens-and-inbox.md) |
| `environment/folder-requests.json` | Folders that a session asked for and the user has not decided about: path, reason, whether to read only | The reason, which the session wrote |
| `environment/operations.json` | Preparing, stopping and replacing containers: state, time, code of a failure | No |
| `environment/settings.json` | Chosen environment and profile of each project | No |
| `plugins/copies/`, `plugins/skills/` | Installed code, and the skills as Claude reads them | No. Skills for a container and for Codex are in the folder of the profile or of Codex |
| `plugins/data/<space>/`, `plugins/main/` | What the servers of a plugin keep; the working folder of its `main` | What a plugin writes there is its own. CCC does not read it |
| `plugins/running.json` | Process numbers and start times of the servers of plugins, so that the next CCC ends what a crash left | No |
| `plugins/secrets.json` | Secrets that the user entered for a plugin | Secret. [The plugin needs it at its next start](../integration/GUIDE__integrations.md) |
| `plugins/state.json` | Installed versions, permissions, settings, last problem | No |
| `git/points.json` | Commits and branches at a moment that the user marked, with the user's note | The note only |
| `git-changes/` | Copy of the settings and the state of one run of Git that changes something, and the programs it needs, while it runs; what a stopped run left is brought back or removed by the next one | Values of the settings of the repository |
| `git/trust.json` | Digests of Git commands that the user allowed | No |
| `images/` | Images pasted into sessions on this computer | The image. [The CLI reads it from there](../terminal/REQ__session-server.md#what-is-on-disk) |
| `inbox/notices.json` | Open notices and answers that were not delivered | Text. [A question must survive a restart](../dashboard/GUIDE__screens-and-inbox.md) |
| `inbox/sessions.json` | Sessions that were running, to notice their end | No |
| `tasks/<project>.json` | Tasks with their steps, results and history | Text that agents and the user wrote for the list. [The tasks outlive their sessions](../task/GUIDE__tasks.md) |
| `shown/<project>.json` | Which files sessions showed the user, and what the user said about places in pictures | Names and comments. The files lie in `attachments/` with those that the user attached |
| `threads/<project>.json` | Session of the main conversation, what cannot be computed about a thread, turns that are left, decisions of the user | Decisions as sessions wrote them down. No other text of a conversation. [Without the file every conversation is still there](../agent/DESIGN__main-and-threads.md) |
| `tasks/images/<project>/` | Pictures that an agent put on the page of a task | Copies of files from the folder of the session. [Removed with the last task that shows them](../task/GUIDE__tasks.md) |
| `~/.ccc/tools/<profile>/` | What containers of a profile have of Gemini, Antigravity and OpenCode for themselves: copies of the settings of this computer and what the tools keep there, and which files were copied | Can hold keys that stand in those settings. No tool on this computer reads it, and it goes with the profile |
| `tools/chosen.json` | Program files that the user chose for the AI tools | Paths on this computer. [A chosen file is the only one that is started](../environment/DESIGN__ai-tools.md) |
| `applet/applets.json` | The apps on 홈: name, project, skill or instructions, inputs and the automation that runs them | What the user gave an app last |
| `applet/proposals.json` | Up to 20 apps that an agent designed from a sentence | Instructions that the agent wrote |
| `board/starts.json` | Which issue was started from a board, with its automation, run and sessions | Address and key of the issue, no title or text |
| `integration/rooms.json` | Merge requests that an automation made, to count the open ones | Repository, number and branches |
| `integration/issues.json` | State of each issue and its session | Key, title and link of the issue. [Assignments go on after a restart](../integration/GUIDE__integrations.md) |
| `integration/secrets.json` | Tokens of connected services | Secret. [Issues are read while no page is open](../integration/GUIDE__integrations.md) |
| `integration/settings.json` | Connections and mapping, without tokens | The start command of the user |
| `operations/records.json` | Requests that change something, and their answers | Can hold text. [A repeated request must not run twice](../terminal/REQ__session-server.md#what-is-on-disk) |
| `operations/used-requests` | Hashes of the IDs of older requests | No |
| `projects.json` | Projects, the paths of their folders, and whether automations may work in them | No |
| `pty/owner.json` | Address and key of the terminal owner | Key. [The server types into sessions with it](../terminal/REQ__session-server.md#what-is-on-disk) |
| `pty/sessions.json` | Sessions with folder, title and state, without environment, input and output | The title, as in `sessions/names.json` |
| `pty/used-requests`, `pty/spawn-helper`, `pty/console-<content>`, `pty/owner.log`, `pty/owner.log.old` | Hashes of the IDs of older starts; a program (macOS) and the library with its console (Windows) of node-pty; errors of the terminal owner. A start sets a log of more than 1 MiB aside as `.old`, in place of the one before | No |
| `repositories/git-<hash>.run.json` | Folder and process of a Git command that changes a repository now | No |
| `repositories/records.json` | Repositories and working copies | No |
| `sessions/closed.json` | Sessions that the user closed: ID, project and time | No |
| `sessions/names.json` | Name of each session | First line of a prompt, at most 60 characters. [It can be turned off](../terminal/REQ__session-server.md#what-is-on-disk) |
| `sessions/archived-talks.json` | Conversations that the user archived or brought back here: tool, ID, time and whether the tool did it too | No |
| `sessions/restored.json` | Sessions that ended with the computer and were opened again once: ID, project, time and the new session | No |
| `sessions/archive-later.json` | Sessions that the user archived while they ran, until their own CLI has heard of it: ID, project and time | No |
| `state/coordinator-<project>.json` | Hashes of agent keys, relations, states of messages, port | No |
| `state/server.json`, `state/page.json` | Address and keys of the server | Key. [A browser and `ccc` find the server with it](../terminal/REQ__session-server.md#what-is-on-disk) |
| `system/login.mjs` | What Windows starts at login: paths of Node.js and CCC | No |
| `system/login.log` | Errors of a server that started at login. Set aside in the same way | No |
| `automation-runs/<run>.json`, `automation-ended/` | Runs with event, prompts and results; IDs of runs that were removed | Text. [A run goes on after a restart](../automation/GUIDE__automation-engine.md) |
| `automation-events/<rule>.json` | The latest events of a rule, for counting and for trying it out | Text of the events. The user can clear it, and it goes with the rule |
| `said/<project>.json` | What the user wrote to a session in its conversation, until its CLI has it, and IDs of the latest that it got | Text. A message must not vanish with a restart |
| `attachments/<project>/` | Files that the user attached to a message | The files. The conversation of the CLI goes on naming them, so CCC never deletes one that was sent. One that was never sent goes at the first start of the server after 30 days |
| `messages/<project>.json` | Messages that wait for a session | Text. [A queued message must not vanish](../agent/REQ__session-delegation.md#why-the-queue-is-on-disk) |
| `reports/<session>.json` | The result that an agent reported for an automation | Text of the agent. Gone when CCC forgets or the user removes the session |
| `reports/<session>.input.json` | Input of a skill that an automation called, if it is more than plain words | Can hold text of messages and issues. Gone with the report |
| `tools/chosen.json` | Program files that the user chose for Claude, Codex and other tools of this computer | No |
| `workspaces/<note>.json` | What a command is about to move, make or delete in a workspace of `ccc @<branch>`: folders, branch and Git links | The earlier `.gitmodules` of a folder that becomes a repository, with a login if the user wrote one there. The next command puts it back if this one is stopped. Gone when the command ends |
