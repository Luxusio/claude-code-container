# Remove CCC-owned Codex history repair

CCC now passes native Codex commands through once. The automatic resume wrapper,
scoped rollout migration, app-server metadata reconstruction and retry are
removed, together with their bundle and obsolete generated artifacts. Credential
access and ownership helpers use explicit operational assets and exclude native
conversation histories, SQLite databases/sidecars and unknown state. Existing user
data is preserved; explicit native administrative commands remain available.
This removes CCC intervention; it does not establish the cause of missing resume
entries or claim to repair upstream Codex history listing.

Known ceiling: disposable Linux permission/ACL fixtures do not certify actual
Windows Desktop filesystem behavior. No live conversation store was modified
for validation.
