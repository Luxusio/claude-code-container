# Profiles and accounts

A profile holds settings. An account is one real login. A profile can use several
accounts at the same time, and one account can serve several profiles.

## What is stored where

| Data | Place |
| --- | --- |
| Which account belongs to which profile, order, separate settings | `~/.ccc/server/account/connections.json`. Hashes and names, no credential |
| Account of each session | `~/.ccc/server/account/sessions.json`, the newest 1000 |
| Codex login of a connected profile | `~/.ccc/server/account/logins/<profile>/`. No container mounts it |
| MCP servers copied from the home folder | `~/.ccc/server/account/copied-servers.json`. Names only |
| Refresh lock and last renewal per login | `~/.ccc/run/logins/<cli>-<login hash>.*` |
| Sessions per account | `~/.ccc/run/accounts-<cli>/`, one file per live process |
| Login of one session | `/dev/shm/ccc-login-<id>` in the container, access token only |
| Everything else of that session | `/home/ccc/.ccc-session-<id>` in the container, links to the profile |

A connected profile chooses among its connected accounts only. Without a connection
it behaves as before: the CLI uses the login inside the profile. The pool variables
of the terminal command stay valid for profiles without connections.

## Choosing

1. The account the user picked.
2. The account of the conversation that is resumed.
3. Automatic: signed in, not at a known limit, fewest live sessions, then list order.

Unknown usage never counts as a limit. A limit that was measured stays until its reset
time, also if later lookups fail. The page then shows both times. A slow account does
not hold up a start with another one. A window that limits only some models does
not exclude the account while another model group is open.
The server passes the choice to the session process in `CCC_SESSION_ACCOUNT`. It names
the CLI, the login hash and the places to look. A session never moves to another account.

A start is refused with `account-login` if nobody is signed in, and with `account-renewal`
if the login is there but could not be renewed now, for example without a network.
**로그인** in the panel opens the CLI of the profile without an account choice. If CCC
still holds an earlier login of that profile, the new one is used after **새 로그인 사용**.

## Settings and login are apart

The profile stays mounted. The session gets its own folder and links to the settings,
plugins, skills and conversations of the profile, including files CCC does not know.
Logins, caches, databases and logs are left out (list in `mac-login.ts`). Only the access
token is in shared memory, which has 64 MB for the whole container. The token exists as
long as CCC holds a pipe to its helper, so it also disappears when CCC is killed.
Antigravity gets the settings of its folder too, but keeps its conversations per account.

A file that a CLI replaces instead of editing (for example `settings.json`) can end up
in the session folder only. Changes to the user MCP list made inside such a session are
lost, and MCP servers that need their own sign-in are not signed in there. Change
settings in a session that uses the profile's own login.

A profile with separate settings does not receive the MCP servers of the home folder
and uses `profiles/<name>/shared/` in place of `~/.agents`, `~/.omx` and `~/.gemini`.
OpenCode folders and `ccc remote` still use the shared ones. Separating removes every
server that came from the home folder, also one that is no longer there. The preview
names the servers that stay. A damaged `claude.json` stops the start and is not changed,
because it is the only copy of that list.

`ccc profile rm` also removes the connections and the login that CCC holds for the profile.

## Who renews

| Login | Renewed by | One refresh for all sessions |
| --- | --- | --- |
| Mac: Claude, Codex, Antigravity | Official CLI on the host | Yes, per login hash |
| Codex login of a connected profile | Official Codex CLI on the host, if installed | Yes, per login hash. Plain `ccc codex` sessions of that profile get it from the host too |
| Claude login of a profile | Claude inside the container | Not guaranteed. Only its own profile can use it |
| Any other login without a connection | The CLI itself | Not guaranteed |

Connecting moves the Codex login out of the profile folder. Containers can write to that
folder, so a host program must not run in it, and its refresh token must not stay there.
Codex processes that already use this login should be ended first. `codex` inside
`ccc shell` asks for a sign-in. A sign-in there makes the profile use its own login again
until the new one is connected.

The CLI that renews runs in its own session. The end of a terminal, of CCC or of the
server does not stop it, and nobody starts a second one meanwhile. Callers wait up to
20 seconds. Only a CLI that takes longer than five minutes is stopped.

A Claude login of a profile cannot serve another profile. On macOS the CLI moves such a
login into the Keychain, and no other way to renew it was verified. So two Claude
accounts in one profile work only if one of them is the login of the Mac.

## Continuing a conversation

| CLI | Files | Other account | Renewed login while running |
| --- | --- | --- | --- |
| Claude, Codex | In the profile, survive a new container | Refused, never verified | Read by the running process |
| Antigravity 1.6.1 | Per account in the container, lost with it | Refused | Not read. Resume the conversation |

`sessionStart` with `resumeOf` opens the list of conversations of the CLI (the last one
for Antigravity) and allows only the account of that earlier session. The CLI's own resume
command in a terminal is neither checked nor blocked.

## Evidence

- Real processes and locks with a stand-in Keychain, CLIs and OAuth server:
  [refresh](../../src/__tests__/account-refresh.test.ts), [login folder](../../src/__tests__/mac-login.test.ts),
  [two accounts and two profiles](../../src/__tests__/account-sessions.test.ts),
  [unconfirmed starts, sign-in and resuming](../../src/__tests__/account-starts.test.ts).
- Real Docker with stand-in logins: [container test](../../scripts/real-tests/account-container.mjs).
- Real Chromium with stand-in logins: [panel test](../../scripts/real-tests/account-panel.mjs).
- Real CLIs reading a replaced login: [earlier rotation test](../credentials/GUIDE__mac-session-accounts.md#evidence-and-limits).

Not verified: natural expiry of a real account, renewal of a profile's Codex login by the
real host CLI, real CLIs that read their login through a link or resume from the linked
folders, and a second real account in one profile through this path. A refresh token that
was used while the renewing CLI itself was killed is lost. The user has to sign in again.
