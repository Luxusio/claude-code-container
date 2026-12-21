# Integrations: Jira, GitHub, GitLab

Optional. Without a connection nothing is polled and projects, sessions and Git work as usual. Settings are in the page under 연동.

## Rules

- **Mapping.** `src/integration/domain/mapping.ts` `decide()` turns an issue into project, repositories, base branches, CLI, profile and environment, or into a reason to wait. Manual start, watch, automation step and preview all call it. A connection may use other field names than the rest (`fields`), for example `milestone` for GitHub next to `fixVersions` for Jira.
- **Base branch.** A separate copy (`fork`) starts from the mapped base. A connected folder (`shared`) keeps its own branch: there the base is only the target of the merge request. A base that is missing or stands for several commits makes the issue wait, and the page offers the exact names. The choice is saved in the mapping.
- **Several repositories.** The main session starts in the first one and gets the others as further folders. Agents in Docker see one folder, so such a mapping waits.
- **One main session per issue.** `~/.ccc/server/integration/issues.json` links the issue to its session. The record and its request IDs are written before anything starts. After a crash or a normal stop the start continues with the same IDs. A server that ends writes nothing more. Cancelling a start without an answer first looks for its session. Delegated child sessions are not counted here.
- **Starting again.** The folders of the issue are used again while they are connected. Removed ones are prepared anew. If the mapping now says another base or kind of folder, the issue waits until the user chooses the earlier work or a new copy (`feature/AB-1-2`).
- **Waiting.** Mapping problems wait for the settings, or are looked at again every 5 minutes when no watch covers the issue. An automatic issue also waits when a container, login or remote repository is not ready. It is tried again every minute, once for all issues with the same plan. A manual start fails at once instead. Turning off or deleting a watch empties its queue.
- **Limit.** Issues that are starting or whose main session runs take a place. Default 3. A session that ended or was marked completed gives its place back. The rest waits in order.
- **Same assignment, same event.** The event ID consists of service address, issue key and account. A second assignment of the same issue to the same account has the same ID and starts nothing. Start it by hand.
- **Untrusted text.** Titles are shown as text only. The start command accepts `{{issue.key}}` and `{{issue.url}}`; the key is checked and the address is built from the connection.
- **Tokens** are in `secrets.json` (0600), each with the service and address it was entered for, and are never sent elsewhere. Changing the address deletes the token, ends running requests and keeps the issues. Requests stay under the configured https address, redirects are refused.
- **Merge requests.** Existing ones for the same source and target are looked up before creation and after a lost answer. A request goes only to the repository that the page showed.

## Extension contributions

| Extension | Adds |
| --- | --- |
| `jira` | issue tracker (Cloud, Server, Data Center) |
| `github`, `gitlab` | issue tracker, repository provider |
| `issue-work` | trigger `issue.assigned`; steps `issue.start`, `issue.merge-requests`, `merge-request.create` |

Cancelling or pausing an automation run takes its waiting issue out of the queue, unless the user or a watch wants it too. The record stays `dismissed` with its prepared folders. Only an automation that asks again, or the user, starts it.

The setting `connection` is the name or ID of a connection. It may be empty when only one fits. With several connections of one kind the repository search lists each of them.

`issue.merge-requests` takes only the issue key. Repositories, branches and targets come from the start of the issue. Folders it cannot propose are listed in `skipped` with the reason.

Talos is optional. Where it is installed, set the start command to `/talos:develop {{issue.key}}`.

## Checks

`npx vitest run src/__tests__/integration-*.test.ts` and `node scripts/real-tests/integration-server.mjs` after a build. Jira, GitHub and GitLab are loopback stand-ins in both, the second one also uses a stand-in `claude`. Repositories and Git are real. With `PW` and `BIN` it also drives the panel in Chromium.
