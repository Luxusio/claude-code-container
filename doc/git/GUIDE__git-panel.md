# Git panel

The panel shows the real state of one connected folder and changes it only after a confirmation that still fits.
Server: `src/git`. Page: `web/git/panel.ts`. Design: [dashboard and Git](../architecture/DESIGN__dashboard-git.md).

## Requests

| Request | Purpose |
| --- | --- |
| `gitRepositories` | Folders of a project with branch, changes, unfinished work and sessions |
| `gitStatus` | State of one folder. With `known`, an unchanged state answers `{unchanged:true}` |
| `gitDiff`, `gitConflict` | One changed file. `id` comes from `gitStatus` |
| `gitGraph`, `gitSearch`, `gitCommitDetail`, `gitCompare`, `gitCommitDiff`, `gitReferences`, `gitReflog` | History |
| `gitPreview` | What a change would do. Answers `ids`, facts, warnings, and why it is blocked or needs an extra confirmation |
| `gitRun` | The change itself, with `requestId` and the `ids` that the user saw |
| `gitLost` | Ends of history that nothing leads to: deleted branches, commits of removed working copies, deleted stashes. Reads the whole repository, so only on request |
| `gitCancel` | Stops a running fetch by its `requestId` |
| `gitTrust` | Allows the commands in the configuration of this repository, by the `id` that `gitStatus` gave |
| `gitPointAdd`, `gitPointList`, `gitPointRemove` | Git state recorded at a moment of a conversation |

`src/git/domain/model.ts` has all types, also for the page.

## Rules for changes

- `gitRun` reads the state again in turn. Any difference from the given `ids` answers `changed` with the names of the
  differences and a new preview. Nothing is written.
- A commit is made from a private copy of the index whose hash was compared. What others stage from then on, even during
  a hook, is not in it. The tree of the finished commit is compared as well, and files changed by a hook are named.
  If another program commits at the same moment, the branch goes back to the commit of that program. The commit is found
  by a mark in the reflog.
- The commit sheet reads the staged files from the index, not from the limited list. Each has an ID of its content. A
  file whose content changed is named with its present diff before the button works again.
- Switch, merge, rebase, abort and stash apply are refused when they would write over a file that Git has no copy of.
  Git itself protects new files, but replaces ignored ones such as `.env` without a word.
- After a failure the state is read again before the answer says that files are unchanged.
- Single lines are applied with a patch made here from the bytes of the current diff. The diff is identified by the
  object IDs of both sides. Binary files, links, submodules and renames are staged as a whole.
- A push names the commit it expects on the remote. After a broken connection the remote is read. If it cannot be read,
  the answer is `unconfirmed` and nothing is sent again.
- Merge, rebase and conflicts are always read from the repository. No copy is kept in the server or the page.
- Index work waits per folder. Work on branches and worktrees takes `withRepositoryLock`, which `src/repository` uses
  too. Git's own locks and expected values protect against programs outside CCC. A fetch or push waits only for others
  of its kind, so a dead network holds up nothing. A fetch that prints nothing for two minutes is stopped.
- Git goes on when the server ends. Its process is noted next to the lock, and the lock counts as held until it has
  ended. Until then the panel shows that Git is running and offers no change of that folder.
- Abort and skip list every file that goes back, and ask again when one changed. A worktree with changes, sessions,
  containers, a lock, or commits on no branch is not removed, also if its folder is missing. Ignored files, edits hidden
  with skip-worktree or assume-unchanged, and a missing folder need an extra confirmation.
- A branch that a rebase or bisect in any working copy still needs is not deleted.
- A stash of chosen files takes whole files. It is refused while other files are staged, because Git would store those
  too. Applying brings the staged part back as staged where that fits, and says so where it does not.
- Reading takes no locks, refreshes no index and writes no objects. A merge forecast uses a temporary object folder.
- Content filters and merge drivers from the repository's own configuration run only after the user allowed exactly
  these commands. Git would run them even for a status, and a container can write that configuration. Until then reading
  goes without them and nothing is written. A filter that is added between this check and the next Git command is not
  caught. Hooks and other settings, such as an SSH command, run on this computer when the user commits, fetches or
  pushes, also in Docker projects. The commit sheet names the hooks.
- Hooks, signing and credential helpers of the user run. Their output goes to the page only, without logins in addresses.

## Limits

1,000 changed files per kind in the list, 1 MiB or 20,000 lines per diff, 300,000 commits in the graph (search covers all), 90,000 characters
in the conflict editor. File names that are not UTF-8 are counted as not shown.

## Checks

```sh
npx vitest run src/__tests__/git-staging.test.ts src/__tests__/git-history.test.ts src/__tests__/git-remote.test.ts src/__tests__/git-safety.test.ts
PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-panel.mjs [folder for pictures]
```

The first uses real Git and a stand-in for the session list. The second uses a built server and real Chromium. Only the
page around the panel is a stand-in.
