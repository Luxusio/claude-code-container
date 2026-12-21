# Integrations: Jira, GitHub, GitLab

Optional. Without a connection nothing is polled and projects, sessions and Git work as usual. Settings are in the page under 연동.

## Rules

- **Mapping.** `src/integration/domain/mapping.ts` `decide()` turns an issue into project, repositories, base branches, CLI, profile and environment, or into a reason to wait. Manual start, watch, automation step and preview all call it.
- **One main session per issue.** `~/.ccc/server/integration/issues.json` links the issue to its session. The record and its request IDs are written before anything starts. After a crash the start continues with the same IDs. Delegated child sessions are not counted here.
- **Limit.** Issues that are starting or whose main session runs take a place. Default 3. A session that ended or was marked completed gives its place back. The rest waits in order.
- **Same assignment, same event.** The event ID consists of service address, issue key and account. A second assignment of the same issue to the same account has the same ID and starts nothing. Start it by hand.
- **Untrusted text.** Titles are shown as text only. The start command accepts `{{issue.key}}` and `{{issue.url}}`; the key is checked and the address is built from the connection.
- **Tokens** are in `secrets.json` (0600). Changing the address of a connection deletes its token. Requests stay under the configured https address, redirects are refused.
- **Merge requests.** Existing ones for the same source and target are looked up before creation and after a lost answer.

## Extension contributions

| Extension | Adds |
| --- | --- |
| `jira` | issue tracker (Cloud, Server, Data Center) |
| `github`, `gitlab` | issue tracker, repository provider |
| `issue-work` | trigger `issue.assigned`; steps `issue.start`, `merge-request.create` |

The setting `connection` is the name or ID of a connection. It may be empty when only one fits.

Talos is optional. Where it is installed, set the start command to `/talos:develop {{issue.key}}`.

## Checks

`npx vitest run src/__tests__/integration-*.test.ts` and `node scripts/real-tests/integration-server.mjs` after a build. Jira, GitHub and GitLab are loopback stand-ins in both.
