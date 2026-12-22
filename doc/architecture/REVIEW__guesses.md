# Review: places where CCC decided by guessing

Date: 2026-12-22. Scope: everything in `src/` and `web/` that this build added or changed since `d3587b7c`.

Rule: code decides from a fact that CCC stored itself or that can be checked. What cannot be known is unknown. Unknown is a
state of its own. It never leads to a deletion, a second write or a "done".

"Tried" says how the wrong case was shown: **test** means that a test fails with the old code and passes now, **run** means
that it was started by hand, **read** means that it follows from the code and was not run.

## 1. Replaced here

Sorted by damage. Unless another file is named, the tests are in `src/__tests__/account-facts.test.ts`.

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
| 7b | same | The last answer of the provider still describes the present login. | The user signs out on the Mac. The dashboard row keeps "ready" with the old number while the server runs. | What the place says now comes first. The old windows stay as old numbers only. The widget must still show the state, see the proposal below. | test |
| 7c | same, `list` and starts | An account whose login lies in a profile with a missing folder has no login. | The dashboard and a start ask for a sign-in, although CCC still holds the login. | A saved source without a folder is a place that gave no answer: `unread:true` with `missingSources`, "failed" for the usage, `account-renewal` for a start. | test |
| 7d | `src/account/adapters/forget.ts` | The source "mac" is a profile named mac. | `ccc profile rm mac` says "removed" and changes nothing. | As a source, "mac" is always the login of this computer. `index-command-dispatch.test.ts` | test |
| 8 | `src/credentials/domain/session-account.ts` | The word `login` or `logout` anywhere in the arguments is the command. | `codex exec logout` is a prompt. CCC gave back the held login and used the wrong account. | The command is found by the options of Codex that CCC already lists. | test |
| 9 | `src/inbox/adapters/agents.ts`, `presentation/feature.ts` | A question that the coordinator does not know is over. | The coordinator lost its records. The question of a running agent closes, and the agent waits for ever. | The question closes only if the session list says that the session ended or does not exist. Without an answer, and while the session runs, it stays and is checked again. `inbox-delivery.test.ts` | test |
| 10 | `src/environment/adapters/container.ts` | From the words "No such container": it is gone. | Another engine or version says it in other words, or the words are part of another failure. | The complete list of containers does not have the ID. `environment-prepared.test.ts` | test |
| 11 | `src/environment/adapters/mise.ts` | The output lacks "untrusted", so the files are trusted. | A new version of mise words it differently. The panel says that an untrusted file is trusted. | Every line has to end with `: trusted`. Anything else is not trusted. `environment-prepared.test.ts` | test |
| 12 | `src/system/adapters/login-item.ts` | launchd did not answer, so the start at login is on. | The page says "on" although the user turned it off in the system settings. | A failed question gives `unknown`, which the page can already show. `system-login.test.ts` | test |
| 13 | `src/session` (cleanup) | From the text of an error: a successor is still responsible. | Changing the wording changes who cleans up. | The error has a class of its own, `CleanupResponsibilityIncomplete`. `architecture/session-cleanup.test.ts` | read |

Common cause of 3, 5, 6, 7, 9, 10 and 12: one value stood for "there is nothing" and for "nobody could tell". These functions
now return or throw the two apart, so a caller cannot mix them up by accident.

## 2. Open, in files that another worktree has changed

Sorted by damage. All of them are read, not run.

### 2.1 `src/terminal/composition/owner-process.ts` `shutdown` (worktrees `messages`, `system`)

- Guess: `(journalOwner(directory) ?? id) === id`. A journal that cannot be read belongs to this owner.
- Wrong: a successor's journal is damaged or unreadable for a moment. The old owner deletes or overwrites it, and the list
  of running shells is lost.
- Proposal: `journalOwner` returns `{state:"missing"} | {state:"unreadable"} | {state:"owner",id}`. Write or delete only for
  `missing` and for the own `id`. Rename an `unreadable` one to `<name>.unreadable-<time>` and never delete it.

### 2.2 `src/terminal/adapters/node-pty.ts` `signal`, `foreground`, `hangUp` (worktrees `acceptance2`, `messages`, `system`)

- Guess: every error of `process.kill` means that the process is gone, and a failed `ps` means that there is no foreground job.
- Wrong: a job started with `sudo` gives `EPERM`. The session is reported as ended while the job runs.
- Proposal: `signal` returns `"sent" | "gone" | "unknown"`, and only `ESRCH` is `gone`. `foreground` returns
  `{job?: number} | undefined`, undefined if `ps` gave no answer. `hangUp` returns true only if the shell exited, the job was
  known and it is `gone`. False already means "not confirmed" for its caller.

### 2.3 `src/server/adapters/jobs.ts` `settleStart` (worktree `system`): solved there

- Guess: five looks, one second apart, do not show the session, so it never started.
- Wrong: the owner is busy for longer. The job is reported as failed and its account is given back, then the CLI starts. The
  user starts the job again and it runs twice.
- Commit `61f23360` of `claude/ccc-system` removes the function. The job now waits until the owner confirms the start or
  shows that nothing was opened. Nothing is left to do after that branch is merged.

### 2.4 `src/git/adapters/remotes.ts` push (worktree `git`)

- Guess: without a porcelain line, exit code 1 is a clear refusal. After it, "원격은 그대로입니다" is said even if the remote gave
  no answer.
- Wrong: the connection breaks and asking again fails too. The page says that nothing changed, but the push may have arrived.
- Proposal: `clear` only by the porcelain mark `!`. Say that the remote is unchanged only if `now` was read and equals `there`.
  With `now === undefined` always throw `unconfirmed`:
  `if (now !== here) throw clear && now !== undefined ? refused(...) : new ServerError("unconfirmed",...)`.
  A local hook that stopped the push then needs the answer of the remote, which is the fact.

### 2.5 `src/git/adapters/repository.ts` `handled` (worktree `git`)

- Guess: with `moved`, one commit with the same author and time is the cherry-picked one, even if its subject differs.
- Wrong: a script made two commits in one second. The step counts as done and a commit is left out.
- Proposal: `yes` only by the panel's own mark, by Git's line of `-x` or revert, or by the same patch ID. Replace the line
  `if (moved) return ... ? "yes" : "unknown"` by a comparison of the patch IDs of `like`, and return `unknown` if none is equal.

### 2.6 `src/integration/adapters/checkout.ts` (worktree `git`, since 14:50)

- Guess: every failure of Git means that there is no remote, no branch or no such ref.
- Wrong: the repository is damaged or slow. `hasBranch` says no, and the issue gets a second branch; a merge request is
  offered without its repository.
- Proposal: this patch. It was tested here before the other worktree changed the file. It needs the new type of the patterns
  of `refs` kept as it is there. Its callers already pass the error on.

```diff
diff --git a/src/integration/adapters/checkout.ts b/src/integration/adapters/checkout.ts
index 491424d0..abbf4a25 100644
--- a/src/integration/adapters/checkout.ts
+++ b/src/integration/adapters/checkout.ts
@@ -1,16 +1,34 @@
+import { lstat, realpath } from "node:fs/promises";
+import { dirname, join } from "node:path";
 import { ask, type Args } from "../../git/adapters/process.js";
-import { targetBranch } from "../domain/index.js";
+import { IntegrationError, targetBranch } from "../domain/index.js";

-/** Reads only, contacts nothing. The answer is small, whoever wrote the configuration. */
-async function git(cwd: string, ...args: Args<"safe">) {
-    const {code,out,stopped} = await ask(args,{cwd,timeout:5000,limit:65536}).catch(() => ({code:null,out:Buffer.alloc(0),stopped:undefined}));
-    return code === 0 && !stopped ? out.toString("utf8").trim() || undefined : undefined;
+/** Reads only, contacts nothing. Undefined: Git says that there is nothing. It throws if nobody can tell, because a branch or
+ *  a remote that only seems to be missing would be made again or left out.
+ *  `none`: the exit code by which this command says so. */
+async function git(cwd: string, none: number | undefined, ...args: Args<"safe">) {
+    const {code,out,stopped} = await ask(args,{cwd,timeout:20000,limit:65536}).catch(() => ({code:null,out:Buffer.alloc(0),stopped:undefined}));
+    // Nobody writes an address or a name of that size. It fits nothing that CCC knows.
+    if (stopped === "size") return undefined;
+    if (!stopped && code === 0) return out.toString("utf8").trim() || undefined;
+    if (!stopped && code !== null && (code === none || !await versioned(cwd))) return undefined;
+    throw new IntegrationError("failed","작업 폴더의 Git 정보를 읽지 못했습니다. 폴더가 있는지, Git에서 열리는지 확인한 뒤 다시 시도하세요.");
 }
-const refs = async (cwd: string, ...patterns: string[]) => (await git(cwd,"for-each-ref","--format=%(refname)",...patterns))?.split("\n") ?? [];
+/** Git ends with the same code for a folder without a repository and for one it cannot read. */
+async function versioned(cwd: string) {
+    const folder = await realpath(cwd).catch(() => undefined);
+    if (folder === undefined) return true;
+    for (let at = folder; ; at = dirname(at)) {
+        const found = await lstat(join(at,".git")).then(() => true,error => (error as NodeJS.ErrnoException).code !== "ENOENT");
+        if (found) return true;
+        if (at === dirname(at)) return false;
+    }
+}
+const refs = async (cwd: string, ...patterns: string[]) => (await git(cwd,undefined,"for-each-ref","--format=%(refname)",...patterns))?.split("\n") ?? [];

 /** Remote and branch of a connected folder. */
 export async function describeCheckout(cwd: string): Promise<{remote?: string; branch?: string}> {
-    const [remote,branch] = await Promise.all([git(cwd,"config","--get","remote.origin.url"),git(cwd,"symbolic-ref","--quiet","HEAD")]);
+    const [remote,branch] = await Promise.all([git(cwd,1,"config","--get","remote.origin.url"),git(cwd,1,"symbolic-ref","--quiet","HEAD")]);
     return {...(remote ? {remote} : {}),...(branch ? {branch:branch.replace(/^refs\/heads\//,"")} : {})};
 }
 export const mergeTarget = async (cwd: string, base: string) =>
```

Test, in a temporary repository: a folder without a repository gives `{}`. A detached HEAD gives no branch. A damaged
`.git/config`, a missing folder and a missing Git throw `failed`, also in `hasBranch`.

### 2.7 `src/repository/adapters/git.ts` `origin`, `ancestor` (worktrees `git`, `repository`)

- Guess: every exit code except 0 means "no".
- Wrong: a repository that cannot be read has "no" address, or a commit is "not merged". It is refused or shown wrongly, but
  nothing is deleted.
- Proposal: accept only exit code 1 of `config --get`, `symbolic-ref --quiet` and `merge-base --is-ancestor` as "no". Throw
  the usual failure for every other code.

### 2.8 `src/terminal/adapters/owner-client.ts` `ownerStatus` (worktrees `acceptance2`, `messages`, `system`)

- Guess: `message.startsWith("Expected a private")` tells an unsafe folder from a damaged address.
- Wrong: another wording of that message makes CCC go on in a folder that other users can write to.
- Proposal: call `if (existsSync(directory)) assertPrivateDirectory(directory);` before the `try`. The `catch` then needs no text.

### 2.9 Smaller ones

| Where | Guess and result | Proposal |
|---|---|---|
| `web/accounts/panel.ts` (`panel-dashboard`) | Shows "로그인 필요" for a login that could not be read. | The list now has `unread:true`. Show "로그인을 읽지 못함" and no button to sign in. With `missingSources`, name those profiles and say that their folder is missing. Otherwise give the hint to unlock the Keychain. |
| `web/dashboard/widgets.ts` `usageOf` | Shows the state only if there are no numbers. After a sign-out the server answers "login" with the old windows, and the widget still shows only "70%". | Draw the meters and the state: `...meters,...(state !== "ready" \|\| !meters.length ? [h("p",{class:"ui-quiet"},quota.get(state) ?? "잔여량 미제공")] : [])`. |
| `web/sessions/create.ts` `drawAccounts` | Blocks every account that is not `ready` with "로그인 필요". | With `unread:true` show "로그인을 읽지 못함" as the reason. |
| `src/terminal/application/sessions.ts` (`messages`, `system`) | 20 seconds of silence mean a closed window. Only the right to type moves. | Keep it. The lease is given back when the window answers. |
| `src/server/adapters/session-folders.ts` (`messages`, `repository`) | A terminal of the user works in the first folder of the project. | Store the folder at the start, and show "unknown" without it. |
| `scripts/real-tests/account-panel.mjs` line 172 (`panel-dashboard`) | Not a guess: it expects a start without `origin:"user"`, which the server adds now. | Add `origin:"user"` to the expected value. All other steps passed with that change. |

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
