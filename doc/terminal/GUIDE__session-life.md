# The life of a session

Requested by the user on 2026-12-23: sessions behave as in the terminal application Rex.

## What it shows

Only what the user may act on has a mark in the list: working, waiting for an answer, ready, failed, unknown. A session that rests has none.

A program in a shell can say its state with OSC 7501 (`ESC ] 7501 ; state=working ESC \\`), read by `src/terminal/domain/program-status.ts`.
States: `idle`, `working`, `done`, `blocked`, `error`, `clear`. Parts of a program use `id=a/b`. The answer to `?` names the states.
The terminal owner keeps this in memory only. The page learns of it with its next reading of the list. `msg` and `progress` are not shown.

## `ccc` in a terminal

A tool or a shell that the user opens with `ccc` in a terminal is a session like one of the page. Both show it, and whoever types has the input and decides the size.

- `ccc` asks the server to open the session. Without a server it opens it at the terminal owner itself, and a server that starts later lists it. Only with a server is the agent linked, so only then does CCC know what it does and which conversation it shows.
- Inside, the same command runs again with `CCC_HELD=1` and then works as before: container, account, questions. A `ccc` that somebody types in a session is no session of its own.
- The window ends with the exit code of the program. If the window is closed, the session goes on while a server runs, where the user finds it. Without a server it ends, because nobody could see it. A window that is killed cannot do that, so its session goes on.
- The program can end long before the session: `ccc` still stops the container. It prints a mark then (OSC 7502 with a word that only this `ccc` and its window know, `CCC_END_WORD`; the container never gets it). From there on the window leaves the keyboard alone, so the system keeps what is typed for the shell of the user, and Ctrl+C or closing the window only leaves the session, which ends by itself.
- An answer of the terminal itself, such as the place of its cursor, never takes the input from the page (`src/terminal/domain/automatic.ts`).
- As before, without a session: anything whose input or output is no terminal, options that print and end (`-p`, `--version`, `codex exec`), other commands, `ccc labs shell`, the home folder, Windows, and every start that the server or the owner refuses, for example at the limit of open sessions. `ccc` then says why.
- Setting: "터미널에서 연 ccc 세션을 여기에서도 보고 입력하기", `sessions.terminal`, on if missing.

## Commands of other terminals

A `ccc` that is no session, for example one that an earlier version started, is listed as "다른 터미널" while it runs. CCC reads it from the claim of the container that every `ccc` command writes (`src/server/adapters/other-terminals.ts`), compares the start of its process once, and changes nothing. The page shows neither its screen nor takes input. `claude` or `codex` started without `ccc` leave no claim, so CCC does not know of them.

## Conversations from before

The page of a project lists under "지난 대화" what Claude, Codex, Gemini, Antigravity and OpenCode kept for its folders: on this computer (`~/.claude`, `~/.codex`, or `CLAUDE_CONFIG_DIR` and `CODEX_HOME` of the server) and in every profile for the container. One click continues it in a new session.

- `src/agent/adapters/past.ts` reads the files when the page is open and keeps nothing but what it found in memory. It never writes to them.
- Nothing has to be imported. A folder in which a conversation was held stands on the left as a project, with its conversations below its sessions, whether CCC knew the folder or not (`conversationFolders`, `web/sessions/talks.ts`). It is read again every minute while the page is visible. Showing a folder connects and changes nothing; going on in it connects it. Folders that are gone, and those of archived projects, are left out.
- The apps of Claude and Codex make a folder for each conversation that begins without a project (`isScratch` in `past-talks.ts`). Those conversations stand under "최근".
- Codex copies the conversations of Claude and notes which (`external_agent_session_imports.json`). Such a copy is left out while its original is there and nobody went on with the copy.
- A container knows a folder only as `/project/<name>-<hash>`. Its conversations are placed by the folders that are known here, from projects and from the conversations of this computer. How many could not be placed is `unplaced` in the answer. They appear as soon as their folder is a project.
- Folders are compared by their real path, so another letter case on Windows is the same folder.
- `conversationList` names tool, place, profile, folder, time and title. The title is that of the CLI, else the first line of the first prompt, and none if that line could hold a secret.
- Conversations of listed sessions are left out: they go on there. So are those of `claude -p`, `codex exec` and agents inside of Codex.
- `sessionStart` with `conversation` looks for the ID in the files of that folder, tool and profile again, and refuses with `conversation-gone`, or with `conversation-open` while another session or another program has it.
- `open` in the answer: its own CLI has it open now, also outside of CCC (`src/agent/adapters/past-open.ts`). Claude records its processes in `sessions/<pid>.json`, compared with the start of the process, and Codex locks `thread-writer-locks/<id>.lock`. Both are only checked on Windows, and not for a CLI inside a container.
- If a `ccc` of another terminal runs the same tool in the same place, the page asks first. It cannot know which conversation that one shows.
- Codex compresses files that it has not written to for some days (`.jsonl.zst`), and continues a long conversation in further files that name it before the `_`. Both are read. A file in which nobody has written a prompt is no conversation.
- Ctrl+K finds these conversations too, below sessions, tools and pages. Archived ones are left out there.
- Limits: 200 conversations per folder, only those started in the connected folder itself. The lists and every search say so, and name the commands of the CLIs that find earlier ones. The first look goes through the beginning of every file, after that only through what is new or has changed. With 11,000 files on Windows the first took 2 to 5 seconds and the next 0.1.
- `src/agent/adapters/past-tools.ts` reads the other tools. Containers use the same conversations of these as this computer, so the path of a conversation tells where it was held. A profile with settings of its own has its own `.gemini`.
  - Gemini: `~/.gemini/tmp/<project>/chats/session-*.jsonl` (earlier `.json`). `.project_root` beside it names the folder.
  - Antigravity: `conversation_summaries.db` in `~/.gemini/antigravity-cli` and, for the desktop app, in `~/.gemini/antigravity`. The containers of a profile write their own, below `~/.ccc/tools/<profile>/home/`. Those of the app carry `app`: no command opens them, so the page sends the user to the app.
  - OpenCode: `~/.local/share/opencode/opencode*.db`, tables `session_v2` and, of earlier versions, `session`.
- Gemini and OpenCode open only with a conversation from before. They are terminals without messages between agents.
- The form of all these files is not documented. That of Claude, Codex and the Antigravity app was read from real files on 2026-12-23 and 2026-12-26. That of Gemini and OpenCode comes from their published source, and none of the three CLIs `gemini`, `agy` and `opencode` was run. A file of another form is left out.

### Archiving a conversation

- A conversation is archived with its button ("보관"), and a session with that of the session. Archived ones stand apart under "보관한 대화", from where they come back. Going on with one brings it back first.
- CCC never writes to the files of a CLI. It asks the CLI itself (`src/server/adapters/tool-archive.ts`): `codex archive` and `codex unarchive`, and `opencode api PATCH /api/session/<id>` for conversations of its second version. For one of a container it asks there, if the container of that folder runs.
- Where the CLI has no command, is not installed or its container does not run, only the lists of CCC change. This is so for Claude, Gemini and Antigravity. Claude offers it only in its own list of sessions and in the Agent SDK, which CCC does not contain. Such a conversation comes back by itself when somebody writes in it again.
- What the user archives in the tool itself shows here: `archived_sessions` of Codex, `archived.json` of Claude (until a later prompt), `annotations/*.pbtxt` of the Antigravity app and `time_archived` of OpenCode. Gemini has no archive.
- Codex gets `CODEX_HOME` with the command. On Windows it finds its folder without looking at `USERPROFILE`, so a trial with another home would otherwise reach the real one.
- `~/.ccc/server/sessions/archived-talks.json` keeps what was archived or restored in CCC: tool, ID, time, and whether the tool did it too. No names.
- A session that is archived while it runs keeps its conversation until it ends. An ended session follows its tool whenever the conversations are read, which happens every minute while the page is visible. Sessions that were archived before CCC did this stay as they were.

## Closing

- "닫기" asks only while something works, waits or has just finished. An agent and a shell are treated the same.
- The session leaves the list at once and its program ends after 30 seconds (`closing.ts`). Until then "되살리기" brings back the same process.
- The time is kept in `~/.ccc/server/sessions/closed.json`. A server that starts later ends what the one before had closed.
- Closed, left and completed sessions are under "지난 세션" with their output, until the user removes them.
- A session whose state is unknown is not closed. The user ends or removes it.

## After a restart

- When a server starts and the terminal owner is gone, `restoring.ts` opens again what ran then: a shell in its folder, Claude and Codex with their conversation. Name, pin and parent stay.
- Each session is tried once, and that is noted before (`restored.json`). A failure leaves it as "연결 유실", where the user can continue it.
- An owner that dies while the server runs restores nothing. That is a fault, and repeating it by itself could repeat its cause. The server notes what it saw as lost (`seen` in `restored.json`), so the next server leaves it alone too, unless the computer was restarted since.
- Not restored: what the user closed or completed, work that an agent or an automation started, sessions in containers, Antigravity, and what an earlier version of CCC left behind.
- No prompt is sent, also none that still waited: it stays below the conversation, and the user sends or drops it. The output of before is not kept.
- State files are flushed to the disk before they take their name, and their folder after that. A power cut leaves the old or the new file. Tested is only that all processes are killed at once, not a real power cut.
- A container that was killed keeps the files of its X server. `ccc-x11-bridge` asks the socket whether somebody serves it, not whether it is there.
- Setting: "다시 시작한 뒤 열려 있던 세션 복원", `sessions.restore`, on if missing.

Checks: `past-talks.test.ts`, `scripts/real-tests/past-talks.cjs` (files written as the tools write them, stand-ins for the tools), `program-status.test.ts`, `session-lifecycle.test.ts` (real owner and shells), `terminal-attached.test.ts`, `scripts/real-tests/terminal-session.cjs` (a real terminal, page and owner; what `ccc` runs inside is a stand-in), `scripts/real-tests/session-close.mjs` (real page; the restart is a stopped server and owner, not a real one).
