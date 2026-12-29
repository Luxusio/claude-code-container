# Server lifecycle

Three processes have separate lives.

| Process | Ends when |
| --- | --- |
| First process, `ccc agent serve` or the login item | The user stops it. After a restart it only watches its successor. |
| Server | It is stopped or replaced. It holds no terminal. |
| Terminal owner | It has no session left, or an idle one is asked to `retire`. |

## Restart and update

`systemRestart` runs these steps. Any refusal leaves the running server as it is.

1. The installed files are started with `server-process.js check`. The new code tries everything that could stop its start and changes nothing: it loads completely, reads the page files, opens and ends one terminal through its own `owner-process.js check` (its files are in `~/.ccc/server/pty-check` for that moment, because the temporary folder that the server was started with may be gone), reads the project list, the records of requests and the version of the agent links, and says hello to the running owner. The answer does not depend on what the old version knows.
2. The page is told why the restart waits: `broken` (the installation does not start or cannot open a terminal), `state-newer` or `state-unreadable` (it cannot read the saved data, for example after going back), `sessions` (it cannot reach the sessions that run, with their list) or `owner-silent` (nobody can tell what the owner holds).
3. An idle owner of another version is asked to `retire`. The owner decides, so a shell that starts at the same moment wins. While it still keeps the output of ended sessions it stays, unless the new version speaks another protocol. The page and the Inbox say beforehand that this output may be lost.
4. The server ends and exits with code 75. Its parent starts the installed `server-process.js serve <pid>`. The first server becomes this parent on its first restart, so the terminal or launchd keeps one process to stop. The server looks at that moment whether its parent still lives. If not, it takes that role itself. A stop that arrives after the restart was accepted wins: nothing is started.

The server reads all page files into memory when it starts, so until the restart every tab gets the complete page of the running version. Programs that it starts later come from the replaced files:

| Program | Agreed in | If it does not fit |
| --- | --- | --- |
| Terminal owner | `protocol` in `src/terminal/adapters/state.ts`, asked with `hello` | A new session is refused. Running ones continue. |
| `spawn-helper` of node-pty, macOS only. The owner starts every terminal through it. | Nothing: the owner runs a private copy of the one it was started with | It goes on, also if the installed one moved, is missing or has no executable bit. |
| `conpty.node`, `conpty.dll` and `OpenConsole.exe` of node-pty, Windows only. Windows lets nobody delete them while they are in use. | Nothing: the owner loads a private copy, which stays in `~/.ccc/server/pty` until an owner needs another one | npm can update or remove CCC while sessions run. |
| Plugin process | `plugin` in `src/system/domain/helpers.ts` | A running one continues. One that ended is not started again. A version that the user confirms or returns to now runs after the restart. After such a return the folder of the plugin is no longer followed. |
| Container check and preparation | `environment`, same file | Nothing is started or recorded. |
| `ccc` command of an agent in Docker | `session`, same file | Refused before a session exists. |
| Code step of an automation | Nothing: its program is in the memory of the server | It goes on. |

Every refusal has the code `restart-needed` and asks for the restart. `requireHelper` reads the installed copy of `helpers.js` and compares only the number of that program, so a compatible update disturbs nothing. The same answer is given while the files are missing, and if an update of Node.js removed the program that runs the server. `owner-not-started` means that the program of this very version does not start. Its reason is in `~/.ccc/server/pty/owner.log`. `owner-library-missing` means the same on Linux if node-pty cannot be loaded, usually because npm did not compile it. Issues that a watch starts wait for the restart like for any other missing environment and do not fail.

If the process of a new owner ends without leaving an owner, the server starts it again, at most three times in all. It waits up to 45 seconds for one that still lives, because macOS examines a newly installed library when it is loaded first. The owner counts idle time from the moment it can be reached.

The next server takes the same port with a new private path. An open page finds it by itself through `src/web`, an old link does not. If the port was taken meanwhile, the page explains how to get the new link.

An update is noticed by the identity of `package.json` and `dist/index.js`, not by the version alone, once two looks five seconds apart agree. If the files of the running version are put back, the notice in the Inbox is closed.

Other saved data than the files above may also come from a newer version. Then only the feature that owns it refuses to work, and the server still starts.

The agent links of a project (`state/coordinator-<project>.json`) hold the keys, relations and messages of its agents, so a file that cannot be read is never overwritten. If a newer version wrote it, it stays, the project starts no agents, and the Inbox says so once. A damaged one gets another name (`.<time>.unreadable`), the project starts with empty links, on the same port if that can be read, and the Inbox says that running agents have lost their messages. Raise `linksVersion` in `src/server/adapters/state.ts` when an earlier version could not read the file any more.

Known limit of going back: a version that still stored the answer of the user under the ID of the question does not recognise one stored as `answer:<question>`. If the agent has not read the answer yet, such a version sends it a second time. Updating is not affected.

**Kept between versions:** the path `dist/system/composition/server-process.js`, its modes `check` and `serve`, the answer of `check`, exit code 75, and the owner requests `hello`, `list` and `retire`. Also the path of `dist/system/domain/helpers.js` and its export `helperProtocols`. Raise `protocol` in `src/terminal/adapters/state.ts` when a server of the new version cannot use an owner of the old one, and a number in `helpers.ts` when a server of the old version cannot use that program of the new one.

## Start at login

`LoginItem` in `src/system/ports/system.ts` has one implementation for each system.

| System | State |
| --- | --- |
| macOS | A private file in `~/Library/LaunchAgents`. launchd reads it at the next login. It is never loaded or unloaded, so switching never touches the running server. It holds `PATH`, `LANG` and the variables named below. If the saved Node.js was removed, the page says so and asks to switch it off and on. |
| Windows | A value of the `Run` key of the user, without elevation. It starts `~/.ccc/server/system/login.mjs` through `conhost --headless`, because a task of the Task Scheduler shows a window. An installation with `ccc.mjs` is started through that, so an update needs no new value. If the user switched it off in the Task Manager, the page says so. Windows gives it the variables of the user. |
| Linux | `~/.config/systemd/user/ccc-server.service`, enabled for `default.target`. The first login starts it, also one over SSH. When the last login ends, systemd ends it with its terminals unless the user has run `loginctl enable-linger`, which also starts it with the computer. CCC does not turn that on. Without systemd the page says that this is not possible. |

The login item serves the projects that are already connected and adds no folder. It never prints the private address. `ccc agent serve` prints it, and in the home folder it adds no project. Its errors go to `~/.ccc/server/system/login.log`. launchd gives it no variables of the shell, so turning the switch on saves those that say where Docker or Podman and the folders of the CLIs are. Keys and proxies are not saved. They come from the running server, and one that was started at login knows only the saved ones. After a change of such a variable, end CCC, start it in a terminal that has the new value, and turn the switch off and on again. A server that knows another value than the saved one says so on the page.

## Installation

- The package contains all of `dist`. A helper process or page file needs no list entry.
- `npm run install:global` also copies the run-time dependencies of `package.json`, because `/usr/local/bin/ccc-dist` has no `node_modules` of its own. Every user can read the installed files, whatever the umask of the installing user is.
- On macOS and Windows nothing depends on the npm lifecycle scripts. On Linux npm must be allowed to compile node-pty (`--allow-scripts=node-pty` from npm 12 on). npm unpacks `spawn-helper` of node-pty without its executable bit, and the terminal owner makes its own copy executable in `~/.ccc/server/pty`.

## Checks

| Command | Real | Stand-in |
| --- | --- | --- |
| `node scripts/real-tests/system-install.mjs` | npm, installed command, page, owner, shell, updates with other page files, damaged, missing and moved files, plugin and container programs of other versions, newer saved data, steps back, a killed first process | npm registry; versions are edited copies of one build |
| `node scripts/real-tests/system-panel.mjs` | page, Chromium, server, owner, shell, keyboard focus, looks after every other panel was open | the update is an edited copy of `dist`; the answer of the login switch |
| `node scripts/real-tests/system-waiting.mjs` | page, Chromium, server, owner, plugin process, a watch that starts issues, a removed temporary folder | Jira, `claude`; the update is an edited copy of `dist` |
| `node scripts/real-tests/system-state.cjs` | page, Chromium, server, owner, shell, agent links of a newer version and damaged ones, an unreadable `config.json`, a webhook that is too large | `claude` |
| `npx vitest run src/__tests__/system-*.test.ts` | owner, shell, supervised processes, `plutil` | launchctl, the answer of the installed version |

Start by the real launchd at login has not been tested.
