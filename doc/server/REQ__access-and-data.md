# Access and data of the CCC server

What the server must keep, the one place in the code that ensures it, and the test that fails without it. Whoever changes one of these places keeps the test. Paths of code are below `src`, tests are in `src/__tests__`.

| Requirement | Ensured in | Test |
| --- | --- | --- |
| The page listens on loopback only. | `startPage` in `web/presentation/server.ts` | `system-requirements` |
| The connection for agents listens on loopback only. | `listen` in `server/composition/agent-hosts.ts` | `system-requirements` |
| The page answers only for its own Host. It changes something only for its own Origin. `/control` and `/hooks/` refuse every page and ask for a key or a signature. | `answer` in `web/presentation/server.ts`, `server/composition/outside-requests.ts` | `web-page`: "serves one private address" |
| Requests of agents need a key and one of the two host names that CCC gives them. A request with an Origin is refused. | `agent/adapters/server.ts`, names in `agent/adapters/launch.ts` | `system-requirements` |
| Folders and files of state are for this user only. | `preparePrivateDirectory` in `terminal/adapters/state.ts`, `featureDirectory` in `server/adapters/json-store.ts`, `writeJsonFileAtomically` | `system-requirements` |
| A state file that others could read or write is not used. | `private-json.ts` | `terminal-recovery`: "tells a missing, unsafe, damaged" |
| The local socket and the key of the terminals are for this user only. | `terminal/composition/owner-process.ts` | `terminal-owner`: "keeps the socket, key and journal private" |
| An extension gets only the [documented variables](../extension/GUIDE__extensions.md#rules). | `environment` in `extension/adapters/process.ts` | `system-requirements` |
| An extension gets data only with the permission for it, and only the documented fields. | `extension/adapters/core-operations.ts` | `extension-lifecycle`, `extension-author` |
| A widget runs in a closed frame and gets its place, its settings and declared queries, no secret. | `web/extensions/frame.ts`, manifest check | `extension-author`: "refuses a secret as a setting of a widget" |
| A code step of an automation gets its input and the offered requests, no environment. | `automation/adapters/sandbox.ts` | `automation-sandbox` |
| A session on this computer gets the user's environment, without what belongs to another terminal or agent. | `terminalEnvironment` in `terminal/adapters/shell.ts` | `terminal-recovery`: "gives a shell neither" |
| Answers about sessions have only the [documented fields](../terminal/GUIDE__session-api.md): no command, environment, cleanup, process handle or lease. | `describe` in `terminal/application/sessions.ts` | `system-requirements` |
| Answers about accounts have no token, identity or path. | `account/presentation/feature.ts` | `account-feature`: "answers without identities" |
| The log and the answer to a defect have no message of an exception and no parameters. | `failed` and `noted` in `failure/adapters/incidents.ts` | `failure-answers`, `system-requirements` |
| A new container has no Docker socket unless `CCC_DOCKER_SOCKET=1` is set. | `hostSocketAllowed` in `container-restart-guidance.ts` | the setting: `system-requirements`; what a new container gets: `container-create-lifecycle-facade`; the remote start: `remote-cache-identity.integration` |
| An existing container with the socket is not used without that choice. | `docker.ts`, `environment/composition/container-jobs.ts` | `docker`: "refuses legacy" |
| The page and its agents replace a container only after the user confirmed the effects shown for exactly this container. | `replacementGuard` in `environment/composition/container-jobs.ts` and `prepared-container.ts`, `environment/application/environments.ts` | `environment-jobs`, `environment-prepared`, `environment-operations`: "stops and replaces only what the user has seen" |
| Every state file is listed below. | this document | `system-requirements` |
| The page says where something runs with all rights of the user: new session, extra terminal, execution environments, automation steps, integrations, first start of an extension. | `notes` in `web/sessions/create.ts`, `environment` in `automation/adapters/steps.ts`, and the texts of the other places | `system-requirements` for a new session and automation steps |

## Limits

- `ccc` in a terminal is not the page. It can replace an outdated container without a question when no session uses it, see [execution environments](../environment/GUIDE__execution-environments.md).
- Startup errors and errors about the list of sessions are written with their message, so that the user can correct the cause. They come from CCC or name a file of CCC.
- What an extension prints is shown on its card without saved secrets. It is not in the log of the server.

## State files

`~/.ccc/projects` and `~/.ccc/sessions` hold the files of projects and sessions that began without a folder. They belong to the user, are readable only by them, and CCC never deletes them. The page keeps in the browser only what it showed last, the theme, and the tool and place of the last new session, never a text or login.

Below `~/.ccc/server`, without locks and local sockets. Logins and text of conversations are stored only where the last column gives the reason. A `pty/sessions.json` or `state/coordinator-<project>.json` that cannot be read is set aside as `<name>.<time>.unreadable`. It holds the same as the original and stays until the user deletes it.

| File | Holds | Login or text, and why |
| --- | --- | --- |
| `account/connections.json` | Accounts of each profile, own settings | No. Names and hashes |
| `account/conversations.json` | ID of the conversation of a session, hash of its login | No |
| `account/copied-servers.json` | Names of copied MCP servers | No |
| `account/logins/<profile>/` | Codex login that an earlier version held, until it is [back in its profile](../account/GUIDE__profiles-and-accounts.md#from-earlier-versions) | Login |
| `account/sessions.json` | Account of each session | No |
| `account/usage.json` | What Claude and Codex last said about the limits of an account: percent, reset time and address, by login hash | Address |
| `automation/rules.json` | Automation rules: triggers, steps with their prompts and code, earlier versions | Text that the user entered. [A rule starts by itself, also after a restart](../automation/GUIDE__automation-engine.md#rules) |
| `automation/sessions.json` | Sessions that were open, to notice their end | No |
| `automation/webhook-origins.json` | Address of the server that each sender was told | No |
| `automation/webhooks.json` | Secret of each webhook | Secret. [A signature cannot be checked without it](../automation/GUIDE__automation-engine.md) |
| `dashboard/documents.json` | Screens and layouts | No. [Settings of widgets are no secrets](../dashboard/GUIDE__screens-and-inbox.md) |
| `environment/operations.json` | Preparing, stopping and replacing containers: state, time, code of a failure | No |
| `environment/settings.json` | Chosen environment and profile of each project | No |
| `extensions/copies/`, `extensions/data/` | Installed code; the working folder of each extension | What an extension writes there is its own. CCC does not read it |
| `extensions/secrets.json` | Secrets that the user entered for an extension | Secret. [The extension needs it at its next start](../integration/GUIDE__integrations.md) |
| `extensions/state.json` | Installed versions, permissions, settings, last problem | No |
| `git/points.json` | Commits and branches at a moment that the user marked, with the user's note | The note only |
| `git/trust.json` | Digests of Git commands that the user allowed | No |
| `images/` | Images pasted into sessions on this computer | The image. [The CLI reads it from there](../terminal/REQ__session-server.md#what-is-on-disk) |
| `inbox/notices.json` | Open notices and answers that were not delivered | Text. [A question must survive a restart](../dashboard/GUIDE__screens-and-inbox.md) |
| `inbox/sessions.json` | Sessions that were running, to notice their end | No |
| `integration/issues.json` | State of each issue and its session | Key, title and link of the issue. [Assignments go on after a restart](../integration/GUIDE__integrations.md) |
| `integration/secrets.json` | Tokens of connected services | Secret. [Issues are read while no page is open](../integration/GUIDE__integrations.md) |
| `integration/settings.json` | Connections and mapping, without tokens | The start command of the user |
| `operations/records.json` | Requests that change something, and their answers | Can hold text. [A repeated request must not run twice](../terminal/REQ__session-server.md#what-is-on-disk) |
| `operations/used-requests` | Hashes of the IDs of older requests | No |
| `projects.json` | Projects and the paths of their folders | No |
| `pty/owner.json` | Address and key of the terminal owner | Key. [The server types into sessions with it](../terminal/REQ__session-server.md#what-is-on-disk) |
| `pty/sessions.json` | Sessions with folder, title and state, without environment, input and output | The title, as in `sessions/names.json` |
| `pty/used-requests`, `pty/spawn-helper`, `pty/owner.log` | Hashes of the IDs of older starts; a program of node-pty; output of the terminal owner | No |
| `repositories/git-<hash>.run.json` | Folder and process of a Git command that changes a repository now | No |
| `repositories/records.json` | Repositories and working copies | No |
| `sessions/closed.json` | Sessions that the user closed: ID, project and time | No |
| `sessions/names.json` | Name of each session | First line of a prompt, at most 60 characters. [It can be turned off](../terminal/REQ__session-server.md#what-is-on-disk) |
| `sessions/restored.json` | Sessions that ended with the computer and were opened again once: ID, project, time and the new session | No |
| `state/coordinator-<project>.json` | Hashes of agent keys, relations, states of messages, port | No |
| `state/server.json`, `state/page.json` | Address and keys of the server | Key. [A browser and `ccc` find the server with it](../terminal/REQ__session-server.md#what-is-on-disk) |
| `system/login.log` | Errors of a server that started at login | No |
| `automation-runs/<run>.json`, `automation-ended/` | Runs with event, prompts and results; IDs of runs that were removed | Text. [A run goes on after a restart](../automation/GUIDE__automation-engine.md) |
| `messages/<project>.json` | Messages that wait for a session | Text. [A queued message must not vanish](../agent/REQ__session-delegation.md#why-the-queue-is-on-disk) |
| `reports/<session>.json` | The result that an agent reported for an automation | Text of the agent. Gone when CCC forgets or the user removes the session |
