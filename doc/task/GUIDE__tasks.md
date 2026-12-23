# Tasks

CCC keeps the tasks of each project. Agents register their work and report each finished step, and the user follows, changes and reopens it under **작업**. The reasons are in [the design](../architecture/DESIGN__next-stage.md#2-작업-기록-todo-보드).

## Rules

- An agent writes with `task_list`, `task_add` and `task_update` of the server `ccc_agent`. CCC writes down who called, from the key of the session.
- CCC tells a session with its first prompt when to register work, and with later prompts only which of its tasks are open: `briefing` in [briefing.ts](../../src/task/domain/briefing.ts). Claude and Codex do not ask the user before these three tools, see `unasked` in [native.ts](../../src/agent/adapters/native.ts). All other tools of CCC ask as usual.
- The agent decides itself that a task is done. It needs a result, and every step has to be finished or taken away first.
- Whoever changes a task names the revision that was read. If it changed meanwhile the change is refused, so nothing of the user is lost.
- A session changes tasks that it made or works on, that nobody works on, or whose session has ended.
- A task only names its session. Whether that runs, waits or asks is looked up when the task is shown: `shownState` in [task.ts](../../src/task/domain/task.ts).

| What is known | Shown as |
| --- | --- |
| The agent says that only the user can help | 확인 필요, until the user writes to the session |
| The session has an open question, or waits in its terminal | 확인 필요 |
| The session ended without reporting the end | 확인 필요 |
| Reported as done while a question of the session was open | 확인 필요, until that question is answered |
| The sessions cannot be read | as reported, with a remark |

- After a restart a task follows its session to the one that goes on with it.
- Work of a child session belongs to the task of its parent, if the parent has exactly one open task.
- A project keeps 300 open tasks, 50 of them of one session, and the last 300 finished ones.

## Page of one task

Work on the home page opens its task (`web/tasks/item.ts`): the pieces that the agent filled in, the result, the changed files, the steps, and a field that speaks to the session. CCC draws the title, the state, the steps and every button that does something. An agent only fills pieces, which are data and never HTML (`web/tasks/pieces.ts`).

A task without a session waits in **내 할 일** on the home page. **맡기기** opens a session for it, and the same request twice opens it once.

## Limits

- Registering depends on the agent. CCC never makes up a task from output.
- Antigravity has no tools of CCC, so it reports nothing.
- Titles and results can be read by every session of the project.
- An agent that started before this version of CCC has the tools only after its session was opened again.

## Tests

`task-records.test.ts` covers the rules with the real store and connection. After a build, `scripts/real-tests/tasks-page.mjs` checks the page and `scripts/real-tests/tasks-agents.mjs` asks the real Claude and Codex, which uses a little of their quota.
