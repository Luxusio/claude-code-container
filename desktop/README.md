# CCC as an app

A double click opens CCC. No terminal, no installed Node.js and no address to copy. `ccc` in a terminal and `~/.ccc` stay as they are, and both use the same server.

```bash
npm ci && npm ci --prefix desktop     # once; also run node desktop/node_modules/electron/install.js for build/icons.mjs
node desktop/build/build.mjs          # out/CCC-darwin-arm64/CCC.app
node desktop/build/build.mjs darwin-arm64 win32-x64 --built   # several targets; --built skips building CCC itself
node desktop/test/app.mjs             # macOS, shows no window
node desktop/test/windows.mjs         # Windows, shows no window
node desktop/build/build.mjs --test-installer && node desktop/test/installer.mjs       # Windows, installs, updates and removes in a temporary home
```

## Why Electron

| | Electron | Tauri |
| --- | --- | --- |
| Engine of the page | The same Chromium on macOS and Windows, the one CCC Web is made and tested for | WebKit on macOS, WebView2 on Windows |
| Korean input in the terminal | As in Chrome | Open risk, see `doc/common/PLAN__remote-terminal-ide-architecture.md` |
| CCC server | Needs Node.js as a program beside it | The same |
| Languages to maintain | TypeScript | TypeScript and Rust |
| Size | About 450 MB unpacked on macOS | About 250 MB less, by estimate |

The app carries an official Node.js of its own (`nodeProgram` in `build/build.mjs`, with a fixed checksum) and does not use the one inside Electron. CCC starts programs by `process.execPath` in many places and puts its folder in `PATH`. With Electron that would need `ELECTRON_RUN_AS_NODE` in every terminal of the user, where it breaks other Electron programs.

## Who does what

| Part | Task |
| --- | --- |
| `src/environment.ts` | Asks the login shell for its variables, because Finder starts programs with a short `PATH`. If the shell does not answer in 15 s, the usual folders are added and the user is told. |
| `src/server.ts` | Finds the server through `~/.ccc/server/state/server.json` and `hello`, or starts `server-process.js serve` of the app. That program decides itself whether a server runs, so there are never two. |
| `src/chrome.ts` | The window buttons lie in the top row of the page. The app adds a small style to its own window, so a browser shows the page as always. |
| `src/main.ts` | Window, quitting, a server that ended. |
| `src/removal.ts` | What has to end before CCC can be removed from Windows. |

| Event | Sessions | Server |
| --- | --- | --- |
| Window closed, macOS | Run | Runs |
| Quit, no session runs | - | Stopped if the app started it and it is not set to start at login |
| Quit, "계속 실행하고 종료" | Run | Runs. The next start of the app connects to it. |
| Quit, "세션도 끝내고 종료" | Ended | As without sessions |
| Server stopped in the page or crashed | Run | The app asks whether to start it. The open page reconnects, nothing typed is lost. |

Closing the last window on Windows is quitting.

The style of `src/chrome.ts` relies on `.brand` and `main>header` in `web/app/app.css`. The test fails if something of the page lies under the buttons.

## State

Tested on macOS (arm64) by `test/app.mjs`: opened through LaunchServices in a home folder of its own, `PATH` of the shell files, sessions that outlive window and app, all ways to quit, server restart, a server of a terminal, room of the window buttons. The answers to native dialogs are given by the test.

Not tested: the permission questions of macOS for Documents, Desktop and Downloads, full screen, a Mac with an Intel processor, a container started from the app.

- The app is signed only for the computer that built it. Another Mac refuses it until it is signed with an Apple developer ID and notarized. After each new build macOS may ask for folders again.
- `logs`: the errors of the server are in `~/Library/Application Support/CCC/server.log`, menu CCC, "서버 기록 보기".

### Windows

`test/windows.mjs` opened it on Windows 11 (x64) on 2026-12-24: page, room of the window buttons, `cmd.exe` with Korean, quitting with a session that goes on, opening it again, ending it. What else the code of CCC says:

| | |
| --- | --- |
| Expected to work | Window, server, page, shell sessions (`cmd.exe` through ConPTY, the library is included), Docker through `docker.exe` |
| Expected to work | Claude, Codex and Antigravity on this computer, also as npm installs them, with their activity, messages and limits. Checked with stand-ins on a Mac only: `src/__tests__/windows-agents.test.ts` |
| Not supported yet | Start at login |
| Unsigned | SmartScreen warns at the first start of the installer. Smart App Control and the rules of a company can refuse it. |

#### Installer

On Windows `build.mjs` also makes `out/CCC-Setup-<version>-x64.exe` from `build/installer.nsi`. It loads NSIS (fixed checksum) by itself. The compression takes some minutes.

| | |
| --- | --- |
| Rights | Of the user, no administrator |
| Program | `%LOCALAPPDATA%\CCC\app`, with a shortcut in the Start menu and an entry in the installed apps. `%LOCALAPPDATA%\Programs\ccc` belongs to the `ccc` command and stays untouched. |
| Update | The same installer. The new files lie complete beside the old ones before those are replaced. An open CCC is asked to quit, sessions may go on. The new version takes the server over at its next start. |
| Removal | Asks before it ends running sessions. Removes program, runtime and `%APPDATA%\CCC`, never `~/.ccc`. |
| `/S` | Without a window, also for `uninstall.exe`. Changes nothing and returns 2 if a question would be needed. |

CCC does not look for new versions by itself yet.

First check on a Windows PC, in this order. It needs Node.js for nothing, and Claude Code or Codex only from step 4 on.

1. Run `CCC-Setup-<version>-x64.exe`, or unpack `CCC-<version>-win32-x64.zip` into a folder of its own and start `CCC.exe`. SmartScreen warns, because it is not signed.
2. The page appears in the window, and its top line has room for the buttons of Windows.
3. A shell session opens, takes Korean input and ends.
4. A Claude and a Codex session start, show their activity (working, ready) and take a message from the page.
5. The status line of the user appears in Claude, once with and once without Git Bash.
6. A question for permission can be answered in the page.
7. Quit with a running session: keep it, open CCC again, and it is still there. Then end it.
8. With Docker Desktop: a session in a container.

Errors: `%APPDATA%\CCC\server.log`.
