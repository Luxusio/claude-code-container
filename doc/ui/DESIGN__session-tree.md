# Whose session it is

Asked for by the user on 2026-12-22: the left side shows only sessions of the user, and forks made by the user as a hierarchy. Sessions an agent started by itself, also with another CLI, are shown like subagents.

## Origin

- Every session records at its start who asked for it: `origin: "user" | "agent" | "automation"`. The server sets it from the way the request came in: the page is `user`, the agent endpoint is `agent`, a rule is `automation`. A client cannot choose it.
- `parent` alone says nothing about this. A session of an earlier version has no origin and stays on the left, so nothing disappears by an update.
- A terminal owner of an earlier version that still runs refuses `origin`, `forkOf`, `startFolder` (the identity of the folder that the session was started in) and `otherFolders` (the same for its further folders). The session is then started without them, and the server keeps them beside names and pins.

## Left side

- Listed: sessions of `user` and `automation`, and those without an origin. Indented below another: only forks the user made of it.
- Not listed: sessions of `agent`, and extra terminals the user opened inside a session; they are in that session's 터미널 tool.
- A row with work of its own shows one quiet line: `하위 작업 3`, and in yellow `답변 필요 1` if one of them waits, at any depth. Pressing it opens the list in the session.
- A session that ended stays listed while work below it still runs.
- If the session that asked is gone from the list, its running work is listed as a row `하위 작업` in its place. No running session may be out of reach.

## Work of a session

- The session view has a strip 하위 작업, closed to one line if nothing waits, absent if there is none. One card per child: name, tool, what it does now (states of DESIGN__work-first section 1), since when (`부터`, only if the beginning of that state is known; otherwise the start of the session as `시작`), and its result when it is done. Helpers inside the CLI (`subagents`) are in the same list, marked as such, without an open button, because CCC has no terminal for them.
- A card opens the child in the same place, with a path back: `부모 이름 › 자식 이름`. Children of children are cards there.
- Actions of a card: 열기, 중지, 왼쪽에 표시. The last one lists it on the left from then on (`sessionPin`), and can be taken back.
- Notices, the number in the tab title and ⌘K include these sessions. The session relations page shows everything as before.
- Stopping a session says how many of its children go on, as today.

## Fork

- `포크` on a session of the user starts a new session of the same tool, place and folders, with the conversation up to now where the CLI can do that, below the original. The original goes on unchanged.
- Offered only if the conversation is known and the CLI has a documented way to fork it; otherwise the button says why not. Both sessions work in the same folder; the dialog says so and offers a new working copy instead.

Commands, read in the official documentation on 2026-12-22 and not run with a real CLI:

- Claude Code: `claude --resume <id> --fork-session` makes a new session ID and leaves the original alone.
- Codex: `codex fork <id>` opens a new chat and keeps the original transcript. Whether options before `fork` work as before `resume` is not documented.
- Antigravity: only `/fork` inside a session, so the button says why it cannot be used.
