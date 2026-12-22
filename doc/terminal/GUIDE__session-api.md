# Session API for the page

Post JSON to `<private address>/api` from the page's own origin. Errors are 409 with `{code, message, details?}`. See the [feature contract](../architecture/GUIDE__feature-contract.md) and [ownership](REQ__session-server.md). The older terminal, Git, usage and settings requests and coordinator notices on the private address itself are gone. Notices come from `inboxList`.

| Action | Input | Answer |
| --- | --- | --- |
| `projectList` | `archived?` | Projects with checkouts and `state`: ready, missing, replaced |
| `projectOpen` | `path` | The project of this folder, created if needed |
| `projectRename`, `projectArchive` | `project`, `name` or `archived` | The project |
| `checkoutConnect`, `checkoutRelink`, `checkoutDisconnect` | `project`, `checkout?`, `path?` | The project |
| `sessionList` | `project` | Sessions with `parent`, `refs`, `state`, `pid`, `agent?`, `resumable?` |
| `sessionStart` | `project, checkout?, checkouts?, folder?, environment, runtime, profile?, parent?, client, cols, rows, requestId` | The session. The same `requestId` returns the same session. Once that session was removed, the answer is `exited`, and nothing is started. |
| `sessionRead` | `project, id, client, after, wait?` | `data, cursor, gap, missing?, owner, lease?, sequence?, state, cols, rows` |
| `sessionClaim` | `project, id, client` | `lease` |
| `sessionInput` | plus `data, lease?, sequence?` | `duplicate?`. Start at sequence 1 after each claim. |
| `sessionResize`, `sessionStop` | plus `cols, rows` or nothing, `lease?` | -. A stopped session stays listed as `exited` with its output. |
| `sessionForget` | `project, id` | Removes a session without a running program for good, with its output. Ends nothing: a running one is refused with `invalid`. Its agent leaves `sessionList` too, but can still be named as a parent and asked for its result. Also removes an `external` entry whose agent is not active; without such an entry the answer is `not-found` or `owner-absent`. |
| `sessionComplete` | `project, id, completed` | Marks the work, not the process |
| `eventList` | `after, wait?` | `events, sequence, gap` |

`resumeOf` in `sessionStart` answers `conversation-gone` if the conversation was kept in a container that has been replaced (Antigravity). CCC compares the container of the earlier session with the current one, in `~/.ccc/server/sessions/containers.json`. The list learns of a replacement from the next session or attempt there, so the first click may still be refused. Sessions from before this record are tried as before.

`checkoutDisconnect` answers `in-use` while a session works in the folder and also while one is being started in it.

`sessionList` answers `state-unreadable` and names the file if no terminal owner runs and its list of sessions is damaged, not private or of another version. `sessionStart` still works: the new owner keeps that file as `sessions.json.<time>.unreadable` and begins an empty list.

## In the server

- `listSessions(owner, project)` is the one list. It includes what an owner that is gone left behind.
- `mayHaveHappened(error)` says whether a failed request may have taken effect: its answer was lost (`unconfirmed`), or this server closed meanwhile (`closing`). Then release nothing and repeat nothing. The next server settles it from the list.
- `prepareAgent` in `src/server/composition/agent-start.ts` is the one way to start an agent, for terminals and jobs. It checks, finds the container, takes the account, builds the command and undoes all of it.
- `readPrivateJson` in `src/private-json.ts` is the one checked read of a private JSON file: missing, unsafe, damaged or a value.
