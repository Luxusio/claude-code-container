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
| Provider conversation | The provider's own ID | Claude, Codex, Antigravity | Not managed here |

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
- After a lost connection nothing is resent. The answer is `unconfirmed`, or `closing` if the server ended meanwhile. Accounts and extension versions of that session stay reserved until the list shows whether it runs.
- Repeating the request of an ended session returns that session. Once it was removed, the answer is `exited`. The owner and the server each remember recent request IDs in memory.
- Projects of an earlier version are read from its coordinator files with IDs made from the path, and stored when the server starts.
- An owner of an earlier version removes a session when it is stopped. This stays so until that owner ends.
- An owner that cannot save its list of sessions tries again every second. Until then a crash of the owner would lose sight of new sessions.
- Output is kept up to 256 Ki characters per session, only in the memory of the owner. Archiving does not store it. After the owner has ended, a read answers `gap` without data.
- On macOS node-pty 1.1.0 leaves two terminal devices open for each start, and a computer has 511. The owner closes them itself. One kernel queue per start remains open until the owner ends; it is no terminal device. node-pty fixes both in 1.2.0, which is not released yet. A reader that is behind gets `gap` and the exact `missing` range.
- Every request names a project. A session of another project answers `not-found`.
- Limits: 8 running and 16 listed sessions per project and kind, 64 running in total. A start in a full list removes the session that ended longest ago and is not archived.
- Stored: IDs, folders, sizes, PIDs, relations and hashes of agent keys. Not stored: environment, commands, input, output, messages, tasks, results, usable agent keys. Messages still queued when the server ends are lost and counted as `lost`.
- Deleting or damaging `~/.ccc/run` or `~/.ccc/server/{pty,state}` is repaired by the living process within seconds, also if only the socket is gone. New clients wait for that. A sign of life in the other folder prevents a second owner or server.
- A second `ccc agent serve` adds its folder to the running server, prints the same address and ends. A silent but living server or owner is never replaced.
- An earlier CCC version that still serves a folder keeps its agents. Shells work there, agent sessions answer `older-server`.
- A Docker session needs the project's container to run already. CCC claims it so that other commands do not stop it. No socket is added.

## Limits

- A home folder path longer than about 78 characters cannot hold the local socket.
- An owner keeps the version it was started with until its shells end.
- Shells inherit the environment of the web server that started them, without the variables that name its terminal (`TERM_PROGRAM`, `TERM_SESSION_ID` and others) or its agent (`CLAUDECODE` and others). Otherwise zsh on macOS would share one history file between all of them.
- Windows uses a named pipe and was not tested.

## Going back

End all sessions first, because an earlier version cannot show them. Earlier versions ignore `~/.ccc/server`. Project files are never changed.
