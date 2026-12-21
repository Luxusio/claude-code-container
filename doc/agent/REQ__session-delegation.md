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

Claude and Codex receive a session-scoped MCP server with spawn_agent,
list_child_agents, send_agent_message, read_agent_inbox, get_agent_result
and cancel_agent. The host operator can address any session in this project.
A session can contact its direct parent, children and operator-linked terminals. Peer links do not confer cancellation or result permissions. Only the owner and
operator can cancel a running child. The limit is three concurrent jobs.
A child runs one native CLI request. A later follow-up requires a new task.
Antigravity (agy) supports one-shot launches only and has no inbox or delegation adapter.
The graph records explicit delegation, not native CLI-internal subagents.

A2A SendMessage accepts one text part. A queued receipt does not confirm model
consumption. The terminal gets a bell, not keystrokes. A prompt-submit hook
retrieves messages when supported and trusted. Use read_agent_inbox if a hook
is unavailable. Preview is non-consuming. Retrieved counts measure reads,
not model comprehension. Sending a message does not initiate a paid turn.

## Verification and limits

The coordinator is loopback-only and per-project. Its registry is in memory.
Keep it running. It has no PTY replay, persistent task store, Agent Card or
remote A2A discovery. Stopping the host CLI is not proof that all detached
grandchildren in a shared container have exited. Session credentials assume
a trusted project and container, not isolation between processes of one UID.

The integration tests exercise real HTTP, MCP tools, A2A text decoding,
authorization, cancellation, idle heartbeats and the prompt hook. CCC pins the
session-flags hook to the hash of its static command and supplies no global
hook bypass. The host leaves persistent Codex hook trust unchanged.

## Local verification

On 2026-12-21 two linked CCC terminals running Claude Code 2.1.353 and Codex
0.174.0 sent distinct Korean messages in both directions via MCP. Each receiver
returned the unseen message on its next submission without calling an inbox
tool. The recipient's pre-existing Korean text survived the terminal bell.
An AppKit test field retained its marked Korean range during an operator send
and committed the final syllable. This test used explicit marked text. Physical
key events through the macOS input method in a graphical terminal remain
unverified. The initial idle stream disconnected after several minutes while
the inbox continued working. SSE comments now keep that stream active.
