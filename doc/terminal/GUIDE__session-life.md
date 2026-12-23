# The life of a session

Requested by the user on 2026-12-23: sessions behave as in the terminal application Rex.

## What it shows

Only what the user may act on has a mark in the list: working, waiting for an answer, ready, failed, unknown. A session that rests has none.

A program in a shell can say its state with OSC 7501 (`ESC ] 7501 ; state=working ESC \\`), read by `src/terminal/domain/program-status.ts`.
States: `idle`, `working`, `done`, `blocked`, `error`, `clear`. Parts of a program use `id=a/b`. The answer to `?` names the states.
The terminal owner keeps this in memory only. The page learns of it with its next reading of the list. `msg` and `progress` are not shown.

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
- No prompt is sent. The output of before is not kept.
- Setting: "다시 시작한 뒤 열려 있던 세션 복원", `sessions.restore`, on if missing.

Checks: `program-status.test.ts`, `session-lifecycle.test.ts` (real owner and shells), `scripts/real-tests/session-close.mjs` (real page; the restart is a stopped server and owner, not a real one).
