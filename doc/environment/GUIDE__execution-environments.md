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

The three writes answer at once with an operation ID. `environment.changed` reports the end.

## How it works

- CCC's container code waits synchronously. It runs in `environment-process.js`, never in the server.
- Preparing is the start of every `ccc` command: same locks, mount checks and worktree protection. It differs in three points. It does not trust or install mise tools, it never replaces an existing container, and it runs no command.
- After preparing, the process stays and holds an ordinary CCC session claim named `environment`. Other `ccc` commands therefore do not stop the container when their session ends. The process ends with the container, whoever stops it. It uses about 100 MB, its guardian 55 MB.
- While it holds the claim, `ccc stop` in a terminal needs `--force`.
- Stop and replace compare the claims again under the container lock that every new session needs.
- If the process dies during an operation, the result is `unconfirmed`. Nothing is repeated. The container itself shows what happened.

## Limits

- The Docker socket is connected only if the server was started with `CCC_DOCKER_SOCKET=1`. The page shows this and never sets it.
- A stopped container that no longer matches the image or settings gives `replace-needed`.
- Only Docker is supported in the page. Podman stays available in the CLI.
- Ending a session, stopping a container and disconnecting a folder are separate. A disconnected folder keeps its container. Stop it first.
