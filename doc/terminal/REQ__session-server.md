---
type: REQ
status: active
created: 2026-12-21
source: user request (one web address for all projects; closing the browser or updating the server must not end work)
---

# Session server: who owns what

| Thing | Identified by | Created by | Ended by |
| --- | --- | --- | --- |
| OS user | uid, HOME | macOS | - |
| Web server, one per user | `~/.ccc/server/state/server.json` | `ccc agent serve` | Ctrl+C, a crash, an update |
| Terminal owner, one per user | `~/.ccc/server/pty/owner.json` | First explicit session start | Itself, 5 s after nothing is left, or 30 min after the last shell ended if ended sessions are still listed |
| Project, checkout | UUID in `~/.ccc/server/projects.json` | Opening or connecting a folder | Disconnecting. Archiving only hides it. |
| Session | UUID | An explicit start or delegation | User stop, or its program ends. Listed until the user removes it. |
| Process | PID and start time | Terminal owner | With its session |
| Browser page | Client UUID per load | The page | Closing it. Ends nothing else. |
| Provider conversation | The provider's own ID | Claude, Codex, Antigravity | The CLI. CCC keeps only the ID that Claude or Codex reported, to [continue exactly that conversation](../account/GUIDE__profiles-and-accounts.md#continuing-a-conversation). |

## What each ending means

| Event | Shells | Next server or page |
| --- | --- | --- |
| Page closed or network lost | Run | Continues from its output cursor |
| Server stopped, crashed or replaced | Run | Same session ID, PID, folder, command, size and output |
| User stops a session | Hangup, then kill after 1 s, with its foreground job and container processes | `exited`, like a program that ended by itself: output and conversation stay. It is listed with `ending` until then. If the end is not confirmed it stays as `unknown`, and the user can try again or remove it. |
| User removes an ended session | - | Gone for good, with its output |
| Terminal owner dies | The system hangs them up | `lost`, or `unknown` if the process survived. Never started again. |
| Program ends | - | `exited`, output readable until the owner ends |

Jobs detached with `nohup` or `setsid` survive a stop, as in any terminal.

## Rules

- Only an explicit start opens a shell. Listing, reading and server starts never do.
- One client may type. A claim gives a new lease, and input from an older lease is refused. Numbered input that is repeated is acknowledged without typing it again.
- After a lost connection nothing is resent. The answer is `unconfirmed`, or `closing` if the server ended meanwhile. Accounts, folders and plugin versions of that session stay reserved until the owner says what became of the start (`opened`).
  If it opened nothing under that session ID, it refuses the ID from then on, so its answer is final and the same request may start again.
  If another owner had received the start and is gone, nobody has the terminal, and whether it ran stays unknown.
  An owner of an earlier version cannot say it. The session is then `unknown` until that owner lists it or ends, or until the user removes it.
- Repeating the request of an ended session returns that session. Once it was removed, the answer is `exited`. The owner and the server each remember all request IDs in memory as long as they run.
- Projects of an earlier version are read from its coordinator files with IDs made from the path, and stored when the server starts.
- An owner of an earlier version removes a session when it is stopped. This stays so until that owner ends.
- An owner that cannot save its list of sessions tries again every second. Until then a crash of the owner would lose sight of new sessions.
- Output is kept up to 256 Ki characters per session, only in the memory of the owner. A reader that is behind gets `gap` and the exact `missing` range. Archiving does not store it. After the owner has ended, a read answers `gap` without data.
- What leaves these 256 Ki characters goes into a terminal without a display in the owner (`src/terminal/adapters/screen.ts`, the same xterm as in the page). It is created when a session prints more than is kept, so a quiet session costs nothing. A reader with a `gap` also gets its `picture`: output that gives an empty terminal the same screen, cursor, modes and up to 1,000 rows above. Then comes the kept output. So a full-screen program looks the same after a reload, however long it has run.
- The output is cut into picture and text only where no control sequence is open (`src/terminal/domain/escapes.ts`).
- `sizes` says where in the output the terminal got which size. A page that reads earlier output uses these sizes until it has reached `end`, the end at its first read, and only then its own.
- If more than 1 Mi characters wait for that terminal, the owner pauses the program until they are read.
- On macOS node-pty 1.1.0 leaves two terminal devices open for each start, and a computer has 511. The owner closes them itself. One kernel queue per start remains open until the owner ends; it is no terminal device. node-pty fixes both in 1.2.0, which is not released yet. If the computer has fewer terminals left than a start needs, the start is refused with `terminals-exhausted`. On macOS a start needs two, because the library opens one more for a moment.
- Every request names a project. A session of another project answers `not-found`.
- Limits: 8 running sessions and 16 that are not archived per project and kind, 64 running in total. The refusal in a full project says how many run and names up to three that wait for words. `maxRunning` in `src/terminal/domain/session.ts` is the only place of the first number, the second is twice it. A start in a full list removes the session that ended longest ago and is not archived. Archived sessions do not count and stay until the user removes them. The output of the 64 that ended last stays in memory. All projects together keep 2000 records.
- What is stored about a session, and what is not, is [listed below](#what-is-on-disk).
- Deleting or damaging `~/.ccc/run` or `~/.ccc/server/{pty,state}` is repaired by the living process within seconds, also if only the socket is gone. New clients wait for that. A sign of life in the other folder prevents a second owner or server.
- On Linux the owner also holds the port of each project under which agents reach the server. It stays as long as a terminal runs or a server needs it. An owner of an earlier version does not know this, and the server then listens itself until that owner has ended. If the owner does not answer when the server starts, the server keeps the port and asks again every few seconds. A second project with the same stored port gets a new one. The owner lets go of an agent's connection ten seconds after the server has ended it, and keeps at most 256 per port.
- A second `ccc agent serve` adds its folder to the running server, prints the same address and ends. A silent but living server or owner is never replaced.
- An earlier CCC version that still serves a folder keeps its agents. Shells work there, agent sessions answer `older-server`.
- A Docker session needs the project's container to run already. CCC claims it so that other commands do not stop it. No socket is added.

## What is on disk

All of it, except images in containers and the coordinator addresses in `~/.ccc/run/agents`, is below `~/.ccc/server`, in files that only this user can read. Paths without a beginning are below that folder.

| About sessions | Where | Until |
| --- | --- | --- |
| IDs, folder, size, PID, times, state, exit code, relations | `pty/sessions.json` | The session is removed |
| Hashes of agent keys, relations, states of messages | `state/coordinator-<project>.json` | The coordinator drops the session |
| Name. If the user gives none, it is the first line of the first prompt or task that can give one, at most 60 characters. A line that could hold a secret is not used. `sessions.nameFromPrompt: false` in the settings turns this off. | `sessions/names.json`, and in the title in `pty/sessions.json` if the session started with it | The session is removed |
| ID of the conversation, account and hash of its login | `account/`, see [accounts](../account/GUIDE__profiles-and-accounts.md#what-is-stored-where) | 1000 newer ones |
| Text of a message between sessions | `messages/<project>.json`, see [delegation](../agent/REQ__session-delegation.md#why-the-queue-is-on-disk) | It is received or can no longer arrive |
| Image pasted into a session on this computer. For Docker it is in the container, in `/tmp/ccc-images`. | `images/`, see [session page](../ui/REQ__session-tools.md) | The first paste after a day |

Not stored by the session server: environment, commands, other input, output, the rest of a prompt or task, results of delegated work, usable agent keys. The CLIs keep their own conversations in their own folders.

Other features store what they need, which can be such text or a secret:

- The Inbox keeps the text of a notice until it is answered or closed, and an answer until it is delivered (`inbox/notices.json`).
- An automation run keeps its event, its steps with their prompts, and their results (`automation-runs/`).
- The record of requests keeps what was asked and the answer, for the newest 2000 (`operations/records.json`). Of a Git request it keeps a hash instead of the messages.
- Usable keys are in these files:
  - `state/server.json` and `state/page.json`: the keys and the private address of the server, for a browser and `ccc`.
  - `~/.ccc/run/agents/<hash>.json`: port and control key of the coordinator of one project. `ccc agent` uses it. The server writes it again if it is missing, and removes it when it stops.
  - `pty/owner.json`: the key of the terminal owner. Whoever has it can type into every session.
- Secrets that the user entered or CCC made for a service are in `integration/secrets.json`, `plugins/secrets.json` and `automation/webhooks.json`. The Codex login of a connected profile is in `account/logins/`.

## Limits

- A home folder path longer than about 78 characters cannot hold the local socket.
- An owner keeps the version it was started with until its shells end.
- Shells inherit the environment of the web server that started them, without the variables that name its terminal (`TERM_PROGRAM`, `TERM_SESSION_ID` and others) or its agent (`CLAUDECODE` and others). Otherwise zsh on macOS would share one history file between all of them.
- Windows uses a named pipe and was not tested.

## Going back

End all sessions first, because an earlier version cannot show them. Earlier versions ignore `~/.ccc/server`. Project files are never changed.
