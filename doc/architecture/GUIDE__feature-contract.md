# Adding a feature to the CCC server and page

A feature owns `src/<area>` and `web/<area>`. It connects at three points and edits nothing else.

| Point | File | Rule |
| --- | --- | --- |
| Requests | `src/<area>/presentation/feature.ts` | Export the factory that `src/server/composition/features.ts` already lists. Each action has a zod schema. Names start with the area prefix, such as `gitCommit`. |
| Services | `src/server/presentation/services.ts` | Set your own field of `context.services`. Read another field when you use it and handle its absence. |
| Panel | `web/<area>/panel.ts` | Export `mount` from `web/app/contract.ts`. The page loads it when first shown. |

## IDs

| ID | Created by | Lives until |
| --- | --- | --- |
| Project, checkout | `src/project` registry | The user disconnects it. A path is never an ID. |
| Session | Server, before the process starts | The user removes it. It is not a PID and not a provider conversation ID. |
| Request | Page or feature, one per user intent | Its answer 2000 finished operations later. The ID stays used for good. |
| Run, rule, notice, plugin | The owning feature | Defined by the feature |
| Client | One page load | The page closes. It can hold the input right of a terminal. |

## Requests and errors

- The page posts `{action, ...input}` to `<private address>/api`. Success is 200. Anything else is `{code, kind, message, details?, incident?, uncertain?}`. The page reads `kind`, never the status. [Kinds and their meaning](../ui/DESIGN__errors-and-parts.md).
- Throw `ServerError(code, message)`. The message tells the user what to do. Add a new code to `src/failure/domain/kinds.ts`, a test asks for it. Any other exception is a `defect`: the page gets `internal` and a number, never the text.
- Declare each request with `reading(schema, run)` if it changes nothing, otherwise with `action(schema, run)`. After a defect in an `action` the page says that it may have taken effect. A panel sends a `reading` with `app.request` and an `action` with `app.change`, which goes on when the panel is closed ([reading and changing](../ui/DESIGN__errors-and-parts.md)). Wrap a field that the user fills in with `typed(schema, rule)`, so that a mistake there is answered with that rule. Any other mismatch is the defect `bad-request`.
- What does not fit a `typed` field is refused as `invalid` with `details: {field}`, the name of that field of the request.
- `project` in an input is checked against the registry. Resolve folders with `projects.resolve(project, checkout, folder)` on every use. Never accept a path to work in.
- A write takes `requestId` and runs through `context.operations.run(requestId, meaning, write, reconcile)`. An unknown outcome is `unconfirmed`. Read the real state then. Do not write again. A repeat gets the same result, or the same code, kind and message without `details`. Only a refusal that can pass, such as `busy`, is tried again, and only if `reconcile` finds nothing done. A repeat whose answer is no longer kept is refused as `request-used`: an ID says nothing about its age, so CCC never takes an unknown one for new if it was used before (`src/used-requests.ts`). This needs nothing from whoever chooses the ID, so it also holds for agents and automations. A repeat waits up to a minute while another living server process carries the write out. A child such as `git push` can outlive a crashed server, so `reconcile` must look at the target and not only at the intent. If it fails, the answer is `unconfirmed`. If the disk is full after the write, the server still answers what happened and stores it with the next request of that ID. Only if the server ends before that, the outcome is unknown. `operations-walk.test.ts` checks these rules.
- Before a write that depends on what the user saw, compare the current state. Answer `changed` with the difference in `details`.
- Never log or store keys, tokens, prompts, terminal output or environment values.

## Work of an agent

`context.services.delegation` gives one task to Claude, Codex or Antigravity and returns the result. No session needs to ask for it. Claude and Codex work in an ordinary terminal session and report the result, with the named values of `fields` if there are any. Antigravity runs without a terminal and ends with its answer. Use `context.sessions.start` instead if nobody waits for a result.

```ts
const {session} = await delegation.start({requestId,project,checkout,environment:"local",runtime:"claude",prompt});
const {state,answer,reason} = await delegation.wait(project,session,signal);
```

- `requestId` is a UUID that you stored before. Repeating it never starts a second job, also after a server change. It returns the same session. The same ID with other content is refused as `conflict`. Once 256 later sessions of the project have pushed the job out, the terminal owner still refuses the ID.
- If `start` throws, nothing was started and nothing was recorded, so the same request may try again. Codes are those of a session, such as `runtime-missing`, `environment-not-ready`, `replace-needed`, `account-<reason>` (the reasons are in `src/account/domain/blocked.ts`), and `limit` if eight such jobs run in the project.
- `profile` and `account` need `environment:"docker"`, whose container must run already. Without `profile`, local work uses the login of this computer, and Docker the profile that the server was started with. `checkouts` needs `local`. `prompt` reaches the CLI as one argument and is not stored. It must not begin with `-`. `title` only names the session for the user.
- `answers` asks for nothing but an answer: every CLI then runs without a terminal, may change no files, and appears neither in lists nor in the inbox. `answers.conversation` goes on in a conversation of that CLI, and `outcome` names the one that a run had.
- `wait` works for a job of an earlier server too. `unknown` means that nobody can tell how it ended: ask the user, do not repeat it. A later server can still find the answer, and `outcome` then says `completed`. `completed` without `answer` means that the text is gone. It is kept by the terminal owner for the last 16 jobs of a project, so store what you need when you read it. The answer is text of a model, so treat it as untrusted.
- A server's end does not settle `wait`. Pass a signal, and call it again in `start()` of your feature. `find(project, requestId)` returns the session after a crash. `outcome` looks without waiting.
- `cancel` asks for the end. `wait` then says `cancelled`, or `unknown` if the end was not confirmed. For `unknown` work it ends a process that still runs, or throws if it cannot. The state stays `unknown`.
- The job appears in the session list. `session.started` carries `requestId`, `checkouts` and `parent`, also for children that agents create, so a rule can recognise what it caused. `session.ended` can come shortly before the answer is read. `wait` covers that.

## State and events

- Lasting state uses `jsonStore` under `~/.ccc/server/<area>/`. [Every change of its format needs a new version](../server/REQ__access-and-data.md#changing-a-format). Name `secrets` if it holds any. `~/.ccc/run` may be deleted at any time.
- `context.events` carries facts, not text. It is lost with the server. Compare your saved state with reality in `start()`.
- `stop()` ends this server only. Sessions, jobs and outside work continue.
- Watching must not call a model.

## Sessions, environments and folders

- A default environment is the user's choice. Read it with `services.environments.standard(project)`, and do not assume Docker or Local. The page reads `environmentList({project}).effective`. `profile` is the one for Docker, also while another environment is the usual one. Local takes none.
- Before you start a session by yourself, ask `services.environments.ready({project, checkout?, environment?, profile?})`. The page sends `environmentReady`. It returns `environment` and `profile`, with the saved default where you gave none, and `ready`. If `ready` is false, `reason` is one of:

| Reason | Meaning |
| --- | --- |
| `none`, `stopped` | Nobody prepared the container. Lead the user to the environments panel. |
| `busy` | It is being prepared, stopped or replaced. |
| `unavailable` | Docker cannot be used. `code` tells why, and a start is refused with the same code: `engine-missing` (not installed), `engine-unavailable` (not running), `engine-unsupported` (Podman was chosen), or one of the causes in `src/environment/domain/engine-causes.ts`, which also has the words for each: no right to use Docker, a context that is gone, another computer, Colima. |
| `unverified` | A container with this name could not be verified. CCC leaves it alone. |
| `replace-needed` | The container can control the Docker of this computer, and the user did not allow that. Only the user replaces it, in the environments panel. A start is refused with the same code. |
| `profile-missing` | The saved profile no longer exists. |

- A choice that no start accepts is refused instead: `invalid` for an unknown environment, `unsupported` for Local with a CCC profile, `archived`, `folder-missing` and `folder-replaced`. Waiting does not help there. This also applies if you give only a profile and the saved default is Local.

- Wait for the event `environment.changed` instead of asking again and again. For Docker the question takes about a second. It starts nothing. The start itself checks again and can still answer `environment-not-ready` or `replace-needed`.
- Never prepare a container for the user. Preparing can fetch an image and keeps running afterwards.
- A Docker session uses exactly one connected folder. See `doc/environment/GUIDE__execution-environments.md`.
- Before you delete a folder, call `context.beforeRemove({path, connections, earlier})`, also if no project has the folder any more. It throws the reason if a feature still needs the folder or one below it. `connections` are the connections of the folder and those below it, also ended ones, and `earlier` the paths where they were before (`projects.located`). The shared removal of working copies does this itself. A feature that needs folders implements `Feature.beforeDisconnect(folder, folderStays)`. A moved folder keeps its connection ID and gets another path, so recognise what is yours by the directory itself (`projects.whereIs`) and by the ID, not only by the path. The page asks it too when a folder is only disconnected.
- Remove a working copy with `src/repository/application/working-copies.ts`, as the Git and repositories panels do. For any other folder, directly before you remove it, call `context.holdFolder(path)` and then ask `sessionsIn(projects, sessions, path, {known: [path], connections})` of `src/server/adapters/session-folders.ts`. `connections` are the same as for `beforeRemove`. Refuse for the sessions in `here`, and name those in `unlocated` and ask the user: CCC cannot find every folder they were started with. Both cover the folder and everything below it, in every project: a connected subfolder, or a session that was started from a folder around it. It throws `in-use` while a session is starting there. Until you call the function it returns, a new start there is refused with `in-use`. Release it in `finally`.

## Tests

Use a temporary HOME from `src/__tests__/helpers/terminal-owner.ts` and temporary repositories. Never use the real `~/.ccc`, a login, the shared `dist`, a running container or a provider CLI from PATH. Say which results come from a stand-in and which were measured.
