# Integrations: Jira, GitHub, GitLab

Optional. Without a connection nothing is polled and projects, sessions and Git work as usual. Settings are in the page under 연동.

## Rules

- **Mapping.** `src/integration/domain/mapping.ts` `decide()` turns an issue into project, repositories, base branches, CLI, profile and environment, or into a reason to wait. Manual start, watch, automation step and preview all call it. A connection may use other field names than the rest (`fields`), for example `milestone` for GitHub next to `fixVersions` for Jira.
- **Base branch.** A separate copy (`fork`) starts from the mapped base. A connected folder (`shared`) keeps its own branch: there the base is only the target of the merge request. A base that is missing or stands for several commits makes the issue wait, and the page offers the exact names. The choice is saved in the mapping.
- **Several repositories.** The main session starts in the first one and gets the others as further folders. Agents in Docker see one folder, so such a mapping waits.
- **One main session per issue.** `~/.ccc/server/integration/issues.json` links the issue to its session. The record and its request IDs are written before anything starts. After a crash or a normal stop the start continues with the same IDs. A server that ends writes nothing more. Cancelling a start without an answer first looks for its session. Delegated child sessions are not counted here.
- **Starting again.** The folders of the issue are used again while they are connected. Removed ones are prepared anew. If the mapping now says another base or kind of folder, the issue waits until the user chooses the earlier work or a new copy (`feature/AB-1-2`).
- **Leaving the queue.** An issue for which folders were made keeps its record in the state `left`, so a later start continues in them. Others are removed.
- **Moved issues.** Asked for an old key, a service answers with the present one, and the record moves to it. Its earlier keys still find it, so a rule that began with the old one goes on. Before an unknown key is started, CCC asks for the issues it knows that are missing in the answer: all whose session runs, and the 20 newest others. While the service does not answer that, nothing is started. GitHub redirects a transferred issue; only such a redirect within the configured address is followed. GitLab names only the ID of the new issue, so CCC finds it by its title. If the title was changed or the new issue is not visible to the token, it counts as a new issue.
- **Waiting.** Mapping problems wait for the settings, or are looked at again every 5 minutes when no watch covers the issue. An issue also waits when a container, account, login or remote repository is not ready, or when the session history of the project is full, whoever started it. It is tried again every minute, once for all issues with the same plan. A separate copy without its container holds back only itself. Turning off or deleting a watch empties its queue, also of issues that the user had looked at again. After a change of the settings, issues without a free place wait only for a place.
- **Accounts.** An ended login or a used-up limit makes the issue wait. When only the renewal of a login failed, it is tried again and nobody has to log in.
- **Refused questions.** No answer, a refused token and a request limit stop the questions to the connection for this round. Any other refusal concerns one issue, and the next one is asked.
- **Notices.** The inbox gets a reason once. The same result of another attempt is no news. One notice stands for all issues of a project that wait for the same program, container, remote repository or account. One notice per connection tells that a token was refused or is missing, or that the extension is turned off, when issues or a watch wait for it. An automation tells about the account, places and connection of its own issues.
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

Issue trackers and repository providers of installed extensions are further kinds of connections, named `<extension>/<id>`. A tracker and a provider with the same ID are one connection.

- The page asks for the `settings` of the contribution for each connection. Missing values come from the settings of the extension, then from the defaults. Secrets are in `secrets.json` and are deleted when an address among the values changes.
- Search, watch, mapping, start, automation and merge requests work like with the built-in services. Titles, keys, fields and addresses in the answers are checked like those of an outside service. Keys may contain letters, digits and `. _ - / #`.
- An answer without an error counts as complete: a queued issue that is missing in it leaves the queue.
- Merge requests need `findMergeRequest`. Without a way to look first, a lost answer could end in a second one.
- The same key at the same address is the same issue, also in two connections or after a connection was removed and added again. Records of a removed connection go on with another one of the same address. This also holds for the built-in services. Without an address among its settings each connection counts for itself.
- The repository search lists a connection as `<title> (<name>)`, or `<title> (연동)` when it has the name of the extension. The entry without an addition is the extension itself. It knows only the settings of the extension, not the address and token of a connection.
- While the extension is turned off its connections stay, and their watches continue when it is back.

While the issue service is away, `issue.start` answers with the state of the queued issue. For an issue that is not queued yet, and for `issue.merge-requests`, the run waits and looks again after a minute, or when the service allows it. A refused or missing token or an extension that is turned off is also shown in the inbox, also when the queue finds out. `issue.merge-requests` waits as well when the repository has no usable connection but one of a turned-off extension may be the right one. An issue that the service does not know ends the run as failed.

Cancelling or pausing an automation run takes its waiting issue out of the queue, unless the user or a watch had queued it. A start that is still under way opens no session any more. A session that is already open stays. The record stays `dismissed` with its prepared folders. Only an automation that asks again, or the user, starts it.

The setting `connection` is the name or ID of a connection. It may be empty when only one fits. With several connections of one kind the repository search lists each of them.

`issue.merge-requests` takes only the issue key. Repositories, branches and targets come from the start of the issue. Folders it cannot propose are listed in `skipped` with the reason.

Talos is optional. Where it is installed, set the start command to `/talos:develop {{issue.key}}`.

## Checks

`npx vitest run src/__tests__/integration-*.test.ts` and `node scripts/real-tests/integration-server.mjs` after a build. Jira, GitHub and GitLab are loopback stand-ins in both, the second one also uses a stand-in `claude`. Repositories and Git are real. `integration-connected.test.ts` uses the real extension, inbox, account, repository and automation features. With `PW` and `BIN` the script also drives the panel in the page of the server in Chromium.
