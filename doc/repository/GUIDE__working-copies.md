# Repositories and working copies

A project can mix folders of the user and repositories that CCC cloned. Paths are resolved from checkout IDs on every use, so a session on this computer and one in Docker name the same target.

| Kind | Where | Removed by CCC |
| --- | --- | --- |
| Folder of the user | Where the user keeps it | Never. Disconnecting only forgets it. |
| Managed original | `~/.ccc/repositories/<id>/<name>`, no files checked out, detached HEAD | Never |
| Working copy | Worktree beside its source, `<name>--<branch>` | After a check, when the user asks |

Records are in `~/.ccc/server/repositories/records.json`: repository IDs, and for each copy its base ref, base SHA, branch, owner and the identity of its folder.

## Preparing work

`context.services.repositories.prepare` takes a request ID and a list of repositories.

- `shared` uses the connected folder as it is. It takes no base or branch, because CCC never switches the branch of a shared folder.
- `fork` adds one worktree for the listed repository. The base can be a branch, a tag, a full ref or a commit. Without one, a folder starts at its current commit and a managed repository at the default branch of the remote.
- A managed original is fetched before a new fork. A folder of the user is never fetched, so its remote branches are as old as the last fetch.
- An existing branch that no worktree uses is continued if it contains the base.
- Uncommitted changes are not copied.

The plan with the pinned SHA is stored before Git runs. Repeating a request looks at the real Git state and continues from there, also in another process. If one repository fails, copies that the same call made are taken back. An outcome nobody can tell is `unconfirmed` and stays as it is.

The first clone runs under one lock per address, into a partial folder that is renamed when complete. Different addresses of one repository, such as SSH and HTTPS, count as the same one. A second project gets its own copy of the same original. Git allows a branch in one worktree only, so that copy uses `<default>-2` and follows the same remote branch.

## Refusals

| Code | Meaning |
| --- | --- |
| `base-missing`, `base-ambiguous` | Nothing, or several different commits, under this name. `details.candidates` lists them. |
| `branch-in-use` | Checked out in the folder of `details.path` |
| `branch-exists`, `branch-invalid`, `folder-in-way` | Choose another branch name or move the folder |
| `links-broken` | The folder and its Git registration name different paths. CCC reports it and changes nothing. |
| `login-required`, `host-unknown`, `remote-unreachable` | Git could not read the remote with the login of this computer |

## Removing a copy

Only copies in the records can be removed, and only if the folder is still the one CCC made. Refused while a session, a `ccc` command or a running container uses it, while it has changes, an unfinished Git operation or a lock, and while it has commits that no other branch contains. Submodules are checked the same way, because their commits disappear with the worktree. Files that Git ignores are listed before the user confirms. A branch that CCC created is deleted with the copy if it still points at the checked commit.

If the folder is already gone, only the CCC record is dropped. The Git registration and the branch stay until the user runs `git worktree prune`.

A program that is not a CCC session but has its working directory in the copy is not detected.

## Finishing without a merge request

`repositoryTarget` returns the folder that has the base branch, and adds a worktree for it only if none has it. The Git panel merges there. After that the commits exist in the base branch and the copy can be removed.

## Safety of Git calls

Hooks, prompts and remote helpers are off. Addresses must be https, http, ssh or file, without a login in them. Logins stay with the user's own Git and SSH setup. New worktrees do not run `post-checkout` hooks and do not fill submodules; the panel says when they are empty.

## Check

```sh
npx vitest run src/__tests__/repository-working-copies.test.ts
PW=<playwright-core> BIN=<chromium> node scripts/real-tests/repository-panel.mjs
```
