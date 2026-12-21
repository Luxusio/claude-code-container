# Profiles and accounts

A profile holds settings. An account is one real login. A profile can use several
accounts at the same time, and one account can serve several profiles.

## What is stored where

| Data | Place |
| --- | --- |
| Which account belongs to which profile, order, separate settings | `~/.ccc/server/account/connections.json`. Hashes and names, no credential |
| Account of each session | `~/.ccc/server/account/sessions.json`, the newest 1000 |
| Refresh lock and last failure per login | `~/.ccc/run/logins/<cli>-<login hash>.*` |
| Sessions per account | `~/.ccc/run/accounts-<cli>/`, one file per live process |
| Login of one session | `/dev/shm/ccc-login-<id>` in the container, access token only |

A connected profile chooses among its connected accounts only. Without a connection
it behaves as before: the CLI uses the login inside the profile. The pool variables
of the terminal command stay valid for profiles without connections.

## Choosing

1. The account the user picked.
2. The account of the conversation that is resumed.
3. Automatic: signed in, not at a known limit, fewest live sessions, then list order.

Unknown usage never counts as a limit. A window that limits only some models does
not exclude the account while another model group is open.
The server passes the choice to the session process in `CCC_SESSION_ACCOUNT`. It names
the CLI, the login hash and the places to look. A session never moves to another account.

## Settings and login are apart

The profile stays mounted. The session gets its own folder in container memory and
links to the settings, plugins, skills and conversations of the profile. The login and
every unknown file that the CLI writes stay in that folder. The folder exists as long
as CCC holds a pipe to its helper, so it also disappears when CCC is killed.

A file that a CLI replaces instead of editing (for example `settings.json`) can end up
in the session folder only. Changes to the user MCP list made inside such a session are
lost, and MCP servers that need their own sign-in are not signed in there. Change
settings in a session that uses the profile's own login.

A profile with separate settings does not receive the MCP servers of the home folder
and uses `profiles/<name>/shared/` in place of `~/.agents`, `~/.omx` and `~/.gemini`.
OpenCode folders and `ccc remote` still use the shared ones.

## Who renews

| Login | Renewed by | One refresh for all sessions |
| --- | --- | --- |
| Mac: Claude, Codex, Antigravity | Official CLI on the host | Yes, per login hash |
| Codex login of a connected profile | Official Codex CLI on the host, if installed | Yes, per login hash |
| Claude login of a profile | Claude inside the container | Not guaranteed. Only its own profile can use it |
| Any login without a connection | The CLI itself | Not guaranteed |

Terminal sessions that use a profile's own Codex login without a connection still renew
it themselves. CCC cannot coordinate those with the host.

## Continuing a conversation

| CLI | Files | Other account | Renewed login while running |
| --- | --- | --- | --- |
| Claude, Codex | In the profile, survive a new container | Refused, never verified | Read by the running process |
| Antigravity 1.6.1 | Per account in the container, lost with it | Refused | Not read. Resume the conversation |

The server can apply the account rule (`resumeOf`), but the page has no resume action
yet because sessions do not record the conversation ID of their CLI.

## Evidence

- Real processes and locks with a stand-in Keychain, CLIs and OAuth server:
  [refresh](../../src/__tests__/account-refresh.test.ts), [login folder](../../src/__tests__/mac-login.test.ts),
  [two accounts and two profiles](../../src/__tests__/account-sessions.test.ts).
- Real Docker with stand-in logins: [container test](../../scripts/real-tests/account-container.mjs).
- Real Chromium with stand-in logins: [panel test](../../scripts/real-tests/account-panel.mjs).
- Real CLIs reading a replaced login: [earlier rotation test](../credentials/GUIDE__mac-session-accounts.md#evidence-and-limits).

Not verified: natural expiry of a real account, renewal of a profile's Codex login by the
host CLI, resuming with a real CLI from the linked folders, and a second real account
in one profile through this path. A refresh token that was used while CCC and the CLI
were killed is lost. The user has to sign in again.
