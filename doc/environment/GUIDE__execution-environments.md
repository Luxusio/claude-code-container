# Execution environments

Code: `src/environment`, `web/environments`. Real checks: `scripts/real-tests/environment-container.mjs` (Docker), `environment-page.cjs` (the panel in the merged page) and `environment-panel.cjs` (the panel alone, all its states).

## What exists

| Environment | Isolation |
| --- | --- |
| Docker | One CCC container per project folder and profile. The project folder is attached after every start, see [Folders](#folders). Mounted are the profile, `~/.ssh` (read-only), the SSH agent, the Git identity, and with write access the login folders of all supported tools, also those outside of the profile. The network is open. |
| Local | None. Sessions have the rights, files and logins of the user. |

`environmentList` returns a list with a `source`. It holds the two built-in ones. An environment of a plugin is not in it and is given as `<plugin>/<id>` when a session starts. The choice is a global default plus an optional choice per project. It only affects new sessions. A profile is saved only when the user picks one. Until then a project uses the one of all projects, and without that `default`. A picked profile stays saved while Local is chosen, which itself uses none. In the answer, `standard` and `project` are what the user chose, without a profile that nobody picked. `effective` is what follows: its `profile` is the one for Docker, also while its environment is another one. A session stores the environment it started with.

The dialog for a new session starts with this choice. Before the user chooses anything it is Docker with the profile `default`: Local gives a session all rights of the user, so it is never a silent default. The dialog says whether Docker can start now and what is missing, and prepares the container with one click. It follows that work, also after it was closed and opened again, and offers Local as the way that needs nothing. If Docker is not installed, not running, or Podman was chosen, it says so. A saved profile that no longer exists stays visible and is refused instead of being replaced by another login.

## Requests

| Request | Effect |
| --- | --- |
| `environmentList`, `environmentChoose` | Read and save defaults. `choice: null` returns a project to the global default. Without `profile` the one picked before stays, or it stays open. `profile: null` opens it again. |
| `environmentReady` | Whether a session could start now, for the saved default or a given choice. Other features use `services.environments`. |
| `environmentState` | Container, sessions, last operation, name of a mise file. About one second. |
| `environmentOperation` | Saved progress only. Use this for polling, it does not ask Docker. |
| `environmentReview` | What stopping or replacing ends: sessions of the page and of terminals, and files that a replacement loses. |
| `environmentPrepare` | Creates or starts the container and keeps it running. |
| `environmentStop`, `environmentReplace` | Need the reviewed container ID and session keys. New sessions or another container give `changed`. |
| `environmentLeft`, `environmentStopLeft` | Containers of folders that were disconnected, moved or deleted, or whose project is archived, if they run or CCC cannot find out whether they do, and stopping one of them. |

The writes answer at once with an operation ID. `environment.changed` reports the end. The panel asks before stopping or replacing in a dialog that stays open and shows the new state after `changed`.

## How it works

- CCC's container code waits synchronously. It runs in `environment-process.js`, never in the server.
- Preparing is the start of every `ccc` command: same locks, mount checks and worktree protection. It differs in three points. It does not trust or install mise tools, it never replaces an existing container, and it runs no command.
- Agents of the page only join a container that already runs, like shells. Otherwise the start is refused with `environment-not-ready`, or without a usable Docker with `engine-missing`, `engine-unavailable`, `engine-unsupported` or a cause from `src/environment/domain/engine-causes.ts`. A running container that can control Docker is refused with `replace-needed`, for shells too, unless Docker access is turned on for the folder. Sessions that are in it already go on. The server hands the container ID to the `ccc` process in `CCC_PREPARED_CONTAINER`. That process never replaces a container. If `CCC_CLAUDE_ACCOUNTS`, `CCC_CODEX_ACCOUNTS` or `CCC_AGY_ACCOUNTS` names another profile, its container may be created or started, but not replaced.
- After preparing, the process stays and holds an ordinary CCC session claim named `environment`. Other `ccc` commands therefore do not stop the container when their session ends. The process ends with the container, whoever stops it. If Docker does not answer, it keeps asking and does not leave. It uses about 100 MB, its guardian 55 MB.
- While it holds the claim, `ccc stop` in a terminal needs `--force`.
- A container that `ccc` in a terminal started is not kept. It stops with its last session, whichever that is. Agents of the page are `ccc` processes and take part in that by themselves, so the server adds no claim for them. A page shell is only a docker client. It gets a claim and, unless the container is kept, a process (`environment-process.js shell`) that waits for its end and then does what every `ccc` command does last. Other sessions hand the duty to stop the container over to it. That process registers about a second after the shell. A `ccc` command that ends in between waits for it for up to 8 seconds. This works without the server. The container stops about a second after its last session, and no event reports that, so the panel reads the state again a few times. It uses about 90 MB, its guardian 55 MB, for each such shell. Neither appears as a session.
- Stop and replace compare the claims again under the container lock that every new session needs. Replacing stops and removes under one lock, so `changed` always means that nothing was ended.
- Before a replacement the page says for each session whether its conversation stays. Claude and Codex keep theirs in the profile. Antigravity keeps those of a connected account in the container, so they cannot be continued afterwards, also those of ended sessions, which are counted among the files. CCC tries to move them and other work of sessions into the profile first ([where](../account/GUIDE__profiles-and-accounts.md#settings-and-login-are-apart)). Without a connected account, or for a session of a terminal, CCC does not know the folder and says so. Stopping loses none.
- Every start of a container names its `replacementGuard` (`ContainerStartOptions`). Jobs and agents of the page pass one that always refuses. Without a guard a replacement fails.
- A folder cannot be disconnected while its kept container runs. This also holds when a working copy is cleaned up or a worktree is removed in the Git panel. If CCC cannot find out whether the container runs, because its own check fails or Docker does not answer, the folder can still be disconnected: its files stay, and `environmentLeft` lists the container as `unverified` or `unavailable`. It is not deleted then (`environment-unknown`), neither while it is connected nor after it was disconnected. The same holds for a folder around it, and for a folder that was moved, connected again or not: the saved operation holds the identity of the folder. Without an answer of Docker the claim named `environment` decides: if no process holds it, nothing keeps the container running, so switching Docker off does not block a folder forever. A claim of a living process that cannot be read may be that one, so then it is unknown whether the container runs on. A deleted folder has only the CCC labels of the container left as proof. They are enough to stop it, not to replace it.
- A saved operation keeps the directory it was prepared for, its connection (project and checkout ID) and its path. The directory decides wherever CCC finds it: at its old path, or in the folder that is to be removed. If it is found nowhere, for example after a copy to another disk, or an earlier version did not save it, the container belongs to its connection, and after that ended to the folder that was at its path before. A container has the name of the path that its folder had at the start, so a session is listed with the container of the path where it was opened. Stopping the one at the new path does not end it.
- If the process dies during an operation, the result is `unconfirmed`. Nothing is repeated. The container itself shows what happened.

## mise files of a project

A `mise.toml` can run code. Trust is therefore a decision of the user, made per container with `mise trust` in a shell.

- The container itself carries no trust. CCC's setup steps that call mise run outside the project folder.
- Shells of the page start without trust. mise warns and uses the tools of the image.
- Agents of the page ignore the files until all of them are trusted. This is necessary because `mise exec`, which starts Codex, trusts files by itself.
- `ccc` in a terminal is different, as before: it trusts the project's files and installs the tools when it starts the container, and passes trust to its command. A container that was started that way stays trusted until it is replaced.
- If the page started the container, a later `ccc` in a terminal does not install the tools. Run `mise install`.

## Several folders in one session

A Docker session sees one connected folder. A request with further folders is refused, and so is an agent that starts in a subfolder. This was a decision, for three reasons:

- `ccc` in a terminal uses the same container. It accepts exactly the mounts it expects and treats any other as unsafe. It would replace a container with more folders or refuse to use it. Allowing unknown mounts there would weaken a protection.
- Locks, session claims, disconnecting and cleaning up all find a container by its one folder. For the further folders they would not see that sessions still work there.

The user can open further folders of the computer for a container, see [Folders](#folders). They are not connected folders of the project: no session starts there.

Two ways exist today. A Local agent can use several folders. For Docker, connect the folder that directly contains the repositories and prepare it. Git then works in all of them. The Docker check covers a folder with ordinary repositories and one with linked worktrees.

A folder with both kinds side by side is refused by every `ccc` command. CCC puts a separate working copy beside its source, so that folder is mixed after a fork. Several forks for one issue therefore still need Local or one Docker session per folder.

A container of a subfolder would be a separate one that the page does not list. To start an agent there, connect the subfolder itself. A shell can open in a subfolder, because it joins the container of the connected folder.

## Folders

A new container is made the same way for every project: `/project` is empty, and no folder of the project is in its settings. After every start CCC attaches the project, its protected Git folders and the folders that the user opened (`container/adapters/attached-folders.ts`).

- A short-lived helper container of the same image does it. It has the rights of the engine and runs only fixed code of CCC. The container of the project gets no further rights.
- `/project` is in memory, so a restart takes all folders away. Nothing can start in a folder that is not attached. The page then shows the container as stopped, and preparing it attaches them again.
- What is attached is written to `~/.ccc/run/attached/<container>.json` with the start time. The place and the identity of each folder are checked afterwards. Without an answer from Docker nothing is changed. A failure gives `folder-not-attached` or stops the start.
- An agent in Docker asks with `folder_request`. The user sees the path and the reason, and allows, allows only reading, or refuses. A drive, the home folder, anything around it and the settings of CCC are refused without asking. What was allowed is saved as `folderAccess` in `~/.ccc/config.json`. The page lists it and takes it back. If a program in the container still uses the folder then, the answer is `folder-in-use`. The folder stays on the page until the container is stopped, because nobody can tell for certain that no program there has it any more.
- Containers of earlier versions keep their mounts until they are replaced. With Docker access, with Podman, and where the engine does not let CCC attach, a container is made with its folders as before. Tried with Docker Desktop on Windows only.
- Fixed when a container is made: image, network, rights, devices and Docker access.

## Limits

- The Docker socket is connected only if the user turned it on for the folder (`environmentSocket`, `ccc docker-access on`; saved as `dockerAccess` in `~/.ccc/config.json`), or if the server was started with `CCC_DOCKER_SOCKET=1`. A container keeps what it was made with until it is replaced. While it is off, a container that has the socket gives `replace-needed`, whether it runs or not. In a container without it, `docker` fails and a note names the switch (`docker-access.ts`).
- A stopped container that no longer matches the image or settings gives `replace-needed` when it is prepared.
- Only Docker is supported in the page. Podman stays available in the CLI.
- Ending a session, stopping a container and disconnecting a folder are separate.

## Docker that does not work

Where Docker is missing or does not answer, the panel and the dialog for a new session offer `AI에게 맡기기` (`environmentRepair`, text in `src/environment/domain/repair.ts`). It opens an ordinary session of the user on this computer with Claude or Codex, whichever is the default and installed. CCC installs nothing itself and asks the server for the state again before it starts. The agent is told to look for the cause first, to let the user choose what is installed, to leave passwords and terms to them, and to delete no containers, images or volumes. The permissions are those of the CLI. A choice of Podman (`engine-unsupported`) is a setting of the server, so nothing is offered there. No real agent has installed Docker this way yet.
