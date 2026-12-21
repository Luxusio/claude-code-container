# Execution environments

Code: `src/environment`, `web/environments`. Real checks: `scripts/real-tests/environment-container.mjs` (Docker) and `environment-panel.cjs` (Chromium).

## What exists

| Environment | Isolation |
| --- | --- |
| Docker | One CCC container per project folder and profile. The project folder and the profile are mounted, the network is open. |
| Local | None. Sessions have the rights, files and logins of the user. |

`environmentList` returns a list with a `source`. Extensions may add entries later, so nothing may assume two entries. The choice is a global default plus an optional choice per project. It only affects new sessions. A session stores the environment it started with.

## Requests

| Request | Effect |
| --- | --- |
| `environmentList`, `environmentChoose` | Read and save defaults. `choice: null` returns a project to the global default. |
| `environmentState` | Container, sessions, last operation, name of a mise file. About one second. |
| `environmentOperation` | Saved progress only. Use this for polling, it does not ask Docker. |
| `environmentReview` | What stopping or replacing ends: sessions of the page and of terminals, and files that a replacement loses. |
| `environmentPrepare` | Creates or starts the container and keeps it running. |
| `environmentStop`, `environmentReplace` | Need the reviewed container ID and session keys. New sessions or another container give `changed`. |
| `environmentLeft`, `environmentStopLeft` | Running containers of folders that were disconnected, moved or deleted, and stopping one of them. |

The writes answer at once with an operation ID. `environment.changed` reports the end.

## How it works

- CCC's container code waits synchronously. It runs in `environment-process.js`, never in the server.
- Preparing is the start of every `ccc` command: same locks, mount checks and worktree protection. It differs in three points. It does not trust or install mise tools, it never replaces an existing container, and it runs no command.
- Agents of the page only join a container that already runs, like shells. Otherwise the start is refused with `environment-not-ready`. The server hands the container ID to the `ccc` process in `CCC_PREPARED_CONTAINER`. That process never replaces a container. If `CCC_CLAUDE_ACCOUNTS`, `CCC_CODEX_ACCOUNTS` or `CCC_AGY_ACCOUNTS` choose another profile, its container may be created or started, but not replaced.
- After preparing, the process stays and holds an ordinary CCC session claim named `environment`. Other `ccc` commands therefore do not stop the container when their session ends. The process ends with the container, whoever stops it. If Docker does not answer, it keeps asking and does not leave. It uses about 100 MB, its guardian 55 MB.
- While it holds the claim, `ccc stop` in a terminal needs `--force`.
- Stop and replace compare the claims again under the container lock that every new session needs. Replacing stops and removes under one lock, so `changed` always means that nothing was ended.
- A folder cannot be disconnected while its kept container runs. A deleted folder has only the CCC labels of the container left as proof. They are enough to stop it, not to replace it.
- If the process dies during an operation, the result is `unconfirmed`. Nothing is repeated. The container itself shows what happened.

## mise files of a project

A `mise.toml` can run code. Trust is therefore a decision of the user, made per container with `mise trust` in a shell.

- The container itself carries no trust. CCC's setup steps that call mise run outside the project folder.
- Shells of the page start without trust. mise warns and uses the tools of the image.
- Agents of the page ignore the files until all of them are trusted. This is necessary because `mise exec`, which starts Codex, trusts files by itself.
- `ccc` in a terminal is different, as before: it trusts the project's files and installs the tools when it starts the container, and passes trust to its command. A container that was started that way stays trusted until it is replaced.
- If the page started the container, a later `ccc` in a terminal does not install the tools. Run `mise install`.

## Limits

- The Docker socket is connected only if the server was started with `CCC_DOCKER_SOCKET=1`. The page shows this and never sets it.
- A stopped container that no longer matches the image or settings gives `replace-needed`.
- Only Docker is supported in the page. Podman stays available in the CLI.
- Ending a session, stopping a container and disconnecting a folder are separate.
