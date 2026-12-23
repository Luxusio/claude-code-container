# Review: places where CCC decided by guessing

Date: 2026-12-22. Scope: everything in `src/` and `web/` that this build added or changed since `d3587b7c`.

Since 2026-12-23 CCC holds and renews no login any more ([decision](../account/GUIDE__profiles-and-accounts.md#logins)). The entries about
that (1, 2, 7 to 7c, 8 and what names `mac-login.ts`) describe code and tests that are gone.

Rule: code decides from a fact that CCC stored itself or that can be checked. What cannot be known is unknown. Unknown is a
state of its own. It never leads to a deletion, a second write or a "done".

"Tried" says how the wrong case was shown: **test** means that a test fails with the old code and passes now, **run** means
that it was started by hand, **read** means that it follows from the code and was not run.

## 1. Replaced here

Sorted by damage. Unless another file is named, the tests are in `src/__tests__/account-feature.test.ts`.

| # | Where | What was guessed | Concrete damage | Fact used now | Tried |
|---|---|---|---|---|---|
| 1 | `src/credentials/adapters/renewal.ts` | From the hours since the start: a renewal hangs, so its process may be killed. | The computer sleeps during a renewal. After waking, another process kills the CLI while it stores the new login. The old refresh token is used up, so the account is signed out. | The run has its own clock in its own process group. Nobody else ends it. It runs as long as its process with the recorded start time exists. | test |
| 2 | `src/credentials/adapters/kept-login.ts` | From the place: a login that lies in the profile is newer than the one CCC holds. | The user restores a backup. The old login wins and the valid one is deleted. | The issue time inside the token. If it is equal or missing, both logins stay. The same comparison decides for giving back, connecting, the list of logins and plain sessions. | test |
| 3 | `src/system/application/update.ts`, `domain/update.ts` | From a missing answer: there are no sessions. | The terminal owner is slow for a moment. The restart replaces it, and the saved output of its sessions is gone. | Only `owner-absent` means none. Otherwise the list is unknown, a reachable owner stays, and the panel shows it as not answering. `system-unknown-sessions.test.ts` | test |
| 4 | `src/account/application/accounts.ts` `apply` | From a missing folder: the profile was removed. | `~/.ccc/profiles` is on a disk that is not connected. Any change of another profile deletes the connections of all missing ones, and a server start deletes the login held for a single missing one. | Only removing a profile (`ccc profile rm`, or a new one of that name) deletes its connections and its held login. | test |
| 5 | `src/account/adapters/profile-settings.ts` | A damaged `~/.claude.json` has no MCP servers. | A CLI is writing the file at that moment. "설정 분리" then finds no copied servers and leaves those of the home folder in the company profile. | Only a missing file is empty. A damaged one refuses with `state-unreadable`, and the page names the file. | test, page |
| 6 | `src/mcp-forward.ts` | A damaged `claude.json` of a shared profile is empty. | The next start overwrites it. Project history and trust of that profile are lost. | The start still works, but the unreadable content is kept beside it as `claude.json.unreadable-<time>`. | test |
| 7 | `src/credentials/adapters/login.ts` and its callers | Any failure of `security` means that there is no login. | With a locked Keychain the page says "로그인 필요". The user signs in again, which ends the valid login. | Exit code 44 of `security` is "no such item". Everything else is `unreadable`, and a session start waits instead of asking for a login. | test, run |
| 7a | `src/account/application/accounts.ts` `usageRows` | A missing usage answer means that a sign-in is needed. | With a locked Keychain the dashboard says "로그인 필요". | "login" only if the place answered that there is none, otherwise "failed". | test |
| 7b | same | The last answer of the provider still describes the present login. | The user signs out on the Mac. The dashboard row keeps "ready" with the old number while the server runs. | What the place says now comes first. The old windows stay as old numbers only, and the widget says what is wrong beside them. | test |
| 7c | same, `list` and starts | An account whose login lies in a profile with a missing folder has no login. | The dashboard and a start ask for a sign-in, although CCC still holds the login. | A saved source without a folder is a place that gave no answer: `blocked:{reason:"missing",profiles}`, "failed" for the usage, `account-missing` for a start. | test |
| 7d | `src/account/adapters/forget.ts` | The source "mac" is a profile named mac. | `ccc profile rm mac` says "removed" and changes nothing. | As a source, "mac" is always the login of this computer. `index-command-dispatch.test.ts` | test |
| 8 | `src/credentials/domain/session-account.ts` | The word `login` or `logout` anywhere in the arguments is the command. | `codex exec logout` is a prompt. CCC gave back the held login and used the wrong account. | The command is found by the options of Codex that CCC already lists. | test |
| 9 | `src/inbox/adapters/agents.ts`, `presentation/feature.ts` | A question that the coordinator does not know is over. | The coordinator lost its records. The question of a running agent closes, and the agent waits for ever. | The question closes only if the session list says that the session ended or does not exist. Without an answer, and while the session runs, it stays and is checked again. `inbox-delivery.test.ts` | test |
| 10 | `src/environment/adapters/container.ts` | From the words "No such container": it is gone. | Another engine or version says it in other words, or the words are part of another failure. | The complete list of containers does not have the ID. `environment-prepared.test.ts` | test |
| 11 | `src/environment/adapters/mise.ts` | The output lacks "untrusted", so the files are trusted. | A new version of mise words it differently. The panel says that an untrusted file is trusted. | Every line has to end with `: trusted`. Anything else is not trusted. `environment-prepared.test.ts` | test |
| 12 | `src/system/adapters/login-item.ts` | launchd did not answer, so the start at login is on. | The page says "on" although the user turned it off in the system settings. | A failed question gives `unknown`, which the page can already show. `system-login.test.ts` | test |
| 13 | `src/session` (cleanup) | From the text of an error: a successor is still responsible. | Changing the wording changes who cleans up. | The error has a class of its own, `CleanupResponsibilityIncomplete`. `architecture/session-cleanup.test.ts` | read |
| 14 | `src/terminal/composition/owner-process.ts` `shutdown` | A journal that cannot be read belongs to this owner. | A successor's journal is unreadable for a moment. The old owner deletes it, and the list of running shells is lost. | Missing, unreadable and the ID of an owner are three answers. Only the own journal is written or deleted. An unreadable one is set aside, never deleted. `terminal-facts.test.ts` | test |
| 15 | `src/terminal/adapters/node-pty.ts` | Every error of `process.kill` means that the process is gone. | A job started with `sudo` gives `EPERM`. The session counts as ended while the job runs. | Only `ESRCH` is gone. No answer of `ps` is unknown. `terminal-facts.test.ts` | test |
| 16 | `src/terminal/adapters/owner-client.ts` `ownerStatus` | From the text of an error: the folder is unsafe. | Another wording makes CCC go on in a folder that other users can write to. | The folder is checked by itself, before anything is read. `terminal-facts.test.ts` | test |
| 17 | `src/server/adapters/jobs.ts` | A session that five looks do not show never started. | The user starts the job again and it runs twice. | The job waits until the owner confirms the start or shows that nothing was opened (`61f23360`). | test |
| 18 | `src/account/application/accounts.ts` and every screen that shows an account | Each place derived the cause again: from `state`, `unread`, a missing number, or the code of a refusal. | A missing profile folder was "로그인 필요" in two places and a network problem in a third. A signed-out account showed a bare 70%. | The server says the cause once, as `Blocked` in `src/account/domain/blocked.ts`. `web/accounts/parts/blocked.ts` is the only place of the page that words it. | test, page |

Common cause of 3, 5, 6, 7, 9, 10 and 12: one value stood for "there is nothing" and for "nobody could tell". These functions
now return or throw the two apart, so a caller cannot mix them up by accident.

## 2. Open, in files that another worktree has changed

Sorted by damage. All of them are read, not run. 2.1, 2.2, 2.3 and 2.8 are solved, see rows 14 to 17 above. The others keep
their numbers. On 2026-12-22 at 19:10 none of them was solved in the branches `claude/ccc-git` and `claude/ccc-repository`.

2.4 to 2.7 (Git) are solved: `git-remote`, `git-protection` and `git-answers` in `src/__tests__` hold their tests.

### 2.9 Smaller ones

| Where | Guess and result | Proposal |
|---|---|---|
| `src/terminal/application/sessions.ts` (`messages`, `system`) | 20 seconds of silence mean a closed window. Only the right to type moves. | Keep it. The lease is given back when the window answers. |
| `src/server/adapters/session-folders.ts` (`messages`, `repository`) | A terminal of the user works in the first folder of the project. | Store the folder at the start, and show "unknown" without it. |

## 3. Unavoidable

The outside program offers nothing better. "Shown as" was checked in the code.

| Where | Guess | Why there is no fact | Shown as | Can it delete, write twice or say "done"? |
|---|---|---|---|---|
| `src/repository/adapters/git.ts` `remoteFailure` | Sign-in or host key, from the text of Git. | Git ends with 128 for all of them. | A more exact text of the same refusal. | No |
| `src/environment/adapters/mise.ts` | `: trusted` in the text. | `mise trust --show` has no JSON. | Anything else is not trusted. | No |
| `src/credentials/adapters/quota-response.ts` | The English labels of `agy`. | It has no machine-readable output. | `unsupported` | No |
| `src/credentials/adapters/quota.ts` | HTTP 429 is the limit of the lookup. | The provider gives only the code. | `limited` | No |
| `src/credentials/domain/session-account.ts` for Claude and Antigravity | A word such as `login` in the arguments is the command. | Their options are not known to CCC. | The session uses the login of the profile. | No, but it can use another account than the connected one |
| `src/integration/adapters/http.ts` | 409 or 422 means that it exists already. | Trackers differ. | It is looked up. If it is not found, the result is `unconfirmed`. | No, it is never sent again |
| `src/container-runtime.ts` | The cause of a Docker failure, from its text. | The command line has no codes. | Only a hint below the original text. | No |
| `web/app/page.ts` | A part of the page is missing, from the text of the browser. | Browsers give no code for a failed `import()`. | A text that asks to load the page again. | No |
| `src/git/adapters/history.ts` | A stash without a message, from `WIP on`. | Git stores only the text. | A label | No |

## 4. Left as it is, because it does no damage

- `src/automation/adapters/sandbox.ts`: `heap` or `memory` in the error output chooses the text of a run that failed anyway.
- `src/server/adapters/names.ts`: a session that is missing from the list for 60 seconds loses the name the user gave it.
- `src/system/adapters/installation.ts` `readiness`: any failure within 45 seconds is "does not start", so the update is refused.
- `src/credentials/adapters/mac-login.ts`: any failed write is reported as a full disk. Nothing is replaced in that case.
- `src/web/adapters/images.ts`: pasted images are deleted after 24 hours. That is a documented period, not a guess.
- `src/agent/domain/activity.ts`: hook events that arrive late can show the wrong activity until the next one.

Unknown results of messages, jobs, inbox answers, automation steps and merge requests already have a state of their own.

## 5. Proposal: one folder per account for Claude and Codex too

Not done. It follows from reading the code only. Antigravity sessions of one account now share one home (see
[the guide](../account/GUIDE__profiles-and-accounts.md)). Claude and Codex still get a folder per session, put together from links
and taken apart at the end by `keep` and `save` in `src/credentials/adapters/session-folder.ts`.

- What would change: `CLAUDE_CONFIG_DIR` and `CODEX_HOME` name one folder per profile and account in the container, with the same
  links to the profile. The login is one file per account in shared memory. `keep`, the second names in `ccc-kept`, `latest`
  and the cleanup of earlier sessions go away. Only the rescue before the removal of a container stays.
- What it would solve: a replaced `settings.json` or `config.toml` holds in the next session of the account. Today it goes to
  `ccc-kept/latest` and the next session starts with the old one.
- Why it is not the same case: here the profile is meant to be the common place of all accounts and of plain sessions.

| Risk | Consequence |
|---|---|
| A file that a CLI creates or replaces stays in the container, not in the profile. | Other accounts, plain sessions and other containers do not see it. Today a new name reaches the profile at the end of the session. |
| More work exists only in the container. | It is lost if somebody removes the container without CCC, for example with `docker system prune`. |
| `.claude.json` is made for each session from the MCP servers of the profile. | A shared one needs a rule for servers that the profile changed or removed meanwhile. |
| Codex keeps databases, a daemon and its socket in `CODEX_HOME`. | Sessions of one account would share them. This must be tried with the real CLI, also with two versions of it. |
| `/login` or `/logout` in one session. | It reaches the other sessions of the account until the next renewal. |

A smaller step with less risk: keep the folder per session, and only decide where a replaced settings file belongs.
