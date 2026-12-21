# Session delegation

## User decisions

Adapt the ideas from Playground/CT inside CCC. Keep the implementation independent
of CT and Talos. A session may delegate as well as perform work. Agents need
explicit messaging and a graph of parent and child sessions. Terminals must
receive messages even while the user types.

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
| Antigravity | no channel | no, the user does it on the page | no |
| Shell | no channel | no, the user does it on the page | no |

A message to a runtime without a channel is refused with that reason and never
queued. A shell gets no agent key, so a program in it cannot act in its name.
Any session can be a parent. There is no orchestrator type.

## Messages

The sender chooses the message ID (`message_id`, the A2A `messageId`, or the
request ID of the page). The same ID with the same text and receiver is one
message, also after a server change. With other content it is refused. CCC
remembers the last 500 messages of a project. Older IDs are no longer protected.

| State | Known because |
| --- | --- |
| queued | CCC holds the message and stored it |
| received | the hook printed it for the CLI and confirmed that, or the MCP answer was written completely |
| processed, failed | the receiver said so with `report_agent_message` |
| undeliverable | the session ended, the link was removed, three days passed, or the text was lost |

Received does not mean that the model read or followed the message. If the
runtime fetched a message but the confirmation is missing, it stays queued and
the next delivery carries `repeated: true`.

Nothing is ever typed into a terminal. `ccc agent open` rings the bell. The page
gets a `message.changed` event with IDs and the state, without text. A message
starts no paid turn: an idle agent sees it with its next prompt.

### Why the queue is on disk

A message that was reported as queued must not vanish when the server is
updated. Its text is therefore stored in
`~/.ccc/server/messages/<project>.json`, readable by the user only, and removed
from there when it is received or can no longer arrive. The file is deleted when
nothing waits. Limits: 8,192 characters per message, 32 waiting messages per
session, 262,144 characters per project, three days (a weekend). The limit in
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
  outside of it unless the user allows that.

A child never gets more than its parent. Reducing a permission reduces all
sessions below at once. Running sessions continue. The user is not bound by
these limits, only by eight active children per project.

A link gives no access to results or cancelling. Only the parent and the user
have that.

## Children

`spawn_agent` starts a one-shot job or, with `mode: terminal`, an interactive
session that the user can open. A terminal gets its task as the first argument
of the CLI. Antigravity supports jobs only. `request_id` makes a repeated call
return the first child. Children run in the terminal owner. They survive the end
of their parent and of the server and keep their place in the tree. A message to
an ended parent is refused with a hint to use `notify_operator`, and the result
of a job stays available to the user.

## Limits

The coordinator is loopback-only and per project, so sessions of different
projects cannot exchange messages. There is no Agent Card or remote A2A
discovery. Stopping the host CLI is not proof that all detached grandchildren in
a shared container have exited. Session credentials assume a trusted project and
container, not isolation between processes of one UID. CCC pins the Codex
session-flags hook to the hash of its static command and supplies no global hook
bypass. The host leaves persistent Codex hook trust unchanged.

## Tests

`src/__tests__/messages-registry.test.ts` and `agent-coordinator.test.ts` cover
rules, HTTP, MCP and the hook. `scripts/real-tests/messages-delegation.mjs` uses
a real server, owner and PTYs, and stand-ins for the provider CLIs that run the
real hook command and MCP requests. It covers all runtimes, repetitions, a
server killed before and during delivery, ended parents, removed links and
unfinished Korean input. `scripts/real-tests/messages-panel.mjs` mounts the panel
in Chromium against such a server. The changed hook, the first argument of an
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
unverified. The initial idle stream disconnected after several minutes while
the inbox continued working. SSE comments now keep that stream active.
