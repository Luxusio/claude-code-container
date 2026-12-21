# Server lifecycle

Three processes have separate lives.

| Process | Ends when |
| --- | --- |
| First process, `ccc agent serve` or the login item | The user stops it. After a restart it only watches its successor. |
| Server | It is stopped or replaced. It holds no terminal. |
| Terminal owner | It has no session left, or an idle one is asked to `retire`. |

## Restart and update

`systemRestart` runs these steps. Any refusal leaves the running server as it is.

1. The installed files are started with `server-process.js check`. The new code loads completely and tries the running owner itself, so the answer does not depend on what the old version knows.
2. The page is told why the restart waits: `broken` (the installation does not start), `sessions` (it cannot reach the sessions that run, with their list) or `owner-silent` (nobody can tell what the owner holds).
3. An idle owner of another version is asked to `retire`. The owner decides, so a shell that starts at the same moment wins.
4. The server ends and exits with code 75. Its parent starts the installed `server-process.js serve <pid>`. The first server becomes this parent on its first restart, so the terminal or launchd keeps one process to stop. If the parent is gone, the server takes that role itself.

The page keeps its address through `src/web`. If the port was taken meanwhile, the page explains how to get the new link.

An update is noticed by the identity of `package.json` and `dist/index.js`, not by the version alone, once two looks five seconds apart agree.

**Kept between versions:** the path `dist/system/composition/server-process.js`, its modes `check` and `serve`, the answer of `check`, exit code 75, and the owner requests `hello`, `list` and `retire`. Raise `protocol` in `src/terminal/adapters/state.ts` when a server of the new version cannot use an owner of the old one.

## Start at login

`LoginItem` in `src/system/ports/system.ts` has one implementation for each system.

| System | State |
| --- | --- |
| macOS | A private file in `~/Library/LaunchAgents`. launchd reads it at the next login. It is never loaded or unloaded, so switching never touches the running server. It holds `PATH` and `LANG`, no other variable. |
| Windows | Not supported yet. Planned: a Task Scheduler task with a logon trigger for this user, without elevation. |
| Linux | Not supported yet. Planned: a systemd user unit enabled for `default.target`, without lingering. |

The login item serves the projects that are already connected and adds no folder. It never prints the private address. Its errors go to `~/.ccc/server/system/login.log`.

## Installation

- The package contains all of `dist`. A helper process or page file needs no list entry.
- `npm run install:global` also copies the run-time dependencies of `package.json`, because `/usr/local/bin/ccc-dist` has no `node_modules` of its own.
- The npm postinstall step only makes `spawn-helper` of node-pty executable. It starts nothing and does not use the home folder.

## Checks

| Command | Real | Stand-in |
| --- | --- | --- |
| `node scripts/real-tests/system-install.mjs` | npm, installed command, page, owner, shell, three updates and one step back | npm registry; versions are edited copies of one build |
| `node scripts/real-tests/system-panel.mjs` | page, Chromium, server, owner, shell | the update is an edited copy of `dist` |
| `npx vitest run src/__tests__/system-*.test.ts` | owner, shell, supervised processes, `plutil` | launchctl, the answer of the installed version |

Start by the real launchd at login has not been tested.
