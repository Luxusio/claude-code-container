# Session API for the page

Post JSON to `<private address>/api` from the page's own origin. Errors are 409 with `{code, message, details?}`. See the [feature contract](../architecture/GUIDE__feature-contract.md) and [ownership](REQ__session-server.md). The older terminal, Git, usage and settings requests on the private address itself are gone. Only `list`, `read`, `reply` and `result` for coordinator notices remain there.

| Action | Input | Answer |
| --- | --- | --- |
| `projectList` | `archived?` | Projects with checkouts and `state`: ready, missing, replaced |
| `projectOpen` | `path` | The project of this folder, created if needed |
| `projectRename`, `projectArchive` | `project`, `name` or `archived` | The project |
| `checkoutConnect`, `checkoutRelink`, `checkoutDisconnect` | `project`, `checkout?`, `path?` | The project |
| `sessionList` | `project` | Sessions with `parent`, `refs`, `state`, `pid`, `agent?` |
| `sessionStart` | `project, checkout?, folder?, environment, runtime, profile?, parent?, client, cols, rows, requestId` | The session. The same `requestId` returns the same session. |
| `sessionRead` | `project, id, client, after, wait?` | `data, cursor, gap, missing?, owner, lease?, sequence?, state, cols, rows` |
| `sessionClaim` | `project, id, client` | `lease` |
| `sessionInput` | plus `data, lease?, sequence?` | `duplicate?`. Start at sequence 1 after each claim. |
| `sessionResize`, `sessionStop` | plus `cols, rows` or nothing, `lease?` | - |
| `sessionComplete` | `project, id, completed` | Marks the work, not the process |
| `eventList` | `after, wait?` | `events, sequence, gap` |
