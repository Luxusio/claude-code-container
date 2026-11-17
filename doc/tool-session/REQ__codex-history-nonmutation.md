# Native Codex conversation storage ownership

Status: active, 2026-11-17.

## User requirement and provenance

User-explicit source: this troubleshooting conversation. The user asked:
“너 ccc상에서 sqlite db codex history막 건드리고 하는거 있냐?
그런 로직 있으면 싹 다 제거해”. CCC must stop initiating repairs or
modifications of native Codex conversation history and SQLite state.

## Required behavior

CCC launches the prepared native Codex invocation once, preserving arguments,
terminal input/output and the native exit result. Resume failures do not trigger
CCC migration, metadata reconstruction, history rewriting or automatic retry.
The former automatic resume recovery and its executable bundle are removed.
Explicitly requested native Codex administrative commands remain ordinary
user-selected invocations; their normal upstream behavior belongs to Codex.

Automatic credential access or UID/GID migration must not change conversation
file ownership, modes or ACLs. Selection uses explicit credential and private
operational assets; sessions, archives, memories, SQLite databases and sidecars,
history/index JSONL and unknown native state remain outside that selection.
Read-only accessibility diagnostics may report inaccessible state. CCC does
not repair that state as a consequence of an access failure.

Existing user data is preserved. Removing CCC recovery is not evidence that it
caused the reported missing entries, and does not claim to repair native Codex
resume listing. Authentication/configuration and private daemon runtime access
remain container integration responsibilities with existing identity fences.

## Verification

Use disposable Codex homes and fake executables. Assert one unchanged native
invocation and native failure propagation, with no migration or metadata RPC.
Assert excluded history/database bytes and filesystem metadata remain unchanged
when allowlisted credentials/private runtime assets require access repair.
Build and package checks ensure removed recovery modules are not shipped.
Never use live user history as a mutation-test fixture.
