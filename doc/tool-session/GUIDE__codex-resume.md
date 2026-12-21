# Native Codex resume boundary

The user explicitly requested removal of CCC-owned Codex history and SQLite
repair. [The owning requirement](REQ__codex-history-nonmutation.md) supersedes
the former automatic resume recovery behavior.

Container execution launches the prepared native Codex command once through
`src/container/composition/container-exec.ts` and the existing container command runner.
Arguments, terminal input/output and exit behavior follow that runner. A failed
resume does not cause CCC to inspect rollout errors, run migration, call thread
metadata APIs or retry the session. The repair implementation, bundle and old
recovery tests are deleted. Build assembly removes known obsolete generated
repair artifacts left by older incremental builds.

Native Codex may maintain its own data during a user-selected invocation.
Explicit administrative commands are still forwarded normally. CCC credential
and daemon access support uses explicit operational assets; conversation files,
SQLite state, memories and unknown data are excluded from automatic metadata
repairs. Read-only access diagnostics do not grant mutation authority.

Test disposable fixtures for single unchanged invocation and failure propagation,
unchanged history/database bytes and metadata, and removal of obsolete repair
artifacts from package output. Do not exercise repair against live user history.
