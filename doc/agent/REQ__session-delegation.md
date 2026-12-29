# Session delegation

## User decisions

Adapt the ideas from Playground/CT inside CCC. Keep the implementation independent
of CT and Talos. A session may delegate as well as perform work. Agents need
explicit messaging and a graph of parent and child sessions. Terminals must
receive messages even while the user types.

Sessions of different projects must be able to message each other as well
("다른 프로젝트의 세션끼리도 보낼 수있어야지", 2026-12-27).

## Observations

CT keeps process ownership outside the UI, grants bounded operations to a
caller, and records explicit delegation edges. Its native PTY does not accept
structured follow-ups. A running managed sender is required. CT supports
managed Codex and Antigravity. This observation does not establish Gemini CLI support.

## Design

The host owns the project and credentials. Each session receives a scoped
capability. Use the official A2A SDK for message representation and MCP for
tool discovery. Commands and projects are selected on the host. Deliver inbound
messages through an inbox and supported prompt hooks. Never synthesize Enter
or replace a user's prompt. Distinguish queued, retrieved and task completion.

## Running the first implementation

Use the same real project directory for all commands. Start the coordinator
only in trusted projects. Managed children inherit normal CCC flags and can
write to that working tree. Coordinate edits before delegating.

```sh
ccc agent serve                     # Keep this terminal open
ccc agent open claude               # In a second terminal
ccc agent open codex                # In another terminal
ccc agent list
ccc agent link SESSION_ID OTHER_ID   # Allow two-way messaging
ccc agent unlink SESSION_ID OTHER_ID
ccc agent send SESSION_ID '리뷰 결과 확인 부탁해'
ccc agent preview SESSION_ID        # Read without consuming
ccc agent spawn codex 'Review the changes. Do not edit.'
ccc agent result CHILD_ID
ccc agent cancel CHILD_ID
ccc agent graph                     # Mermaid
```

The same coordinator serves the page. Select a session and open "메시지" in its
toolbar. The page can also create a child for a session that cannot ask for one.

## What each runtime can do

| Runtime | Receives messages | Creates children itself | Reports its own sub-agents |
| --- | --- | --- | --- |
| Claude | prompt hook, `read_agent_inbox` | yes, MCP | yes, SubagentStart and SubagentStop hooks |
| Codex | prompt hook, `read_agent_inbox` | yes, MCP | no |
| OpenCode | its plugin of CCC, `read_agent_inbox` | yes, MCP | yes, by its plugin |
| Antigravity | typed into its terminal while it rests, see [threads](DESIGN__main-and-threads.md#antigravity) | no, the user does it on the page | no |
| Shell | no channel | no, the user does it on the page | no |

A message to a runtime without a channel is refused with that reason and never
queued. A shell gets no agent key, so a program in it cannot act in its name.
Any session can be a parent. There is no orchestrator type.

## Messages

The sender chooses the message ID (`message_id`, the A2A `messageId`, or the
request ID of the page). The same ID with the same text and receiver is one
message, also after a server change. With other content, or for a receiver in another
project, it is refused. CCC
remembers the last 500 messages of a project. Older IDs are no longer protected.

| State | Known because |
| --- | --- |
| queued | CCC holds the message and stored it |
| received | the hook printed it for the CLI and confirmed that, or the MCP answer was written completely |
| processed, failed | the receiver said so with `report_agent_message` |
| undeliverable | it was never handed over: the session ended, the link was removed, three days passed, or the text was lost |
| unconfirmed | one of these happened after the runtime had fetched it. Nobody knows whether it was read |

Received does not mean that the model read or followed the message. If the
runtime fetched a message but the confirmation is missing, it stays queued and
the next delivery carries `repeated: true`. A late confirmation or a report of
the receiver still settles an unconfirmed message.

An answer of the user to a question counts as delivered in the inbox at the same
moment as the message counts as received, and this is stored first. An answer
that was only fetched when its session ended is shown there as unclear, not as
unread. The user can then send it again, and it carries `repeated: true`.

If the state cannot be stored, a new message or job is refused with `unavailable`.
Nothing was started or sent.

The graph takes its lines between sessions from these stored messages, without
those of the user and without CCC's own notices.

The CLIs show the model only a preview of long hook output: Claude Code above
10,000 characters, Codex above 2,500 tokens of four bytes. One delivery
therefore stays below 9,800 characters or bytes. The user's messages come first,
then the oldest. The rest stays queued, and the text asks the model to call
`read_agent_inbox`, which returns long messages one at a time. A long message
that does not fit the hook at all, such as more than about 3,000 Korean
characters for Codex, reaches the model only this way.

The delivered text says that CCC sets `from`, that `operator` is the user, and
that every other sender is untrusted.

Nothing is ever typed into a terminal, except for Antigravity, which has no other way in and whose terminal
is used only while it rests and holds nothing that the user began. `ccc agent open` rings the bell. The page
gets a `message.changed` event with IDs and the state, without text. A message
starts no paid turn: an idle agent sees it with its next prompt. There are two exceptions:
between the main conversation of a project, its threads and the main agent, see
[waking](DESIGN__main-and-threads.md#깨우기), and the end of a session's own jobs, see
[asking other AIs](#asking-other-ais).

### Between projects

A link can also lead to a session of another project. The user makes and removes it in
the panel of either session, or with `ccc agent link`. It allows messages in both
directions and nothing else: no results, no cancelling, no children in the other project.
Nobody can link the main agent, because it hears only the user.

There is still one coordinator per project, and all of them run in one server.
`src/agent/application/outside.ts` is what they ask of each other.

- A message is stored only in the project of its receiver, with its state, its text and
  its limits. The sender's side reads it there. So there is never a second copy that
  could say something else. The 65,536 characters of one session count over all projects.
- Each project stores its own side of a link, as the ID of the other session in `peers`.
  A link exists only while both sides name each other. So one side that is stored is
  enough to end it, also after a crash.
- After a crash between the two saves, `reconcile` removes the side that is left over. If the
  user had removed the link, it also withdraws what waits behind it. What an ended session
  had sent still arrives.
- The receiver gets `project`, the name of the sender's project, and is told that the
  sender does not work in its folders. `list_child_agents` shows it as well.
- While the other project cannot be reached, for example because its folder is gone, sending is
  refused with `unavailable`, and the link can still be removed.

The stored format is the same as before. An earlier CCC ignores such a link.

### Why the queue is on disk

A message that was reported as queued must not vanish when the server is
updated. Its text is therefore stored in
`~/.ccc/server/messages/<project>.json`, readable by the user only, and removed
from there when it is received or can no longer arrive. The file is deleted when
nothing waits. Limits: 8,192 characters per message and three days (a weekend).
For one receiver, 8 messages of one session and 32 of all sessions can wait. One
session can have 65,536 waiting characters, all sessions of a project 262,144.
The user has separate room of 32 messages per receiver and 262,144 characters,
so no session can block an answer. CCC's notice that a child ended always fits.
If it cannot be stored at that moment, it waits in memory and CCC tries again
every 2 seconds. Any other message is refused then, because its sender can repeat it.
Message IDs that start with `ended:` are reserved for it, and those that start with
`answer:` for the answers to questions. An agent knows the ID of its own question,
so the answer must not depend on nobody else using that ID. The limit in
time is applied by a running server. States, IDs and a checksum stay in the
coordinator state without the text. The page shows delivered texts only while
the server that delivered them runs. Tasks and results are not stored.

## Permissions

Two separate permissions, both shown and changed in the panel:

- Messages: a link between two sessions. A child is linked with its parent from
  the start and this link can be removed too. Removing a link also withdraws
  messages that were not read yet.
- Creating: on or off, generations below (at most 3), children at the same time
  (at most 8, initially 3), runtimes and environments. Initially a session may
  only use its own environment, so an agent in a container cannot start a child
  outside of it unless the user allows that. The environment of a child is
  determined before it is registered, also below a shell. If it is not known,
  the session may not create anything.

A child never gets more than its parent. Reducing a permission reduces all
sessions below at once. Raising it again does not widen existing children.
The user cannot give a child more than its parent has either: the rest is left
out, and the panel says so.
Running sessions continue. The user is not bound by
these limits, only by eight active children per project.

One session can start at most 10 sessions within a minute, so that short jobs in
a loop stop early. The refusal says that nothing was started and when to try
again. Repeating a request ID starts nothing and does not count. While a terminal is still
being opened, the repetition waits for the same outcome. The count is in
memory and begins anew with the server.

A link gives no access to results or cancelling. Only the parent and the user
have that.

## Children

`spawn_agent` starts a one-shot job or, with `mode: terminal`, an interactive
session that the user can open. A terminal gets its task as the first argument
of the CLI, in OpenCode 2 through its plugin. OpenCode supports terminals only. `request_id` makes a repeated call
return the first child. A child works in the folders, environment and profile of its
parent, also with several folders and after the parent ended: the coordinator
keeps these IDs and names, because the terminal owner forgets ended sessions. If
the place of a parent is unknown, such as one that ended under an earlier
version, the child is refused. Below an agent that the user opened with `ccc agent open`,
a child uses the first folder and the profile of the server, through the ordinary command. In Docker it joins the container that already
runs, or is refused, also below a parent that works in a subfolder, which has no
container of its own. An account that was chosen for it is released if it does not
start, also if that becomes known later. A refused request started nothing and can be repeated
with the same ID. If the server ended while a terminal was being opened and the
terminal owner does not know it, the child is `unknown`, the parent is told, and
a repetition is refused until the caller chooses a new ID. If the terminal owner did not confirm the start of a job, CCC asks the owner
what became of it. A job that was opened is followed like any other. One that never was has failed, and one that nobody can tell about is `unknown`. A terminal whose start was not confirmed is `unconfirmed` until the
terminal owner says that it opened, or that it did not and never will. Until then a repetition is refused as uncertain and
the page shows its state as unknown. Afterwards the repetition returns the child, or opens it. Children run in the terminal owner. They survive the end
of their parent and of the server and keep their place in the tree. A message to
an ended parent is refused with a hint to use `notify_operator`, and the result
of a job stays available to the user.

Other parts of CCC, such as a rule, start work without a parent through
`context.services.delegation`. See `doc/architecture/GUIDE__feature-contract.md`.

## Asking other AIs

The user wants to say in a conversation that other AIs should be asked too, and to get
their answers put together there ("그냥 A2A를 통해서 자연스럽게 사용 가능하도록 하는걸 의도했어", 2026-12-29).
There is no screen or feature of its own for this. The AI of the conversation does it with two tools:

- `ask_agents` gives the same question to Claude, Codex and Antigravity, each as a job
  below this session with the limits of every other child. One that cannot be asked is named with the
  reason, and the others are asked all the same. The same `request_id` asks nobody twice.
- `get_agent_result` has each answer, or why there is none, in the words of its CLI. With `wait` it
  stays open for up to 45 seconds, for a session that CCC cannot wake.

These jobs only answer. Claude runs with `--permission-mode=dontAsk` and without its tools for changing
files, Codex with `--sandbox=read-only`, also in a container, and on Windows with `windows.sandbox="unelevated"`, without which it refuses every command there. Antigravity has no such option.
A command that the user has allowed Claude before can still run. Because of this neither tool asks for permission.
They can start no sessions themselves. No inbox entry tells of their end, because the conversation does.

When those that were asked one question have answered, an idle session goes on by itself. One question does not wait for
another, and after 90 seconds the answers that are there do not wait for the rest: whoever takes longer is told in a later turn.
The answers get a turn of their own. If the user writes just then, they come right after that turn, because beside other words
they would be passed over. They count as heard only once `get_agent_result` was asked for them, so a turn that broke off is
begun once more. An end that it has learned already, through `get_agent_result` or because it cancelled the job, starts no turn.
After 20 such turns it waits until the user writes there again, also the session of an automation, whose
user then has the question about a task without a result. After those turns, and where the user has turned off that the main conversation goes on by itself, `ask_agents` tells it to wait for the answers in the same turn. The main conversation does not take a thread that waits for its jobs for one that stopped without a report.

While others still work, the session counts as working, and its conversation names them. "그만 기다리기" ends
those that only answer a question, and no work that may be changing files. Those that have answered are told all the same.

The questions go along with the conversation: a session that continues it, also after a power failure, takes them over and hears
of every answer that was not read. Answers are kept in `~/.ccc/server/reports/` until the session is forgotten or removed.
What was interrupted is told as that. One whose program is missing is named at once. Antigravity waits for ever for a sign-in
where nobody can make it, so CCC ends such a run when it writes the address of the sign-in, also among its errors, and says so. Claude tries three times
instead of ten after an error of its service, unless the user has set `CLAUDE_CODE_MAX_RETRIES`.

A question can have 30,000 characters, on Windows 20,000. Of an answer with more than 32,768 the middle is left out.

`scripts/daily/B16-ask-several.mjs` does this with the real Claude Code and Codex, stand-in models and a stand-in `agy`, `B16-container-ask.mjs` from inside of a container.
The first passes on Linux, on Windows and on an Intel Mac. On Windows the asked Codex reads in its
own `unelevated` sandbox, which refuses writing.
Not tried: containers on Windows or a Mac, real models, a real `agy`. Whether Google's terms allow another program to call a signed-in `agy -p` has no
official answer ([question](https://discuss.ai.google.dev/t/is-a-local-single-user-orchestrator-allowed-to-invoke-the-official-agy-p-cli/179013)).

## Limits

A terminal of `ccc agent open` tells the server when it ends, also when its window
is closed. If it could not, for example after SIGKILL, the server notices within
seconds that nobody listens and the process is gone, and closes the session.
It also tells in which connected folder it was opened, so the page and the check
before a folder is removed show it there. A client of an earlier version does not
tell it. Its place counts as unknown.

The coordinator is loopback-only. There is no Agent Card or remote A2A
discovery. Stopping the host CLI is not proof that all detached grandchildren in
a shared container have exited. Session credentials assume a trusted project and
container, not isolation between processes of one UID. CCC pins the Codex
session-flags hook to the hash of its static command and supplies no global hook
bypass. The host leaves persistent Codex hook trust unchanged.

If the state cannot be stored, for example because the disk is full:

- A session is not opened, and a new link or a wider permission is refused with
  `unavailable`.
- Removing a link and narrowing a permission apply at once. The answer is
  `not-saved`, and the page says so. If the same change also widens something,
  that part is left out.
- The server tries to store again every 2 seconds. If it is killed before that
  succeeds, the next one may bring the removed link or permission back.

## What an agent is doing

CCC passes one more constant hook to Claude Code and Codex. It posts the name of
the event, and the type of a notification, to `/activity` of the coordinator.
`src/agent/domain/activity.ts` holds the rules. An open question from
`notify_operator` counts as waiting until it is answered or the user gives the
session a prompt. Jobs report only such questions. For a tool the hook also sends a
hash of its name and input, never the input. A session that waits because of one tool
goes on waiting while other tools or helpers end beside it. The state is saved with the
coordinator. While no server runs, events are lost. A new server therefore does
not take over `working`: the session shows only that it runs until the next event
says more. The other states change only when the user types, so they stay.
Background hooks have no fixed order, so two events within a moment can arrive
swapped on a very busy computer. The next event corrects that.

The hook runs in the background, gives up after two seconds and prints nothing,
so it decides nothing. Neither CLI offers the background for `Interrupt`; it runs
there with a limit of two seconds.

Of a prompt only the first line leaves the CLI, at most 200 characters, and only
if CCC answers that the session has no name yet. `src/agent/domain/name.ts`
makes the name or refuses a line that could hold a secret. Names are in
`~/.ccc/server/sessions/names.json`. `sessions.nameFromPrompt: false` in the
settings turns this off.

Codex runs a hook only with its trusted hash. The documents do not describe it.
CCC follows `codex-rs/hooks/src/engine/discovery.rs` of 2026-12-22: SHA-256 of
the event label and the normalized handler as JSON with sorted keys. Codex
0.169.0 lists all eight hooks as trusted (`hooks/list` of `codex app-server`,
2026-12-28). None of them ran in a real Codex yet. Claude Code versions
that do not know an event skip it; very old ones ignored all settings then.

`agent-activity.test.ts` runs the real hook commands against a coordinator, and
`scripts/real-tests/web-attention.cjs` runs them from stand-in CLIs in a browser.

## Tasks of an automation

Agent blocks of an automation run in ordinary sessions, because the user wants to see them and take part ("그리고 AI Session자동으로 실행해서 그냥 자동으로 메세지 넣어주면 되잖어", 2026-12-23).

- The record of such a session has `assigned`: the wanted values and how far it got, never the task or the result. The result is in `~/.ccc/server/reports/<session>.json` until the session is forgotten or removed.
- Only this session gets the tools `finish_task` and `ask_user`, one more Stop hook, and the permission to call these tools without a question. They only tell CCC something.
- The user decides what matters and the agent the rest ("아키텍처적인 결정 필요한거면 사용자한테 확인 받도록 하고", 2026-12-23). While a question is open the Stop hook waits up to seven days. The CLI keeps text that the user sends meanwhile until the hook ends, so an Enter in the terminal ends the waiting. An answer too long for the hook ends it too, with the request to call `read_agent_inbox`.
- The Stop hook asks CCC. CCC answers once with a reason to go on, as both CLIs document it for this hook. After that it asks the user.
- If the terminal of a cancelled task cannot be ended, CCC tries again every 30 seconds until it is gone.
- A child that one session gives to another as a `job` still runs without a terminal.

`agent-task.test.ts` runs the real hook commands and the tool from a stand-in CLI. The real CLIs were not run.

## Tests

`agent-walk.test.ts`, `terminal-walk.test.ts` and `operations-walk.test.ts` let random steps, failed saves
and crashes happen in any order and check after each one that every promise
still holds. A failure names the few steps that lead to it. The normal run
always uses the same steps. `SEED=7 WALKS=5000 npx vitest run src/__tests__/agent-walk.test.ts`
looks for something new.

`agent-projects.test.ts` does the same with three projects whose disks fail one by one.
`scripts/real-tests/messages-projects.mjs` runs two projects with a real server, terminals and
the hook of Claude, also on Windows, with stand-ins for the CLIs. The changed text for the model has not been
read by a real one.

`src/__tests__/messages-registry.test.ts` and `agent-coordinator.test.ts` cover
rules, HTTP, MCP and the hook. `scripts/real-tests/messages-delegation.mjs` uses
a real server, owner and PTYs, and stand-ins for the provider CLIs that run the
real hook command and MCP requests. It covers all runtimes, repetitions, a
server killed before and during delivery or while a child opens, refused and
repeated children, the output limits of the CLIs, ended parents, removed links
and unfinished Korean input. `messages-inbox.test.ts` joins it with the inbox of the
user. `messages-work.test.ts` runs delegated work with a real terminal owner and a
stand-in CLI, container and account. `scripts/real-tests/messages-panel.mjs` mounts the panel
in Chromium against such a server, and `messages-page.mjs` opens it in the page next
to all other panels. The output limits come from the Claude Code
documentation and the Codex source (December 2026). The changed hook, the first argument of an
interactive child and the sub-agent hooks have not been run with the real CLIs.

## Earlier check with the real CLIs

This was measured with the hook before it confirmed deliveries.

On 2026-12-21 two linked CCC terminals running Claude Code 2.1.353 and Codex
0.174.0 sent distinct Korean messages in both directions via MCP. Each receiver
returned the unseen message on its next submission without calling an inbox
tool. The recipient's pre-existing Korean text survived the terminal bell.
An AppKit test field retained its marked Korean range during an operator send
and committed the final syllable. This test used explicit marked text. Physical
key events through the macOS input method in a graphical terminal remain
unverified.
