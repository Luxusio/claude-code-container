# Profiles and accounts

A profile holds settings and one login of each tool. Another account of the same tool needs another profile.

## Logins

Decision of the user, 2026-12-23, first for Claude and then for Codex and Antigravity: **CCC does not read, copy,
renew or send a login.** Each tool signs in on its own screen and keeps, renews and removes its login itself.

- **Sign-in:** once per profile and tool. The login stays in the folder of the profile that its containers mount.
  CCC looks only at whether the file exists. The login of this computer stays with this computer: sessions of a profile
  cannot use it.
- **Choice:** choosing the profile is choosing the account. CCC never chooses an account and never moves to one that has
  quota left. A used-up limit does not refuse a start in which the user named the account; work that starts by itself waits.
- **Gemini, Antigravity and OpenCode** sign in once in a container of each profile, like the others. On this computer Antigravity can
  keep its login in the Keychain, which CCC does not ask. So CCC claims nothing about that one, and a missing file does not hold up a start.

| Tool | File CCC looks for | Whose login it is |
| --- | --- | --- |
| Claude | `profiles/<name>/claude/.credentials.json` | The account in `claude.json`, which holds no token |
| Codex | `profiles/<name>/codex/auth.json` | Not known. The profile stands for the account. The address appears once Codex told it |
| Antigravity | `.gemini/antigravity-cli/antigravity-oauth-token` below `~/.ccc/tools/<name>/home/`, with separate settings below `profiles/<name>/shared/` | Not known |

### Usage

| Tool | How CCC learns it |
| --- | --- |
| Claude | Claude Code tells its [status line](https://code.claude.com/docs/en/statusline) what is left. CCC sets one for the sessions it starts, takes the two windows from it and then runs the status line that the user has set up. Not carried over: other fields of the user's `statusLine`, such as `padding` |
| Codex | After an answer, a hook asks the installed Codex itself: `codex app-server`, `account/read` without a renewal and `account/rateLimits/read`. Every three minutes per session at most. Percent, reset and address go to CCC, no token |
| Antigravity | In interactive sessions, CCC passes a session-only `--settings` `statusLine` (`stack_with_default: true`) that forwards the user's own `statusLine` and, every three minutes per session at most, asks the installed `agy usage --json`. Percent, reset and model-group names go to CCC, no token. Non-interactive `-p` jobs leave `--settings` out. On this computer a Keychain login without a token file appears once a session reports active limits |

So usage appears after the first answer of a session. A value is forgotten at its reset time.

### From earlier versions

- An account that was connected from the Mac or from another profile stays in the list with its name. Codex then means the login of
  the profile itself. Where nobody is signed in, the list says `login`, and **로그인** opens the tool there.
- Of several accounts of one tool in a profile, the one that is signed in counts, otherwise the first one. The next change writes that down.
- An earlier CCC held the Codex login of a connected profile in `~/.ccc/server/account/logins/<profile>/`. The server puts it back into the
  profile at its start, once. If the profile has a newer sign-in or an API key, that one stays and the held file is not used.
  While a program of the earlier CCC still renews the login, the server waits and tries again every 30 seconds. `ccc profile rm` deletes it.
- `CCC_CLAUDE_ACCOUNTS`, `CCC_CODEX_ACCOUNTS` and `CCC_AGY_ACCOUNTS` name one profile each, see [README](../../README.md#a-profile-for-one-tool).

## What is stored where

| Data | Place |
| --- | --- |
| Name of an account, its profile, separate settings | `~/.ccc/server/account/connections.json`. Hashes and names, no credential |
| Account of each session | `~/.ccc/server/account/sessions.json`, the newest 1000 |
| What a tool last said about its limits | `~/.ccc/server/account/usage.json`. Percent, reset time and address by login hash |
| Conversation each session showed | `~/.ccc/server/account/conversations.json`. IDs and login hashes, the newest 1000 |
| MCP servers copied from the home folder | `~/.ccc/server/account/copied-servers.json`. Names only |

A connection is optional (**고급**). It gives the login of a profile a name and makes CCC check before a start that
the same account is still signed in, as far as the tool says whose it is.

Why an account cannot be used is one fact, `blocked`, with the same reasons everywhere: in
`accountList`, in the usage, as code `account-<reason>` of a refused start, and where a run or an
issue waits. The page words it in `web/accounts/parts/blocked.ts` only.

| Reason | Meaning | Does a sign-in help? |
|---|---|---|
| `login` | Nobody is signed in in the profile. | Yes |
| `changed` | Another Claude account is signed in there. | Yes, with the first account |
| `limit` | The limit is used up, until `retryAt` if known. | No |

Every change on the page opens a dialog with its effects before it is applied. If the
state changed meanwhile, the dialog stays open and shows the new effects. After a lost
answer nothing is sent again; the page offers to read the present state.

Sessions of one profile are not separated from each other. They run in one container as
the same user, so one session can read the login of the profile and the CCC key of another
(measured in `scripts/acceptance/3.mjs`). The logins of other profiles stay out of reach.

## Folders of the other tools

Gemini, Antigravity and OpenCode, and the folders `~/.agents` and `~/.omx`, belong to this computer. A container has a folder of
its profile for each in `~/.ccc/tools/<profile>/home/`, with a copy of the settings, MCP servers, extensions, plugins, skills and commands.
It shares nothing with this computer's folder, so what a tool does here never changes what a container needs.
`src/credentials/domain/tool-folders.ts` lists what is not copied.

- What the user changes on this computer is in the container from its next start or the next session on, and replaces what a container
  changed in the same file. What is removed here is removed there.
- What a container changes stays in that copy. It never comes to this computer.
- Logins are not copied. The profile keeps its own.
- Conversations of Gemini and Antigravity are copied when the profile gets the folder, so that those from containers go on there. As long as a container
  of an earlier version is left, each start also copies what is new, but nothing over a conversation that a container has changed or deleted.
  The last copy is repeated at the next start if a file could not be read. Copies keep the time of the original. CCC lists those of this computer and of each profile.
- OpenCode has its logins in the same database, so its conversations are not copied. CCC lists those that containers of earlier versions held, but
  cannot open them once that container is gone. `opencode export <id>` on this computer prints one.
- A link is copied only if it is relative and among the settings. Files over 32 MB, `~/.gemini/history` and downloaded packages are not copied. CCC names a conversation of that size once.
- `ccc profile rm` removes the copy.

A container from before containers had such folders, one without the label `ccc.tools=own`, was made with those of this computer. It goes on with
them and gets nothing else, so its sign-ins and conversations stay, also those of OpenCode. CCC says so once. The server asks the engine for such
containers when it starts and notes their projects in `~/.ccc/tools/<profile>/shared/`, so that the page knows where they are. A note stays after the container is gone and says so. A new container never gets those folders. To make one: in a terminal
`ccc rm` and then `ccc`, on the page "교체" under "실행 환경". Any other difference is still asked about.

## Separate settings

A profile with separate settings does not receive the MCP servers of the home folder
and uses `profiles/<name>/shared/` in place of `~/.agents`, `~/.omx` and `~/.gemini`.
The OpenCode folders stay those in `~/.ccc/tools/`. Separating removes every
server that came from the home folder, also one that is no longer there. The preview
names the servers that stay. A damaged `claude.json` stops the start and is not changed,
because it is the only copy of that list.

`ccc profile rm` also removes the connections of the profile.

`~/.ccc/server/account/connections.json` says which profiles are separate. If it is damaged or was
written by a newer CCC, no container starts and `ccc profile add` and `rm` change nothing, because
a guess could give one company the settings of another. The message names the file. Repair it, or
move it away: then no profile is separate and the accounts have to be connected again.

## What an earlier version left in containers

A session with a connected account had a private folder in the container, with links to the profile. Nothing makes such folders any
more. What they still hold is moved out before CCC removes the container:

| What the session left | What happens to it |
| --- | --- |
| Something with a new name | Moves to the profile under its own name |
| Something whose name the profile has with other content | Moves to `ccc-kept/<day>-<session ID>/` in the profile folder |
| Files that the CLI itself writes again and again: `settings.json`, `config.toml`, histories | Only the newest version, in `ccc-kept/latest/` |
| A folder in which a program had a socket or pipe | Moves to `ccc-kept/<day>-<session ID>/` |
| Logins, caches, databases, logs and process state, names with a leading dot | Ends with the container |

An interruption at any moment leaves the source or the finished copy, and the next attempt goes on from there.

### Before a container is removed

Before CCC removes a container (a replacement at the start, `ccc rm`, `ccc clean`, `ccc @<branch> rm`, the environment page), it looks in the
container for work of sessions. If there is any, it starts the container once and moves it. The conversations and the home of an
Antigravity account go to `~/.gemini/ccc-kept/<day>-<container ID>/account-<login hash>/`, without logins and caches of `.gemini`,
sockets and the links of CCC. Every container can read that place, so files and folders with a leading dot in `~`, `~/.gemini` and
`~/.gemini/antigravity-cli`, such as `.netrc` and `.config`, are not copied either: any of them can hold a login. CCC names them. When the
copy is complete, the folder of the account gets the name `/home/ccc/.ccc-hidden-<login hash>` and has them until the container is
removed. If the copy fails, `~` keeps all its files except logins and caches of `.gemini`, and the container stays. A login under another name, for example in a project folder in `~`, is not recognized.
The copied files are not lost then, but CCC cannot continue the conversations, and sessions in a new container do not see the files. CCC cannot
tell a cache from work, so this copy also has caches such as `~/go`. If something is left or CCC cannot tell, the container stays and
the message names the folders and the command that removes exactly this container. `ccc clean` then goes on with the other containers. `ccc rm --force` and the confirmed
replacement on the page also try to move the work first, then remove the container in any case and say what was still in it.
`ccc @<branch> rm` removes the workspace first. If work is left then, only its container stays; `-f` removes it in any case. Docker creates
the missing project folder again when it starts such a container. CCC removes it afterwards if it is empty.

While a file or folder moves, it is in the profile under the name `.ccc-keep-<session ID>`. If that is
broken off, the next cleanup of the same session removes it and copies again. If the container was
removed by other means before that, the incomplete copy stays, because CCC cannot know from another container that this
session is over. Delete `.ccc-keep-*` by hand when no session with an account of its own uses the profile.

## Continuing a conversation

Every CLI keeps its conversations in a folder of this computer, so they outlive a container.

| CLI | Files | With another account |
| --- | --- | --- |
| Claude | In the profile | Refused, never verified |
| Codex | In the profile | Not noticed: Codex does not say whose login it is |
| Gemini, Antigravity, OpenCode | On this computer in the folder of the tool, in containers in that of the profile | Not noticed |

The prompt hook that CCC adds to Claude and Codex sends the `session_id` that both CLIs
document on its standard input ([Claude](https://code.claude.com/docs/en/hooks),
[Codex](https://learn.chatgpt.com/docs/hooks)). **대화 이어가기** on an ended session
(`sessionStart` with `resumeOf`) opens exactly that conversation, with the same CLI,
environment, profile and folder. It is refused if the conversation is still open in another session, or if the CLI
never reported one, for example because nothing was asked.

A Claude conversation belongs to the account that had it first. CCC compares that account with the one the profile, or this
computer, uses now, and refuses if it is another one or gone. Claude can record its account after the first prompt. CCC then learns it
at a later prompt, unless another session showed the conversation meanwhile. If nobody knows the account, a profile
refuses (`conversation-account`). On this computer, for example with an API key, CCC opens the conversation without a check.

Antigravity reports no conversation. Its button opens the last one, which can belong to
another session. It is refused while another Antigravity session of the project runs that uses the same folder. A session in another
project is not noticed. A conversation that an earlier CCC kept in a container per account cannot be continued (`conversation-gone`).
A conversation that the user picks inside a CLI is neither checked nor blocked.

## Evidence

- Real state files and processes with stand-in login files that nobody may open:
  [accounts](../../src/__tests__/account-feature.test.ts), [return of an earlier login](../../src/__tests__/earlier-login.test.ts),
  [two profiles at once](../../src/__tests__/account-sessions.test.ts), [starts, sign-in and resuming](../../src/__tests__/account-starts.test.ts),
  [work left in containers](../../src/__tests__/session-folder.test.ts), [Antigravity quota parsing](../../src/__tests__/agy-limits.test.ts),
  [agent hooks](../../src/__tests__/agent-activity.test.ts), [Windows hooks](../../src/__tests__/windows-agents.test.ts).
- Real Docker with stand-in logins: [container test](../../scripts/real-tests/account-container.mjs).
- Real Chromium with stand-in logins: [panel alone](../../scripts/real-tests/account-panel.mjs),
  [built page with resuming](../../scripts/real-tests/account-page.cjs).

Verified against live `agy` 1.6.7 on Windows: `agy usage --json` output schema (`groups[].buckets[]`) and `--settings` CLI option.
Not verified, because no real account was used inside automated test runs: that the real Claude runs the status line, that the real Claude and Codex run the hooks and
accept their trust entry, that the real Codex answers the usage questions in a session, that the real interactive Antigravity invokes the session `--settings` `statusLine` hook, and where every version of Antigravity keeps its login.
