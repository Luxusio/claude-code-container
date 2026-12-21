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
| Request | Page or feature, one per user intent | 2000 finished operations later |
| Run, rule, notice, extension | The owning feature | Defined by the feature |
| Client | One page load | The page closes. It can hold the input right of a terminal. |

## Requests and errors

- The page posts `{action, ...input}` to `<private address>/api`. Success is 200. Every refusal is 409 with `{code, message, details?}`.
- Throw `ServerError(code, message)`. The message tells the user what to do. Other errors reach the page as `invalid` without their text.
- `project` in an input is checked against the registry. Resolve folders with `projects.resolve(project, checkout, folder)` on every use. Never accept a path to work in.
- A write takes `requestId` and runs through `context.operations.run(requestId, meaning, write, reconcile)`. An unknown outcome is `unconfirmed`. Read the real state then. Do not write again. A repeat waits while another living server process carries the write out. A child such as `git push` can outlive a crashed server, so `reconcile` must look at the target and not only at the intent.
- Before a write that depends on what the user saw, compare the current state. Answer `changed` with the difference in `details`.
- Never log or store keys, tokens, prompts, terminal output or environment values.

## State and events

- Lasting state uses `jsonStore` under `~/.ccc/server/<area>/`. `~/.ccc/run` may be deleted at any time.
- `context.events` carries facts, not text. It is lost with the server. Compare your saved state with reality in `start()`.
- `stop()` ends this server only. Sessions, jobs and outside work continue.
- Watching must not call a model.

## Sessions, environments and folders

- A default environment is the user's choice. Read it with `services.environments.standard(project)`, and do not assume Docker or Local. The page reads `environmentList({project}).effective`.
- Before you start a session by yourself, ask `services.environments.ready({project, checkout?, environment?, profile?})`. The page sends `environmentReady`. It returns `environment` and `profile`, with the saved default where you gave none, and `ready`. If `ready` is false, `reason` is one of:

| Reason | Meaning |
| --- | --- |
| `none`, `stopped` | Nobody prepared the container. Lead the user to the environments panel. |
| `busy` | It is being prepared, stopped or replaced. |
| `unavailable` | Docker cannot be used. `code` tells why, and a start is refused with the same code: `engine-missing` (not installed), `engine-unavailable` (not running) or `engine-unsupported` (Podman was chosen). |
| `unverified` | A container with this name could not be verified. CCC leaves it alone. |
| `profile-missing` | The saved profile no longer exists. |

- A choice that no start accepts is refused instead: `invalid` for an unknown environment, `unsupported` for Local with a CCC profile, `archived`, `folder-missing` and `folder-replaced`. Waiting does not help there. This also applies if you give only a profile and the saved default is Local.

- Wait for the event `environment.changed` instead of asking again and again. For Docker the question takes about a second. It starts nothing. The start itself checks again and can still answer `environment-not-ready`.
- Never prepare a container for the user. Preparing can fetch an image and keeps running afterwards.
- A Docker session uses exactly one connected folder. See `doc/environment/GUIDE__execution-environments.md`.
- Before you take a folder from a project, call `context.beforeDisconnect(project, checkout)`. It throws the reason if a feature still needs the folder. A feature that does implements `Feature.beforeDisconnect`.

## Tests

Use a temporary HOME from `src/__tests__/helpers/terminal-owner.ts` and temporary repositories. Never use the real `~/.ccc`, a login, the shared `dist`, a running container or a provider CLI from PATH. Say which results come from a stand-in and which were measured.
