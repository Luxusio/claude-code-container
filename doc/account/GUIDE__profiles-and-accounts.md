# Profiles and accounts

A profile holds settings. An account is one real login. A profile can use several
accounts at the same time, and one account can serve several profiles.

## Claude logins

Decision of the user, 2026-12-23. CCC does not read, copy, renew or send a Claude token.

- **Sign-in:** each profile signs in once, on the screen of Claude Code. The login stays in the folder of the profile
  that its containers mount. CCC looks only at whether the file with it exists, and at the account name in `claude.json`.
  The login of this computer stays with this computer: sessions of a profile cannot use it.
- **Choice:** Claude has one login in a profile, so a profile has one Claude account. Another account needs another
  profile. CCC never moves to an account that has quota left. A used-up limit does not refuse a start of the user;
  only work that starts by itself waits.
- **Usage:** Claude Code tells its [status line](https://code.claude.com/docs/en/statusline) what is left. CCC sets a
  status line for the sessions it starts, takes the two windows from it (`/limits`) and then runs the status line
  that the user has set up. So usage appears after the first answer of a session, and only for subscriptions.
  A value is forgotten at its reset time. Not carried over: other fields of the user's `statusLine`, such as `padding`.
- **From earlier versions:** an account that was connected from the Mac stays in the list. Where the profile has no login,
  it says `login`, and **로그인** opens Claude there. With another account in the profile it says `changed`.
  Nothing is deleted.

Codex and Antigravity still work as described below, with logins that CCC holds or hands over.

## What is stored where

| Data | Place |
| --- | --- |
| Which account belongs to which profile, order, separate settings | `~/.ccc/server/account/connections.json`. Hashes and names, no credential |
| Account of each session | `~/.ccc/server/account/sessions.json`, the newest 1000 |
| What Claude last said about its limits | `~/.ccc/server/account/usage.json`. Percent and reset time by login hash |
| Conversation each session showed | `~/.ccc/server/account/conversations.json`. IDs and login hashes, the newest 1000 |
| Codex login of a connected profile | `~/.ccc/server/account/logins/<profile>/`. No container mounts it. The profile keeps a copy without the refresh token |
| MCP servers copied from the home folder | `~/.ccc/server/account/copied-servers.json`. Names only |
| Refresh lock per login, last renewal per copy | `~/.ccc/run/logins/<cli>-<login hash>*` |
| Sessions per account | `~/.ccc/run/accounts-<cli>/`, one file per live process |
| Login of one session | `/dev/shm/ccc-login-<id>` in the container, access token only |
| Everything else of that session | `/home/ccc/.ccc-session-<id>` in the container, links to the profile |
| Work of a session whose own name was taken | `ccc-kept/` in the profile folder |

A connected profile chooses among its connected accounts only. Without a connection
it behaves as before: the CLI uses the login inside the profile. `CCC_CODEX_ACCOUNTS`
and `CCC_AGY_ACCOUNTS` of the terminal command stay valid for profiles without connections. `CCC_CLAUDE_ACCOUNTS` names one profile.

## Choosing

For Codex and Antigravity. For Claude it is the login of the chosen profile.

1. The account the user picked.
2. The account of the conversation that is resumed.
3. Automatic: signed in, not at a known limit, fewest live sessions, then list order.

Unknown usage never counts as a limit. A limit that was measured stays until its reset
time, also if later lookups fail. The page then shows both times. A slow account does
not hold up a start with another one. A window that limits only some models does
not exclude the account while another model group is open.
The server passes the choice to the session process in `CCC_SESSION_ACCOUNT`. It names
the CLI, the login hash and the places to look. A session never moves to another account.

Why an account cannot be used is one fact, `blocked`, with the same reasons everywhere: in
`accountList`, in the usage, as code `account-<reason>` of a refused start, and where a run or an
issue waits. The page words it in `web/accounts/parts/blocked.ts` only.

| Reason | Meaning | Does a sign-in help? |
|---|---|---|
| `login` | Every place answered, and nobody is signed in. | Yes |
| `changed` | Another account is signed in at that place. | Yes, with the first account |
| `unread` | The Keychain gave no answer. Nobody knows. | No, unlock it |
| `missing` | The folder of the profile with the login is not there, for example on a disk that is not connected. `profiles` names them. | No, bring it back or remove the profile |
| `renewal` | The login is there but could not be renewed now, for example without a network. | Only if it keeps failing |
| `limit` | The limit is used up, until `retryAt` if known. | No |

For `unread`, `missing` and `renewal`, whoever waits looks again by itself.
`renewal` and `limit` are notes of an earlier attempt or lookup, and the list tries nothing again. So the
form for a new session still lets the user choose such an account, and the start decides.
**로그인** in the panel opens the CLI of the profile without an account choice. If CCC
still holds an earlier login of that profile, the new one is used after **새 로그인 사용**.

In the panel each account has one visible action at most, the one that helps now. The others
are in its menu. Every change opens a dialog with its effects before it is applied. If the
state changed meanwhile, the dialog stays open and shows the new effects. After a lost
answer nothing is sent again; the page offers to read the present state.

## Settings and login are apart

The profile stays mounted. The session gets its own folder and links to the settings,
plugins, skills and conversations of the profile, including files CCC does not know.
Logins, caches, databases, logs and everything of a running process are left out (table in
`src/credentials/domain/session-folder.ts`). So a session never reaches the Codex daemon of the profile or of another session. Only the access
token is in shared memory, which has 64 MB for the whole container. The token exists as
long as CCC holds a pipe to its helper, so it also disappears when CCC is killed.
Antigravity works differently, see "The home of an Antigravity account".

Sessions of one profile are not separated from each other. They run in one container as
the same user, so one session can read the access token and the CCC key of another
(measured in `scripts/acceptance/3.mjs`). Refresh tokens and the logins of other profiles
stay out of reach. Real separation would need one container or one user per account. The
account page says this as soon as a profile has more than one account; use another profile
to keep accounts apart.

Folders and files with work of the user, such as plans, file history and tasks of Claude, are
created in the profile before the session starts, so a CLI that writes them for the first time
writes there. Anything else that a CLI created itself moves to the profile when the session
ends. CCC never deletes work of a session because its name is taken:

| What the session left | What happens to it |
| --- | --- |
| Something with a new name | Moves to the profile under its own name |
| The same content as in the profile | Nothing to keep |
| Something whose name the profile has with other content | Moves to `ccc-kept/<day>-<session ID>/` in the profile folder, with its own name |
| Files that the CLI itself writes again and again: `settings.json`, `config.toml`, histories (`rewritten` in the table) | Only the newest version, in `ccc-kept/latest/`, so they do not pile up |
| A folder in which a program had a socket or pipe | Moves to `ccc-kept/<day>-<session ID>/`, so later sessions do not share it |
| Logins, caches, databases, logs and process state (`ended` in the table), names with a leading dot | Ends with the session |

The table is about Claude and Codex. The profile folder is `~/.ccc/profiles/<name>/claude` or `codex`. CCC names the place when it uses `ccc-kept`. This message is only information: it can come late or be
missed. CCC never empties `ccc-kept` apart from replacing a file in `latest` by a newer one. Delete there what you do not need.

This also happens after CCC was killed, and at the next start with an account after the container was
stopped. An interruption at any moment leaves the source or the finished copy, and the next cleanup goes
on from there. If a file cannot be copied, for example because the disk is full or the profile folder is
read-only, it stays in the session folder in the container. CCC says so, and the next start with an account
in this container tries again. The session does not wait for that. The login is removed from that folder in any case.

### The home of an Antigravity account

Antigravity has no variable for its folder. It uses `~/.gemini`, so CCC has to give it another `HOME`. All sessions of
one account in one container use the same one, `/home/ccc/.ccc-mac-<login hash>/home`, at the same time and one after
another, like the terminals of one user. Edits, deletions, new files, caches such as `~/go` and conversations simply stay
there. Work does not move when a session ends. `HOME` names this folder by the link `/home/ccc/.ccc-agy-<16 characters>`, because the
path of a socket can have 107 bytes on Linux.

An earlier version made a home per session. The only reason was the login, and sessions of one account use the same access
token anyway. The home was put together from links and taken apart at the end, which lost edits and deletions of linked files.

- The login is one file in shared memory for all sessions of the account. It is removed when the last of them ends, together
  with every other file in `~/.gemini` and `~/.gemini/antigravity-cli` that has a name of a login or cache (`antigravityLogins` in
  the table), such as one of the Gemini CLI. Each
  session has a mark beside it, and starts and ends take turns with a lock on the folder of the account.
- If somebody signs in to another account inside the CLI, the other sessions of this home can see that login until the next
  start or renewal, which puts the login of the account back.
- A sign-out inside the CLI removes the login for all sessions of this home. CCC notices it within a minute and puts the
  login of the account back.
- `settings.json` and `keybindings.json` of `~/.gemini/antigravity-cli` belong to the profile, also if a session creates them. So
  every account and every new container has them. If the CLI replaces the link with a file, CCC gives that file to the profile when the
  last session of the account ends. If the one of the profile changed since the session started, both stay: the account then uses its
  own in this container, and a new container uses the one of the profile. If the file or its folder in the profile is a link to a
  place that the container does not have, the account has a file of its own.
- `~/.gemini` and `~/.gemini/antigravity-cli` have links to the other settings of the profile (`~/.gemini` on this computer), except
  logins, caches and process state. If the CLI replaces such a link with a file, or creates a new one, it belongs to
  this account from then on. The profile and other accounts do not get it, and the account no longer follows the file of the
  profile. Delete it in the session to follow the profile again from the next start. A new container does not have it: to use such a
  setting everywhere, put it into `~/.gemini` on this computer.
- The files that other programs left in `/home/ccc` are not in this `~`. They are still reachable by their full path.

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

A shared folder of the profile that is a link to a place the container does not have is left out
of the session, and the session starts without it. Only a conversation folder like this refuses the start.

Changes to the user MCP list made inside such a session are lost, and MCP servers that need their
own sign-in are not signed in there. Change settings in a session that uses the profile's own login.

A profile with separate settings does not receive the MCP servers of the home folder
and uses `profiles/<name>/shared/` in place of `~/.agents`, `~/.omx` and `~/.gemini`.
OpenCode folders and `ccc remote` still use the shared ones. Separating removes every
server that came from the home folder, also one that is no longer there. The preview
names the servers that stay. A damaged `claude.json` stops the start and is not changed,
because it is the only copy of that list.

`ccc profile rm` also removes the connections and the login that CCC holds for the profile.

`~/.ccc/server/account/connections.json` says which profiles are separate. If it is damaged or was
written by a newer CCC, no container starts and `ccc profile add` and `rm` change nothing, because
a guess could give one company the settings of another. The message names the file. Repair it, or
move it away: then no profile is separate and the accounts have to be connected again.

## Who renews

| Login | Renewed by | One refresh for all sessions |
| --- | --- | --- |
| Mac: Codex, Antigravity | Official CLI on the host | Yes, per login hash |
| Codex login of a connected profile | Official Codex CLI on the host, if installed | Yes, per login hash. Plain `ccc codex` sessions of that profile get it from the host too |
| Claude login of a profile | Claude itself, inside the container | A matter of Claude. Only its own profile can use it |
| Any other login without a connection | The CLI itself | Not guaranteed |

Connecting moves the Codex login out of the profile folder. Containers can write to that
folder, so a host program must not run in it, and its refresh token must not stay there.
Codex processes that already use this login should be ended first.

The profile keeps an `auth.json` with access only. Codex inside Claude sessions, `ccc shell`
and scripts uses it, and so does an earlier CCC until that access expires. Every start of CCC
in the profile renews it if it is about to expire, also a Docker shell from the page. Such a
start waits two seconds for the renewal at most. The renewal goes on, and the copy follows
while the server or that session runs, or at the next start. An expired one is removed, so Codex asks
for a sign-in. A sign-in there makes the profile use its own login again until the new one
is connected.

The complete file goes back to the profile when no account uses it any more: after a
disconnect, after the only profile that used it was removed, and at the next start of the
server if CCC ended in between. A login that is being renewed at that start does not hold up the
others, and the server tries it again every 30 seconds. The same holds after a disconnect if the
folder of the profile cannot take the login, for example because it is not writable: the account
leaves the list, and CCC holds the login until it can go back. If the folder of a profile is missing, CCC
keeps the login it holds for it, because the folder can come back. `ccc profile rm` deletes that
login, also after the folder was deleted by hand. `ccc codex logout` also puts it back first, so Codex signs out
the real login. If the profile has a sign-in to another account at that time, CCC keeps the
held login where it is, and `logout` ends only the other one. The held login is used again once
that sign-in is gone. Connecting the other sign-in deletes it. The previews say all of this.
A newer sign-in to the same account replaces the held file, also at `logout`: CCC drops the
older login first, so the account is signed out. An older login of the same account, for example
from a restored backup, never replaces the held one: the copy of the held one takes its place. If
both were issued in the same second, both stay, and connecting asks for a new sign-in. An API key in the profile replaces nothing.
While CCC renews the held login, connecting, disconnecting and `logout` are refused for that
moment. To return to an earlier CCC version, disconnect first.

The CLI that renews runs in its own session. The end of a terminal, of CCC or of the
server does not stop it, and nobody starts a second one meanwhile. Callers wait up to
20 seconds. Only a CLI that takes longer than five minutes is stopped. If one copy of an
account cannot be renewed, the next copy is tried. A CLI that leaves a login alone while it
still works has not failed; CCC asks it again once the login has expired.

## Continuing a conversation

Where each CLI keeps its conversations is written once, in `src/agent/domain/runtimes.ts`. Accounts,
environments and sessions read it there.

| CLI | Files | Other account | Renewed login while running |
| --- | --- | --- | --- |
| Claude, Codex | In the profile, survive a new container | Refused, never verified | Read by the running process |
| Antigravity 1.6.1 | Per account in the container. Kept as files when CCC removes it | Refused | Not read. Resume the conversation |

The prompt hook that CCC adds to Claude and Codex sends the `session_id` that both CLIs
document on its standard input ([Claude](https://code.claude.com/docs/en/hooks),
[Codex](https://learn.chatgpt.com/docs/hooks)). **대화 이어가기** on an ended session
(`sessionStart` with `resumeOf`) opens exactly that conversation, with the same CLI,
environment, profile and folder. It uses the account that had the conversation first, also if
the user later opened it inside a session of another account. It is refused if that account is
not connected or signed in, if the conversation is still open in another session, or if the CLI
never reported one, for example because nothing was asked. A CLI can record its account after the
first prompt. CCC then learns it at a later prompt, unless another session showed the conversation
meanwhile. Without a known account the conversation is refused (`conversation-account`),
also if the request names an account.

Sessions on this computer use the login that the computer has now. CCC compares the account in
`~/.claude.json` or `~/.codex/auth.json` with the one at the first prompt and refuses if it is
another one or gone. If CCC could not tell the account at the first prompt, for example with an API
key or `CODEX_HOME`, it opens the conversation without a check.

Antigravity reports no conversation. Its button opens the last one, which can belong to
another session. It is refused while another Antigravity session of the project with the same
environment and profile runs, unless that is known to use another account. A session in another
project on this computer is not noticed. A conversation that the user picks inside a CLI is
neither checked nor blocked.

## Evidence

- Real processes and locks with a stand-in Keychain, CLIs and OAuth server:
  [refresh](../../src/__tests__/account-refresh.test.ts), [login folder](../../src/__tests__/mac-login.test.ts),
  [two accounts and two profiles](../../src/__tests__/account-sessions.test.ts),
  [unconfirmed starts, sign-in and resuming](../../src/__tests__/account-starts.test.ts).
- Real Docker with stand-in logins: [container test](../../scripts/real-tests/account-container.mjs).
- Real Chromium with stand-in logins: [panel alone](../../scripts/real-tests/account-panel.mjs),
  [built page with resuming](../../scripts/real-tests/account-page.cjs).
- Real CLIs reading a replaced login: [earlier rotation test](../credentials/GUIDE__mac-session-accounts.md#evidence-and-limits).

Not verified: that the real Claude runs the status line as documented, that the real Claude and Codex run the reporting hook as documented and accept
its trust entry, what Codex does with a login file without a refresh token near expiry, separate
Codex daemons of two real accounts in one profile, natural expiry of a real account, renewal of a profile's Codex login by the
real host CLI, real CLIs that read their login through a link or resume from the linked
folders, and a second real account in one profile through this path. A refresh token that
was used while the renewing CLI itself was killed is lost. The user has to sign in again.
