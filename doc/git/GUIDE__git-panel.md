# Git panel

The panel shows the real state of one connected folder and changes it only after a confirmation that still fits.
Server: `src/git`. Page: `web/git`. Design: [dashboard and Git](../architecture/DESIGN__dashboard-git.md).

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
| `gitTrust` | Allows the commands and connections in the configuration of this repository, by the `id` that `gitStatus` gave |
| `gitPointAdd`, `gitPointList`, `gitPointRemove` | Git state recorded at a moment of a conversation |

`src/git/domain/model.ts` has all types, also for the page. Requests that only read are marked with `reading`, so a failure
of theirs is never shown as something that may have happened.

## Two levels

CCC is for developers and for people who do not know Git. So the panel is called "변경" and has two levels (`Git.full`, kept for
the browser as `ccc-git-level`). A new user begins with the simple one.

| | Simple | All of Git |
| --- | --- | --- |
| Shows | The history first. Its first line opens the changes that are not saved yet, a commit opens its review | Also branches, staging, remotes, stashes, search, recovery |
| Words | No word of Git beside the history, except the button "Git 전체 보기" and the names of branches | Those of Git |
| "변경 저장" | Stages every listed file and commits, except submodules that only wait for `git submodule update` (`behind`). Never pushes | Commit of what is staged |
| "되돌리기" of a file | Puts it into a stash, so that "되돌린 변경 다시 가져오기" brings it back | Stash, chosen by the user |
| Conflict, unfinished operation | One sentence and the way to all of Git | Solved here |

- In the simple level the history only tells: no drag, no switching, and the menu of a commit only copies its ID.
- The button of the area "크게 보기" also leads to all of Git. Small again, the level stays until the user presses "간단히".
- Nothing is lost between the levels: message, undo steps and staged files are the same.
- What the simple level does must not leave anything staged that the user cannot see there. `CommitBox.takeBack` and `Stashes.takeBack` see to that.
- The button in the toolbar is hidden if no folder of the project is a Git repository (`count.ts`).
- A failure or a dialog that needs a decision still speaks of Git, in both levels.
- `scripts/real-tests/git-simple.cjs` checks the changes in the simple level, `git-review.mjs` the history and the review. The other page checks begin with all of Git (`page` in `web-support.cjs`).

## Review

The user looks at how the agent worked, chooses a commit and says what to change (`review.ts`).

- A click on the number of a line, or Enter, opens the field for a comment. In all of Git this works for files of a commit only,
  because there the numbers of the present changes choose lines for staging.
- Comments are collected by folder and stay while the user looks at other commits. They exist only in the page: `dirty()` asks before
  the panel is closed. What was typed for one line is kept when the user turns to another line.
- "수정 요청 보내기" sends all of them as one message (`messageSend`) to a session that can get messages now. The session beside the
  panel is offered first. CCC does not know which session made a commit, so the page does not claim it.
- It is a message, not input of the terminal. A session that is idle reads it with its next input, and the page says so.
- A lost answer keeps the comments and the ID of the message, so sending again does not deliver it twice.
- CCC itself never commits. Agents do, after each finished unit of their work, see [automatic commits](../agent/GUIDE__automatic-commits.md). The user can still save what is left.

## Parts of the page

`panel.ts` creates the parts, puts them in their places and tells them what is new. A part asks the others only through the
interface in `git.ts`. Controls, dialogs and notices come from `web/ui`, the text and kind of a failure from `web/app/errors.ts`
([rules](../ui/DESIGN__errors-and-parts.md)).

| What the user does | Files |
| --- | --- |
| Look at changes, stage, commit, put aside | `changes.ts`, `files.ts`, `commit.ts`, `stash.ts` |
| Read the history and bring something back | `history.ts`, `graph.ts`, `detail.ts`, `recovery.ts`, `points.ts` |
| Compare lines | `compare.ts`, `diff.ts` |
| Solve conflicts, continue or end an operation | `conflicts.ts`, `conflict.ts`, `operation.ts` |
| Work with branches and working copies | `branches.ts`, `branch-actions.ts`, `plugin-actions.ts` |
| Names beside a commit, and one branch dropped on another | `labels.ts`, `drag.ts` |
| Take the last action back | `undo.ts` |
| Fetch, pull, push | `remotes.ts` |
| Confirm a change, or run it at once | `sheet.ts`, `facts.ts`, `agreed.ts` |

`folder.ts` holds the state of the shown folder and sends every request about it. It drops late answers and says why nothing
can be changed (`blocked`). `list.ts` is the list of all of them: the list has the focus, the arrow keys, page keys, Home and
End move the line, Enter opens it, Shift+F10 opens its menu.

The changed files are in up to three parts, in the order of work: conflicts, not staged (new files too), staged. The last two are
always there while anything is changed. Each part can be closed, and the button beside 변경된 파일 shows the files below
their folders (`tree` in `files.ts`), which is kept for the browser. Files that are picked stay picked in a closed part, and the
button of the part names their number.

What only reads goes through `attempt(about, work)`. A failure is shown with 다시 시도, and only the next success of the same
reading, or closing what it was for, removes it. Branches, graph, list of moves and recorded points that could not be read
are read again with the next look at the state. The user hears of these repeats only once.
다시 시도 always repeats the latest reading of its kind.

What changes something goes through `App.change`, for the shown folder with `folder.change`. It goes on when the panel is
closed or shows another folder. The page then says how it ended (`told`), and the panel does not say it again. `folder.read`
takes only the names of requests that read. The words about a result that the user must know are in `says` of a sheet,
because the page needs them too. What follows from the result in the panel is in `done`.
An action of several requests, such as fetching all remotes or staging a mixed selection, is one change (`runAll`). Its
project and folder are taken once at the start, so what the user turns to meanwhile does not redirect the rest. Without a
shown folder nothing is sent, because the server would take the first one of the project.

`choices.ts` is the one owner of what is chosen now: the folder, the conversation, what is looked at or looked up in the
history, the drawn history, the file, and the message that is written. Every change gives a new identity, also when the same
thing is chosen again. A reading gets the choice that it is made for and asks `current()` before it shows anything. As soon as
that choice is over, its answer and its notice are both dropped. A new kind of choice calls `change`, and needs no flag.
A search, the lookup of a commit, a comparison and another parent are all choices in the history, so each ends the others.
Another tab or view, work on the changes, or a file of the shown commit ends what is still being read there and selects the
shown commit again.
`createReading` of `web/app/reading.ts` does not carry this: it knows its subject by value, so the same search or commit
chosen twice is no change for it, and it has no place for answers that open a menu or for pages of one history.

Hiding the panel cuts off every reading. `attempt` remembers those and repeats the ones that are still wanted with the next
look at the state, which then does not read the same thing a second time. This is no failure, so the history goes on saying
that it is being read.

A commit that is chosen outside the graph (`locate`) is selected at once. Its details and the history are read side by side,
and a failed history belongs to the folder and not to the lookup. The next reading of the history,
whatever caused it, finds its line or says that it is on no branch (`sought` in `graph.ts`). A commit without a line stays
selected until the user chooses something else. Opening one of its files does not end this, because the commit stays the same.

The place in the history has one owner, `list.ts`: the scroll position, the cursor, and the wish to see the cursor. Without a
height, for example behind another tab, the browser keeps no scroll position. The list then keeps it itself, and brings it
to the screen when it has a height again.

When the history is read again, it is drawn as soon as it arrives, whatever the user chose meanwhile, and the lines in view
stay in their place. There is one reading at a time. What asks for another one meanwhile gets one more reading after it.
`graph.ts` keeps the lines of the commits it has read. How far the list moves is the way of the commit chosen last, or of the
first line in view if none is chosen, from its line in the former history to its line in the new one. If one of the two is not
known, the list is not moved.

A key can lead to a line that is still being read (`going`). A new history does not end this. The last line then means the last
line of the new history, and any other line moves by as much as the list.

The cursor belongs to the commit chosen last. If its line in the drawn history is not known, `find` asks for it once, and the
page of the graph that has it answers as well. Until then there is no cursor (`lost`): arrow keys do nothing, because nobody
knows from where. A line that the user goes to before its commit was read is chosen when the commit is there (`going`).

A commit message belongs to one folder. Until the folder of a project is known, it belongs to that project, and it goes to the
folder that is shown first for it. It never goes to another project or to a folder that was chosen since then.

The graph keeps its first lane for the present commit. `work` of the first page is the line where that lane begins, so the
uncommitted changes above can be joined to it with a dashed line. Every stash is one line: the helper commits that Git makes for
it are left out (`withoutHelpers` in `history.ts` of the server). From 560 px on the names stand in a column of their own.

The button in the strip of tabs shows one side panel over the whole area (`dock.ts`). The arrangement is kept meanwhile and not
stored as a new one, and bringing another panel to the front ends it.

## Changes without a dialog

With `quick`, `ask` reads the same preview as the dialog and runs exactly that state if there is nothing to read: no refusal,
warning, confirmation, lost commit, expected conflict or lost file, and nothing else than the panel showed. Otherwise the dialog
opens. Commit, switch, a local branch for a remote one, Stash, Pop, Push to the branch that is followed, Pull without own commits
and taking back are quick. Merge, rebase, cherry-pick, revert and every deletion (except taking back a new branch) always open the dialog. A switch in a folder
that a session uses has a warning, so it is asked. Beside the commit button there is one that always opens the dialog.

The address of a push is asked about once for each repository and browser (`agreed.ts`). A session can change it, so the identity
from the preview is kept, and another address is asked about again. Hooks are allowed before any change, see below.

Taking back (`undo.ts`) is a request of its own that is looked at like any other. It is offered only while the branch and its
commit are where the action left them. A commit is taken back with `uncommit`: its content stays staged and its message comes back.
A deleted branch comes back at its commit, but without its settings, such as the branch it followed. A merge, rebase or push is not taken back here.

## Rules for changes

- `gitRun` reads the state again in turn. Any difference from the given `ids` answers `changed` with the names of the
  differences and a new preview. Nothing is written.
- A commit without hooks is made from a private copy of the index whose hash was compared, so what others stage from then
  on is not in it. With hooks it is made from the real index, as by Git itself, because Git names the index to every hook, and
  a hook that works in another repository would use the private one there. The tree of the finished commit is compared as
  well, and files that a hook or somebody else changed meanwhile are named. After a refusal by a hook its staging stays.
- A `.git` file that names a Git directory elsewhere needs the permission of the user, unless that one lies in the folder
  or names it in turn, as for a working copy and a submodule.
- A rebase onto the upstream leaves out what the remote has had and removed, as `git pull --rebase` does, and names it.
- Continue commits a resolved step itself if a line of its message begins like a comment, because Git would drop that line.
  If another program commits at the same moment, the branch goes back to the commit of that program. Which commit
  is the one of the panel is what Git itself answers to `git commit`, kept apart from the output of hooks. The content
  proves nothing, because everybody who commits the same index gets the same. If Git fails and HEAD has moved, the answer
  is `unconfirmed`. No message of a reflog is read for this.
- A submodule whose folder is at an older commit than the recorded one is `behind`, as after a Pull of somebody's update. Staging
  everything leaves it out, because that would undo the update. Its own button still stages it. A folder with a commit of its
  own, or one that was set back from the recorded commit on purpose, is not `behind`.
- A disk or setting without executable bits or links does not tell what a file is, so a resolved conflict keeps what one side has.
- Push goes to `branch.<name>.pushRemote` or `remote.pushDefault` if that names a remote (`pushRemote`). Pull stays with the followed one.
  An automation sends to `origin`, where the merge request is made, or without one to the followed or only remote.
- Fetch ends after 2 minutes without a word of Git, Push after 15. Neither has a limit while data flows. The question to the
  remote before a push waits 5 minutes, because it can lead to a sign-in in the browser. Without a person it waits one.
- `truncated` says that the list of changes ends at a limit (`src/git/domain/limits.ts`). `unlisted` counts changes whose name is not
  UTF-8. They stop no simple save, whose message names them. An untracked repository inside the folder is no change.
- The commit sheet reads the staged files from the index, not from the limited list. Each has an ID of its content. A
  file whose content changed is named with its present diff before the button works again.
- Switch, merge, rebase, continue, abort, skip, stash and stash apply are refused, with the names, when they would write
  over a file that Git has no copy of. Git itself protects new files, but replaces ignored ones such as `.env` without a
  word. It also deletes what took the place of a tracked file: any of them in a stash of the whole folder and in abort
  and skip of a rebase, those of the operation itself in abort and skip of a merge, cherry-pick or revert. The folder of
  a submodule stays through all of this, except for a file of the same name.
- With several commits in a cherry-pick or revert, abort is checked against the commit before the first one, and continue
  and skip against the commits that are still to come. A list that an older series left behind says nothing about a merge.
- Between two of these commits Git only has its list in `.git/sequencer`: after a commit by hand, or when the next commit
  could not begin because of a local edit. The panel then shows the series with `waiting` and its next commit, and the
  sheets name what follows. A plain `git cherry-pick --continue` leaves out the first commit of the list, applied or not,
  so the panel first looks whether it is in the branch: by the ID that `-x`, a revert or the panel's own note in
  `.git/sequencer/ccc-settled` names, or by the same author, time and change. If it is not, the panel applies it before the others.
  If the traces do not settle it (`unsure`), for example after a commit in a terminal, the panel says so. Continue then
  applies that commit, skip leaves it out, and the text names the command for the terminal.
  A series with options such as `-x` is not repeated here. The text names the commands. Signing and `--no-edit` are repeated.
- Git has many reasons not to begin the next commit: an edit, a hidden edit, the lock of another process, a merge without
  `-m`. The panel advises to leave a commit out only if applying it to HEAD in memory changes nothing (Git 2.40 or later),
  and otherwise shows Git's own words. A merge commit is not applied here, because the user has to choose its parent. The
  text names `git cherry-pick -m 1 <commit>` for the terminal. Skip always names the commit that it leaves out.
- Stash works between two commits of a series, because a local edit is often what is in the way. After any commit since
  the last stop, abort only drops the rest of the list, because Git then leaves HEAD where it is.
- While there are conflicts, the status is read without the search for renames. Git would take a deleted file for the
  source of a similar file with a conflict, and list the deletion nowhere.
- Switch, continue, abort and skip never enter a submodule, also if the user has set `submodule.recurse`. Git would reset
  uncommitted files in there, which the panel does not show. The submodule then stays at its commit and is listed as changed.
- One side of a conflict in a submodule sets only the recorded commit. Its folder stays as it is.
- One side of a conflict is not written where a folder took the place of the file, or a file the place of its folder.
- Edits hidden with assume-unchanged are lost when Git refuses a merge, stashes the whole folder, or aborts or skips in a
  rebase. The merge and stash are refused with the names, abort and skip need an extra confirmation.
- A stash is applied completely or not at all: any file in the place of one of its new files stops it, also a committed one.
- After a failure the state is read again before the answer says that files are unchanged. Otherwise it names those that differ.
- Single lines are applied with a patch made here from the bytes of the current diff. The diff is identified by the
  object IDs of both sides. Binary files, links, submodules and renames are staged as a whole.
- A push names the commit it expects on the remote. After a broken connection the remote is read. If it cannot be read,
  the answer is `unconfirmed` and nothing is sent again. Also after a refusal the panel calls the remote unchanged only
  if the remote itself just said so.
- Merge, rebase and conflicts are always read from the repository. No copy is kept in the server or the page.
- Index work waits per folder. Work on branches and worktrees takes `withRepositoryLock`, which `src/repository` uses
  too. Git's own locks and expected values protect against programs outside CCC. A fetch or push waits only for others
  of its kind, so a dead network holds up nothing. A fetch that prints nothing for two minutes is stopped.
- Git goes on when the server ends. Its process is noted next to the lock, and the lock counts as held until it has
  ended. Until then the panel shows that Git is running and offers no change of that folder.
- After a lost answer nothing is sent again. The panel reads the state, and if HEAD is the commit that was asked for, it
  says so and clears the message.
- A diff on the screen counts as seen: staging refers to it, also if the list is still older.
- Abort and skip list every file that goes back, and ask again when one changed. A worktree with changes, sessions,
  containers, a lock, edits hidden with skip-worktree or assume-unchanged, changed files in a submodule, or commits that no branch
  or tag holds is not removed. Neither is one with another working copy, project folder or repository with own work inside.
  Sessions of a connected worktree are found by the identity of its folder, also after `git worktree move` without a new
  connection, and also if they were started from a folder around it or have it as a further folder. If one of the folders
  that a running session was started with cannot be found any more, every removal names that session and asks, because it
  may work there. A connection whose folder is neither at its path nor in another worktree stays in the project when the
  worktree now at that path is removed: CCC cannot tell whether that folder still exists. The result says so.
  If the user connects another folder in its place while Git deletes the worktree, that connection stays, and one that
  the user has ended by then is no error.
  Ignored files and a missing folder need an extra confirmation, and a new ignored file asks again.
- Commits of a submodule disappear with the copy, also with the registration of a missing folder. The sheet names every
  one that would be lost, whoever made it, and removes the copy only after the user agreed to exactly this list. A commit
  is not lost if a remote branch has it, or the same submodule in the repository or in another copy. Positions in a
  reflog count as commits that can be lost. Their messages are never read for a decision. If Git cannot read one of these
  places, nobody knows what would be lost, and the copy stays (`not-readable`). It also stays while the repository or
  another copy reads objects from it (`objects/info/alternates`), or a folder outside is a worktree of a repository in it
  (`used-elsewhere`, with the folders). Such a worktree inside the copy would go with it and refuses it as `nested`. An ignored clone also names what only its tags or its
  reflog hold, but its branches, stash and HEAD have to be saved first.
- A new copy gets the folder where `ccc @branch` looks for it, or the next free one. If the copy cannot be made, its new branch
  goes again, unless it has moved since.
- The place, inspection, objections and removal of a working copy are those of
  [repositories](../repository/GUIDE__working-copies.md) (`src/repository/application/working-copies.ts`). The panel adds
  only its words and confirmations. The copy of a submodule or bare repository is therefore not placed in a Git directory.
- A branch that a rebase or bisect in any working copy still needs is not deleted.
- A stash of chosen files takes whole files. It is refused while other files are staged, because Git would store those
  too. Applying brings the staged part back as staged where that fits, and says so where it does not.
- Reading takes no locks, refreshes no index and writes no objects. A merge forecast uses a temporary object folder.
- Commands in the settings of a repository follow one rule, see below.
- A branch can be another name of a second one (`git symbolic-ref`). The list shows both names. Deleting it removes only
  the name. When the real branch is deleted, its other names do not count as places that keep its commits.
- Hooks that the user has allowed, signing and credential helpers of the user run. Their output goes to the page only, without logins in addresses.

## Commands, hooks and connections of a repository

Anything that can write in a repository, for example a session in a container, can name programs in its settings. Such a
command runs on this computer only after the user allowed exactly this command (`gitTrust`, kept for the `.git` directory itself and not for its path). A preview
is no exception. The same command in the user's own global settings needs no question. Settings that change where or how Git
connects follow the same rule, because Git on this computer would send the user's login there.

- What counts: content filters, merge drivers, `core.hooksPath`, `core.sshCommand`, `core.askPass`, `core.gitProxy`,
  credential helpers, signature programs, `uploadpack` and `receivepack` of a remote, external diffs, hooks in the settings,
  extensions of LFS, its transfer programs with their arguments, and some more (`src/git/adapters/settings.ts`). Also those in included files, in the settings of one
  working copy and in every submodule that is present, because Git looks into them during a commit. The name of the
  submodule stands before its command.
- What counts as a connection: every setting of `http` except those for speed, size and protocol version (so also ones of a
  later Git), `url.*.insteadOf` and `pushInsteadOf`, `credential.*`, proxies and LFS addresses of a remote, `lfs.url`,
  `protocol.*.allow`, `ssh.variant`, bundle addresses and `transfer.credentialsInUrl`.
- Hooks are files and not settings, but they follow the same rule (`src/git/adapters/hooks.ts`). A hook is allowed by its
  whole content, once: the same content runs without a question from then on, and another content is asked about again. The
  question shows the text of a hook in the repository and the path of any other one. Hooks in a folder that the user's own
  settings name, outside of the repository, need no question. The files next to a hook are asked about in the same way, and
  so are those one folder above for Husky (`.husky/_`). Other files of the project that a hook starts are not part of the
  answer, and the question says so. Files behind a link to a folder count as well. More than 500 files are too many to look at.
- What only one request needs is asked when it is previewed (`Preview.untrusted`, answered by `gitTrust` with that request): links
  that lead out of the Git directory, `exec` lines of a stopped rebase, and what a repository on this computer runs when it
  receives a push.
- The question shows no login. Logins in addresses, values of headers and secrets are replaced by `•••`. A change of a hidden
  part is asked about again.
- Until then the panel only reads, without these settings, and nothing is written, fetched or pushed.
- Never used, allowed or not: a program in `core.fsmonitor` and an address of the form `ext::<command>`.
- Settings can count for one folder or branch only (`includeIf`). So a new working copy is made without files first, and
  its own settings are checked. If they name a command that is not allowed, the files are written without it and without
  hooks, the answer names it, and the new copy asks when it is opened. Files then lack the work of such a filter.
  Otherwise the empty copy is replaced by a plain `git worktree add`, so `post-checkout` runs exactly as in a terminal. In
  particular it gets no `GIT_DIR`, with which its Git commands for another repository would change the new copy. If the hook
  moved the copy to another branch or commit, the answer says where it is.
- Reading and changing use a copy of the settings from the moment of the check, so a command that is added later has no effect.
  A change gets a private folder of its own in `~/.ccc/server/git-changes` (`frozen.ts`), which Git takes for the shared Git
  directory: the allowed settings and the allowed content of the hooks are in there, everything else leads to the real
  directory. `core.worktree` is left out, so Git writes in the folder that the panel shows. A hook runs at its real place, among the real
  files and with the variables that Git itself gives (`hook-start.ts`). CCC never moves or deletes a file for it. The text of a shell
  script comes from the private folder, with the real path as `$0`. Any other hook, and every file next to a hook, is the real one and is
  compared with the allowed content right before the start. If one has changed or is new, a hook that can stop Git stops it, and the next
  try asks about the new content. One that runs after Git has changed something is left out, and the answer names it. Filters,
  merge drivers, credential helpers and signature programs get no variables that lead to the private folders, so they can work in
  another repository. Only Git LFS keeps them, because it reads settings that name programs. Edits inside of submodules are not looked for, because Git would start itself
  there with other settings. Automatic cleanup of Git does not start after a change of the panel. The next start of CCC removes the folders of
  a process that was killed, once its Git has ended too. Fetch and push do not enter submodules.
- A stopped rebase, `am`, cherry-pick or revert goes on from a copy of its state that was looked at (`stopped.ts`), and what Git
  has written is put into the real place afterwards, also by a later start of CCC. That start first checks that HEAD and the state
  folders are as Git left them. If somebody has worked there since, they win: the result is kept beside (`ccc-git-kept-…`), the
  panel shows it with its commit, and it can become a branch or be forgotten. If its options name a way to merge that Git
  does not bring itself, or options for patches that Git does not write there, the panel can only abort it and names the terminal.
- A repository on this computer that receives a push follows the same rules, also if the push updates its files
  (`receive.denyCurrentBranch=updateInstead`): a hook of CCC does there what Git would do, with the settings that were looked at.
- Before every change CCC looks for links in the Git directory that lead out of it, and for pipes (`links.ts`). Git would write
  through them. A link is asked about once, for exactly this link and this place, and what is behind it follows the same rule.
  So a repository of `git-new-workdir` or `repo`, or `objects` on another disk, works after one answer. A pipe is refused. `hooks`
  and `info` may lead elsewhere, because Git only reads them. A `.git` folder that names another one in `commondir` is not opened.
- Only a command that writes settings gets the real file. It starts no program.

What still runs without this question when the user stages, commits, switches, merges, rebases, fetches or pushes, also in
Docker projects:

- Filters, helpers, signing and SSH commands of the user's own settings. Files such as `.gitattributes` choose which of these
  filters a file uses, and some of them, for example a linter in a hook, read files of the repository.
- **The address of a remote** (`remote.*.url` and `pushurl`). The push sheet shows it, Fetch does not. Git asks the credential
  helper only for the login of that host. A helper that answers for every host gives its login to any address, so limit it to
  one host (`credential.https://<host>.helper`). A `.lfsconfig` in the files can name an LFS server in the same way.

## One way to run Git

`src/git/adapters/process.ts` is the only place that starts Git for this panel, the repositories, the installation of
plugins and the integrations. `src/git/adapters/host-git.ts` does the same for `ccc` in a terminal, which waits for each answer. It removes variables of a calling Git, ends the whole process group, limits time and output,
hides logins in addresses, and gives every reading command its safe options: no file watcher, no signature program, no
external diff, no look into submodules. The callers add their options and their kind of error.

`src/git/adapters/reading.ts` holds the questions that this panel and the repositories both ask: the index, edits hidden from
Git, other names of a branch, and the list of worktrees. Each side asks in its own way, and the answer is judged once.

Left as they are, on purpose:

- Two readers of `git status`. The panel lists files and leaves out what it cannot name. A removal counts everything, also
  whole folders and names that are not UTF-8, because it must not miss anything.
- The commit of the panel is the one that Git answers. A mark given in advance does not help: hooks inherit the environment
  (`GIT_REFLOG_ACTION`), so their own commits would carry it too, a trailer changes the message of the user, and making the
  commit without `git commit` leaves out hooks and signing.
- Steps of a series are compared by their change only for what other programs did. The panel notes its own in
  `ccc-settled`. Git keeps no such record, so "cannot tell" stays an answer.
- The words of a refusal exist in both panels, because the panels speak of different buttons. The codes are the same.

## Limits

1,000 changed files per kind in the list, 1 MiB or 20,000 lines per diff, 300,000 commits in the graph (search covers all), 90,000 characters
in the conflict editor. File names that are not UTF-8 are counted as not shown.

## Checks

```sh
npx vitest run src/__tests__/git-staging.test.ts src/__tests__/git-direct.test.ts src/__tests__/web-git-hands.test.ts src/__tests__/git-history.test.ts src/__tests__/git-remote.test.ts src/__tests__/git-safety.test.ts src/__tests__/git-protection.test.ts src/__tests__/git-commands.test.ts src/__tests__/git-working-copies.test.ts src/__tests__/git-panel.test.ts src/__tests__/git-choices.test.ts src/__tests__/git-list.test.ts src/__tests__/git-answers.test.ts src/__tests__/git-index-lock.test.ts src/__tests__/git-frozen.test.ts src/__tests__/host-git.test.ts
PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-panel.mjs [folder for pictures]
PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-page.cjs [folder for pictures]
PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-direct.cjs [folder for pictures]
PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-trust.cjs [folder for pictures]
PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-copies.cjs [folder for pictures]
PW=<playwright-core> BIN=<chromium> node scripts/real-tests/git-faults.cjs [part of a name]
```

The first uses real Git and a stand-in for the session list. The second uses a built server and real Chromium. Only the
page around the panel is a stand-in. The third uses the real page, with the panel at 400 px beside a shell and as a wide tab.
The fourth works with the mouse alone: double clicks, dragging, one click for what needs no question, and taking back.
The fifth checks in the real page that commands are asked about and that work in and around a copy is kept.
The sixth checks hooks of new copies and the reasons that both panels give for keeping a copy.
The seventh lets reads fail or answer late in the real page, and checks what the user typed, double clicks and a cancelled fetch.
Styles are in `web/git/panel.css`. The names starting with `git-` belong to this panel, and the colors of the graph and the
diff are in `web/app/work-tokens.css`. (`g-` is taken by the dashboard, whose styles apply to the whole page.)
