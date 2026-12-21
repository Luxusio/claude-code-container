# Container worktree path protection

CCC keeps linked checkouts at their existing container paths. Host Git stays
responsible for worktree registration. Stop the project container before using
host Git to move, repair, remove or prune worktrees. Reopen the workspace
through CCC afterwards.

For each admitted linked checkout the launch plan requires these bind mounts.

| Target | Access | Purpose |
| --- | --- | --- |
| Checkout `.git` file | Read only | Portable link to its management directory |
| `worktrees/` at every planned common Git mount exposing it | Read only | Prevent sibling registration edits and pruning, including via the source alias |
| Active registration at its primary container path | Writable | Allow Git to update HEAD, index, locks and per-checkout state |
| Active `gitdir` and `.ccc-container-gitdir` | Read only | Both resolve to CCC's container backpointer file. The original host registration remains intact. |
| Active `commondir` | Read only | Preserve the link to shared Git state |

The launch verifier checks required destinations, sources and access modes.
A running container missing a guard or exposing it writable cannot be joined.
Save work in that session and recreate the container through the usual CCC
lifecycle. A source mount and checkout link claiming the same destination
also prevent launch.

These guards prevent accidental path edits through CCC's planned mounts.
Objects and refs remain shared and writable for ordinary commits. Another
host bind or access to a Docker daemon can expose other paths. This does
not isolate untrusted code.

## Reproduce

With a local image containing Git and sh, run the disposable integration test.

```sh
CCC_TEST_WORKTREE_IMAGE=ccc:latest node node_modules/vitest/vitest.mjs run src/__tests__/worktree-protection.test.ts
```

The test runs offline against two temporary worktrees. It commits in the
first, attempts file writes through both aliases and runs Git repair and
prune. It then compares host registration bytes, both checkouts' status
and the committed subject. Without the image variable, the mount planning
tests still run.
