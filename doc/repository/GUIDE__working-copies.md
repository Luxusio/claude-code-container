# Repositories and working copies

A project can mix folders of the user and repositories that CCC cloned. Paths are resolved from checkout IDs on every use, so a session on this computer and one in Docker name the same target.

| Kind | Where | Removed by CCC |
| --- | --- | --- |
| Folder of the user | Where the user keeps it | Never. Disconnecting only forgets it. |
| Managed original | `~/.ccc/repositories/<id>/<name>`, no files checked out, detached HEAD | Never |
| Working copy | Worktree beside its source, `<name>--<branch>`. For a bare, submodule or nested repository under `~/.ccc/repositories/worktrees-<id>`, so it never shows up as new files of an outer repository | After a check, when the user asks |

Records are in `~/.ccc/server/repositories/records.json`: repository IDs, and for each copy its base ref, base SHA, branch, owner and the identity of its folder.

## Preparing work

`context.services.repositories.prepare` takes a request ID and a list of repositories.

- `shared` uses the connected folder as it is. It takes no base or branch, because CCC never switches the branch of a shared folder. For a managed repository it is only the copy made for sharing, never the fork of another task or a worktree that the user connected. If the shared copy of a managed repository is gone, a new one is made, and if the folder of a user is not connected, the answer is `no-shared`.
- `fork` adds one worktree for the listed repository. The base can be a branch, a tag, a full ref or a commit. Without one, a folder starts at its current commit and a managed repository at the default branch of the remote.
- A managed original is fetched before a new fork, and its default branch is read again. If the remote does not answer, the refusal names the last known commit in `details.known`. The panel offers to start from it (`offline`). A caller that nobody watches gets the refusal.
- `git-failed` carries the answer of Git in `details.reason`. The page shows it, because only Git knows the cause.
- The base of a managed repository is the remote branch. If this project has local commits on that branch that the remote lacks, for example after a local merge, the answer is `base-ambiguous` with both. A branch that exists only locally is used under its full name, `refs/heads/<name>`.
- A folder of the user is never fetched, so its remote branches are as old as the last fetch.
- An existing branch that no worktree uses is continued if it contains the base.
- Uncommitted changes are not copied.

The plan with the pinned SHA is stored before Git runs. Repeating a request looks at the real Git state and continues from there, also in another process. The project shows the copies when all of them are complete. If one repository fails, copies that the same call made are taken back, unless they hold new or edited files. Those stay, are named in `details.left` and are listed as interrupted. An outcome nobody can tell is `unconfirmed` and stays as it is. Continuing an interrupted copy never overwrites an edited file: the refusal `files-changed` names it.

The first clone runs under one lock per address, into a partial folder that is renamed when complete. The SSH and HTTPS addresses of a repository on github.com, gitlab.com and bitbucket.org count as the same one. On every other host each protocol, port, SSH account and path form is a repository of its own, because nothing proves that they lead to the same place. Use one address form for a self-hosted server to keep one original. A second project gets its own copy of the same original. Git allows a branch in one worktree only, so that copy uses `<default>-2` and follows the same remote branch.

## Refusals

| Code | Meaning |
| --- | --- |
| `base-missing`, `base-ambiguous` | Nothing, or several different commits, under this name. `details.candidates` lists what can be chosen. |
| `default-missing` | The remote names no default branch |
| `folder-missing` | The connected folder is gone. Connect its new place or remove the copy. |
| `folder-away` | The drive of the folder does not answer. Nothing is removed or forgotten until it does. |
| `files-changed` | An interrupted copy has files that are not as in its start commit. Move or delete them, then continue. |
| `last-folder` | The copy is the only folder of the project. Connect another folder first. |
| `filter-local` | Files need a Git filter that only the settings of the repository define and that the user has not allowed |
| `branch-in-use` | Checked out in the folder of `details.path` |
| `branch-exists`, `branch-invalid`, `folder-in-way` | Choose another branch name or move the folder |
| `links-broken` | The folder and its Git registration name different paths. CCC reports it and changes nothing. |
| `login-required`, `host-unknown`, `remote-unreachable` | Git could not read the remote with the login of this computer |

## Removing a copy

Only copies in the records can be removed, and only if the folder is still the one CCC made. Refused while a session, a `ccc` command or a running container uses it, while it has changes, an unfinished Git operation or a lock, and while it has commits that no other branch or tag contains. Another name of its own branch (`git symbolic-ref`) does not count. Commits on a branch that stays are not lost, so a folder made only for a merge can always be removed. Submodules are checked the same way, also after `git submodule deinit`, because their commits disappear with the worktree, and files in the folder of a submodule that was never filled count as changes, although Git does not report them. For a submodule and a nested clone, remote branches count as another place, and for a submodule also the objects of the same submodule in the repository and in its other worktrees (`<common>/modules/<name>`, `<common>/worktrees/*/modules/<name>`). Every other commit of a submodule would be lost: `tags` names all of them, whoever made them, `contents` covers them, and the user has to confirm. Refs, the stash and the commit IDs in reflogs lead to them. The messages in a reflog decide nothing. If Git cannot read one of these places, that is `not-readable` and nothing is removed. A repository or submodule that stays but reads objects from the copy (`objects/info/alternates`, for example after `--reference`) refuses the removal as `used-elsewhere`: it would break, and it does not have these commits itself. `users` names it. In a nested clone only commits that a tag or the reflog holds alone are named like this. Its branches, stash and HEAD refuse the removal. A further worktree of a submodule or clone refuses it in the same way, since it would stop working, or as `nested` if it is inside the copy. Edits of files marked `skip-worktree` or `assume-unchanged` count as changes. So does such a file that CCC cannot compare: its name is not UTF-8 and something on disk reads like it, or its folder may not be read. Worktrees, folders of any CCC project and repositories with work of their own below the copy refuse it as `nested`, and their sessions count as well. A session counts wherever it was started from: in the copy, in a connected folder below it, from a folder around it, or through the connection of the copy. This is also so after the folder was moved and not connected again: the project keeps the identity of each connected folder (device, inode, time of creation), and `located` in `src/project` compares it with the copy, with every worktree of the repository and with the same place below them. Each session keeps the identity of the folder that it was started in (`startFolder`) and of each further folder (`otherFolders`) as well, so CCC finds them in the same places, whatever became of their connections. The path plays no part, so another folder at the old path does not count as the moved one. If one of these folders cannot be found (deleted, moved to another place, made again, renamed, or not recorded by an earlier version), nobody knows where the session works. It then counts where its project has that folder, and every other removal names it with its project and asks (`unlocated`, also covered by `contents`). CCC asks for sessions of every project, because a folder may have left any of them: a needless question costs less than a deleted folder. The question ends with the session. `ccc` commands and containers are named by the path that the folder had when they started. A connection therefore keeps the earlier paths of its folder (`earlier` in `src/project`), also after the new place was connected, and CCC asks for all of them, `beforeRemove` too. If another folder is at an earlier path now, its `ccc` command or container counts as well, because the name does not tell them apart. The record of a copy keeps the earlier paths of the copy as well, also when its connection ends. For another folder the paths go when the connection ends or leads to another folder. CCC then no longer finds a `ccc` command that was started under one of them, and it never knew the paths of a folder that was not connected. A container that the page prepared is found in both cases, because its record holds the identity of the folder. Files that Git ignores are listed before the user confirms. `repositoryInspect` answers `contents`, which changes with any of their names, and `repositoryClean` has to send it back. A different one answers `changed` and deletes nothing.

The Git panel uses the same service for the place, the inspection, the objections and the removal (`src/repository/application/working-copies.ts`), so both panels protect a folder in the same way. For a connected folder below the copy both say how to release it (`release`): a project whose folders are all in or below the copy needs another folder first, because its last one cannot be disconnected, and an archived project has to be restored for that.

A start and a removal of the same copy exclude each other. Both panels remove inside `vacate`: it first closes the folder and everything below it to new sessions (`holdFolder` in `src/server/composition/sessions.ts`, refused as `in-use`, also while a session is starting there), then CCC looks at everything once more, and only then Git runs. A session, folder, worktree or ignored file that came after the user's look refuses the removal. Folders count, not only connections: a session of the main folder that was started in a subfolder keeps a worktree there. Git goes on deleting when the server ends, so the running Git is recorded with the folder it deletes (`src/git/adapters/lock.ts`), and the next server refuses starts there until that Git has ended. This holds for both panels, delegated work and automations. A `ccc` command that starts in a terminal after the last look is not kept out.

`remove` takes nothing but the answer of `clear`, which compares that second look with what the user agreed to. A branch needs a permission of its own, which only `checkBranch` gives: the branch still points at the commit that was checked with the copy, no other folder uses it, and another branch, remote branch or tag has its commits. Removing the folder can take minutes, so `remove` asks for this permission once more before it deletes the branch. A failed preparation is taken back by the `maker` that made its branch and folder, so it cannot name anything else. Sessions whose folder cannot be found do not prevent that, and nobody is asked about them: a folder in the new copy where a session began is still there and found, or its loss shows as a change, or it held no work.

The user can change the project while Git deletes a folder. Both panels end the connection afterwards with `projects.release`, which compares and disconnects in one step: only if the connection still leads to the folder that was deleted. A connection that leads to another folder by then stays. So does the last one of a project, with a missing folder, because a project keeps at least one.

A removal that breaks off stays in the state `removing`, unless Git left the copy whole. It does not matter which panel began it. The Git panel removes only the folder, so after a complete removal there the branch stays. If it broke off and the repositories panel finishes it, the branch goes too, if `checkBranch` still permits it. Repeating the removal accepts missing files, but still refuses new or changed ones. If Git's links are already gone, nothing can compare the rest with the commit, so the answer is `remains`: the user deletes the folder, and the next removal drops the registration, the branch and the connection.

`repositoryInspect` answers `branchEnd`, and the panel says it before and after:

- `deleted`: the branch goes with the copy.
- `kept`: it stays.
- `unknown`: Git cannot answer, for example because the repository or one of its refs is damaged. CCC leaves the branch alone, and a copy whose folder is gone can still be dropped from the list. An answer that was lost also says `unknown`.
- Nothing, if there is no such branch.

`repositoryClean` takes back what the user was told as `deletesBranch`: if that was `false` and the branch would go now, it answers `changed`.

An interrupted copy can be removed without completing it. Its files are compared one by one with its commit, so nothing new, edited or staged in it is lost. While CCC or Git still prepares it, the answer is `unfinished`.

A moved copy that is connected again, with the panel or as a new folder, stays a copy at its new place if it is the same folder or has the same Git registration. This also holds if it was disconnected before. Sessions of `ccc` in a terminal and containers keep the name of the path where they began, so its earlier paths are asked too before it is deleted. A connected folder inside goes along with the copy, while its connection keeps the earlier path until the user connects it again. CCC finds it by its directory. If that is found nowhere, because it was renamed too or copied to another disk, it counts as part of the copy as long as its project has it at an earlier path of the copy, and its sessions and containers count as before. A copy whose folder was restored at the same path has to be connected again too. Its Git registration then tells that it is still the copy. Any other folder, also one at the earlier path, is treated as one of the user, and the record of the lost copy is kept apart. A branch that CCC created is deleted with the copy if it is checked out there and still points at the checked commit. With a detached HEAD or another branch it stays.

If the folder is already gone and no removal had begun, only the CCC record is dropped. The Git registration and the branch stay until the user runs `git worktree prune`. If a removal had begun, but Git cannot say what is registered, the same happens and `branchEnd` is `unknown`.

Taking a copy off the list never depends on Git. Only deleting files and branches does. `repositoryForget` drops the record of a copy, asks nothing outside and deletes nothing: the folder, its registration and its branch stay. The panel offers it for every copy that is not connected, for example if its repository is damaged, another folder is in its place or the user wants to keep it. A copy that CCC prepares right now answers `unfinished`. One whose removal still runs answers `busy`, whichever panel began it and also if its Git outlived the server: without the record nobody could finish a removal that breaks off. The answer `left` says what is there afterwards: `folder`, the `rest` of a removal that broke off, or `nothing`.

A program that is not a CCC session but has its working directory in the copy is not detected.

## Finishing without a merge request

`repositoryTarget` returns the folder that has the base branch. If none has it, the refusal `target-folder` names the place, and `create` adds a worktree there without contacting the remote. The panel asks first, because Git then keeps the user from switching to that branch in another folder until the new one is removed. The Git panel merges there. After that the commits exist in the base branch and the copy can be removed.

## Safety of Git calls

Hooks, prompts and remote helpers are off. Addresses must be https, http, ssh or file, without a login in them. Logins stay with the user's own Git and SSH setup. A managed original is always fetched from the address that CCC recorded. Git files are read without waiting, so a pipe in their place cannot stop the server. New worktrees do not run `post-checkout` hooks and do not fill submodules; the panel says when they are empty. As with `git worktree add`, they take over the sparse checkout of the main folder and the settings made there with `git config --worktree`, and `worktree.useRelativePaths` counts.

A session in a container can write the settings of a repository, and Git runs hooks, filters and other programs that they name. So Git gets a private copy of the harmless settings whenever it reads files, contacts a remote or changes branches and worktrees. The lists behind `core.excludesFile` and `core.attributesFile` are copied too. The real settings are only used for questions that run nothing, and for the entries of a branch in them. SSH commands and login helpers come from the user's own Git settings, and so do filters. A filter that only the repository defines is used if the user allowed it in the [Git panel](../git/GUIDE__git-panel.md#commands-and-connections-of-a-repository).

Git itself is started by `src/git/adapters/process.ts`, as everywhere in CCC. `src/repository/adapters/safe-git.ts` adds the private settings. The Git panel makes its copy with the same functions (`src/git/adapters/settings.ts`), but keeps every setting that names no command, because it shows and pushes with the settings of the user. Another module that reads a folder can use it like this:

```ts
const link = linked(cwd); // {directory, common}
await withPrivateSettings(link, cwd, async ({env}) => {
    // `env` holds GIT_DIR, GIT_COMMON_DIR and GIT_WORK_TREE. Add it last, after other GIT_ variables are removed.
    await Promise.all([read(cwd, ["status", "--porcelain=v2"], {env}), read(cwd, ["diff"], {env})]);
});
```

- The copy is removed after `work`, and that of a killed process at the next start of CCC.
- One call can cover all questions of a request. It costs one short Git process.
- Git takes the place of the settings for the main folder. So `rev-parse --git-common-dir`, the first path of `worktree list`, `%(worktreepath)` in `for-each-ref` and `branch`, and refusals such as "already used by worktree at" name a temporary folder inside. Take the shared directory from `linked`, and ask for the paths in a call of its own outside. `worktree list --porcelain` and `for-each-ref --format='%(refname) %(worktreepath)'` run no program.
- Git follows these variables into no other folder. A submodule needs a call of its own, and `--ignore-submodules=dirty` keeps Git from looking inside with the settings found there.
- Settings changed meanwhile count from the next call. `git config` has to run outside.
- Failures are `RepositoryError` with a code.

On Windows without the right to make file links, a branch that Git has packed stays when its copy is removed.

## Check

```sh
npx vitest run src/__tests__/repository-working-copies.test.ts src/__tests__/repository-safety.test.ts src/__tests__/repository-removal.test.ts
PW=<playwright-core> BIN=<chromium> node scripts/real-tests/repository-panel.mjs
PW=<playwright-core> BIN=<chromium> node scripts/real-tests/repository-removal.mjs
```
