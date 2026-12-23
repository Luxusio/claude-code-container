# Session API for the page

Post JSON to `<private address>/api` from the page's own origin. See the [feature contract](../architecture/GUIDE__feature-contract.md#requests-and-errors) for errors and [ownership](REQ__session-server.md).

| Action | Input | Answer |
| --- | --- | --- |
| `projectList` | `archived?` | Projects with checkouts and `state`: ready, missing, replaced |
| `projectOpen` | `path, name?` | The project of this folder, created if needed. `name` is for a new one only |
| `projectCreate` | `name` | A project with a new empty folder of this name in `~/.ccc/projects`. A name that is taken gets a number. `name-invalid` if it cannot be a folder name |
| `folderReveal` | `project, checkout?` | Shows a connected folder in the file manager of this computer. Never a path from the page. `folder-not-shown` without such a program |
| `projectLoose` | | A project with an empty folder of its own in `~/.ccc/sessions`, for a session without a project (`loose`). The last one that was never used is given again. It is archived with its last session, its files stay, and `projectOpen` with its folder makes it an ordinary project. Folders of earlier versions stay in `~/ccc-sessions` and keep working |
| `projectRename`, `projectArchive` | `project`, `name` or `archived` | The project |
| `checkoutConnect`, `checkoutRelink`, `checkoutDisconnect` | `project`, `checkout?`, `path?` | The project |
| `sessionList` | `project` | Sessions with `title`, `label` (tool and number, `Claude 2`), `parent`, `refs`, `state`, `pid`, `agent?`, `activity?`, `resumable?` |
| `sessionStart` | `project, checkout?, checkouts?, folder?, environment, runtime, profile?, parent?, client, cols, rows, requestId` | The session. The same `requestId` returns the same session. Once that session was removed, the answer is `exited`, and nothing is started. That holds for good: the terminal owner keeps the used IDs in `~/.ccc/server/pty/used-requests`. |
| `sessionRead` | `project, id, client, after, wait?` | `data, cursor, gap, missing?, owner, lease?, sequence?, state, cols, rows` |
| `sessionClaim` | `project, id, client, open?` | `lease`. With `open`, the open tabs of the asking browser, it answers `not-owner` unless the holder is none of them and was silent for 20 seconds. |
| `sessionInput` | plus `data, lease?, sequence?` | `duplicate?`. Start at sequence 1 after each claim. |
| `sessionResize`, `sessionStop` | plus `cols, rows` or nothing, `lease?` | -. A stopped session stays listed as `exited` with its output. |
| `sessionForget` | `project, id` | Removes a session without a running program for good, with its output. Ends nothing: a running one is refused with `invalid`. Its agent leaves `sessionList` too, but can still be named as a parent and asked for its result. Also removes an `external` entry whose agent is not active; without such an entry the answer is `not-found` or `owner-absent`. |
| `sessionClose` | `project, id` | The user is done with it. It leaves the open sessions at once (`closed`, a time), its program ends after 30 seconds |
| `sessionReopen` | `project, id` | Takes that back while the program still runs. Later the answer is `exited` |
| `sessionComplete` | `project, id, completed` | Marks the work, not the process |
| `sessionSeen` | `project, session` | The user looks at it: `ready` becomes `idle` |
| `sessionRename` | `project, session, title` | The user's name. Empty returns to the automatic one. |
| `sessionPin` | `project, session, pinned` | Lists a session of an agent like one of the user, see [the session tree](../ui/DESIGN__session-tree.md) |
| `folderBrowse` | `path?` | `path, parent?, entries: [{name, repository, project?}], cut?`. Folders only, from the home folder. Hidden ones and links are left out. At most 500, then `cut`. |
| `eventList` | `after, wait?` | `events, sequence, gap` |

`resumeOf` in `sessionStart` answers `conversation-gone` if the conversation was kept in a container that has been replaced (Antigravity). CCC compares the container of the earlier session with the current one, in `~/.ccc/server/sessions/containers.json`. The list learns of a replacement from the next session or attempt there, so the first click may still be refused. If either container is not known, for example because the record is missing or was pushed out by 256 later ones, the answer is `conversation-unverified`: the CLI names no conversation, so CCC cannot ask the container for it. The page asks the user and repeats the request with `evenIfGone`, because the CLI begins an empty conversation if the old one is gone.

`activity` is `{state, since}` with `working`, `waiting`, `ready` or `idle`. It comes from the hooks of the CLI, see [delegation](../agent/REQ__session-delegation.md), or from what a program in a shell says about itself; that can also be `failed`. See [the life of a session](GUIDE__session-life.md). It is missing if the CLI said nothing. The events are `agent.activity` with `state`, `session.renamed` and `session.pinned`.

`sessionStart` also takes `account?` (a connected account, otherwise the profile chooses), `resumeOf?` (continues the conversation of this ended session), `forkOf?` (opens a copy of the conversation of this session) and `signIn?` (opens the CLI with the login of the profile itself, to sign in there). `sessionList` also answers `origin?` (who started it), `forkOf?` and `pinned?`.

An owner of an earlier version refuses `open`. The page then keeps the button.

`checkoutDisconnect` answers `in-use` while a session works in the folder and also while one is being started in it.

`sessionList` answers `state-unreadable` and names the file if no terminal owner runs and its list of sessions is damaged, not private or of another version. `sessionStart` still works: the new owner keeps that file as `sessions.json.<time>.unreadable` and begins an empty list.

## In the server

- `listSessions(owner, project)` is the one list. It includes what an owner that is gone left behind.
- `mayHaveHappened(error)` says whether a failed request may have taken effect: its answer was lost (`unconfirmed`), or this server closed meanwhile (`closing`). Then release nothing and repeat nothing. `openTerminal` settles it with the terminal owner (`opened`), and the next server does if this one ends before that.
- `prepareAgent` in `src/server/composition/agent-start.ts` is the one way to start an agent, for terminals and jobs. It checks, finds the container, takes the account, builds the command and undoes all of it.
- `readPrivateJson` in `src/private-json.ts` is the one checked read of a private JSON file: missing, unsafe, damaged or a value.
