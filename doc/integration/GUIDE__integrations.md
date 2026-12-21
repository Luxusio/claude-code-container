# Integrations: Jira, GitHub, GitLab

Optional. Without a connection nothing is polled and projects, sessions and Git work as usual. Settings are in the page under 연동.

## Rules

- **Mapping.** `src/integration/domain/mapping.ts` `decide()` turns an issue into project, repositories, base branches, CLI, profile and environment, or into a reason to wait. Manual start, watch, automation step and preview all call it. A connection may use other field names than the rest (`fields`), for example `milestone` for GitHub next to `fixVersions` for Jira.
- **Base branch.** A separate copy (`fork`) starts from the mapped base. A connected folder (`shared`) keeps its own branch: there the base is only the target of the merge request. A base that is missing or stands for several commits makes the issue wait, and the page offers the exact names. The choice is saved in the mapping.
- **Several repositories.** The main session starts in the first one and gets the others as further folders. Agents in Docker see one folder, so such a mapping waits.
- **One main session per issue.** `~/.ccc/server/integration/issues.json` links the issue to its session. The record and its request IDs are written before anything starts. After a crash or a normal stop the start continues with the same IDs. A server that ends writes nothing more. Cancelling a start without an answer first looks for its session. Delegated child sessions are not counted here.
- **Starting again.** The folders of the issue are used again while they are connected. Removed ones are prepared anew. If the mapping now says another base or kind of folder, the issue waits until the user chooses the earlier work or a new copy (`feature/AB-1-2`).
- **Leaving the queue.** An issue for which folders were made keeps its record in the state `left`, so a later start continues in them. Others are removed.
- **Moved issues.** Asked for an old key, a service answers with the present one, and the record moves to it. Its earlier keys still find it, so a rule that began with the old one goes on. Before an unknown key is started, CCC asks for the issues it knows that are missing in the answer: all whose session runs, and the 20 newest others. Only the issue itself or a clear refusal (not found, no permission) answers that. After a server error, an unreadable answer or an extension error without a code nobody knows, so nothing new is started at this connection and the message names the issue that could not be checked. Automations and watches look again by themselves. GitHub redirects a transferred issue; only such a redirect within the configured address is followed. GitLab names only the ID of the new issue, so CCC finds it by its title. If that does not find it, because the title was changed, the token cannot see it or GitLab refuses the search, CCC recognises the new issue by its ID as soon as somebody starts it, and refuses to start the old one, which is closed. After two moves in a row that both changed the title it counts as a new issue. A list of issues leaves out the closed remains of moved ones.
- **Waiting.** Mapping problems wait for the settings, or are looked at again every 5 minutes when no watch covers the issue. An issue also waits when a container, account, login or remote repository is not ready, or when the session history of the project is full, whoever started it. It is tried again every minute, once for all issues with the same plan. A separate copy without its container holds back only itself. Turning off or deleting a watch empties its queue, also of issues that the user had looked at again. After a change of the settings, issues without a free place wait only for a place.
- **Accounts.** An ended login or a used-up limit makes the issue wait. When only the renewal of a login failed, it is tried again and nobody has to log in.
- **Refused questions.** No answer, a refused token and a request limit stop the questions to the connection for this round. Any other failure concerns one issue, and the next one is asked.
- **Notices.** The inbox gets a reason once. The same result of another attempt is no news. One notice stands for all issues of a project that wait for the same program, container, remote repository or account. One notice per connection tells that a token was refused or is missing, or that the extension is turned off, when issues or a watch wait for it. An automation tells about the account, places and connection of its own issues.
- **Taking back.** An automation that is cancelled or paused marks its issue `withdrawn`. A waiting one becomes `dismissed`. A start under way keeps the mark, reads it directly before it would open a session and then ends as `dismissed`, also after a restart. Every save of a start goes through one function that keeps what others stored meanwhile: who wants the issue, the mark and its other keys. If the user or another run asks for the issue before the start noticed, the mark is removed. After the user pressed a start button no automation can take the issue back, also when it still waits: it is his (`origin: manual`), and the queue starts it without the run. Only an issue of a watch stays with its watch while it waits. An issue that is asked for again after it was taken back gets its earlier place in the queue.
- **Waiting for a mapping in an automation.** Such an issue does not hold a place of its rule. When the settings fit, the queue hands it back to its run (`dismissed`, `withdrawn`) instead of starting it. The run asks again when it has a place.
- **Session names.** A session is called after the key and title of its issue, for example `AB-1 Login fails · Claude 3`.
- **Limit.** Issues that are starting or whose main session runs take a place. Default 3. A session that ended or was marked completed gives its place back. The rest waits in order.
- **Same assignment, same event.** The event ID consists of service address, issue key and account. A second assignment of the same issue to the same account has the same ID and starts nothing. Start it by hand.
- **Untrusted text.** Titles are shown as text only. The start command accepts `{{issue.key}}` and `{{issue.url}}`; the key is checked and the address is built from the connection.
- **Tokens** are in `secrets.json` (0600), each with the service and address it was entered for, and are never sent elsewhere. Changing the address deletes the token, ends running requests and keeps the issues. Requests stay under the configured https address, redirects are refused.
- **Merge requests.** Existing ones for the same source and target are looked up before creation and after a lost answer. A creation without an answer is not sent again by itself. If the request does not appear within 4 seconds, the run asks the user, and `다시 확인` only looks. The same button in the page looks again under the same request ID; closing and opening the merge requests of the issue starts a new attempt. After a server stopped in the middle of a creation, GitHub and GitLab are asked again, because they refuse a second open request themselves. For an extension the user decides. A request goes only to the repository that the page showed.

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
- Merge requests need `findMergeRequest`. Without a way to look first, a lost answer could end in a second one. After an error without a clear refusal the creation counts as unanswered.
- The same key at the same address is the same issue, also in two connections or after a connection was removed and added again. Records of a removed connection go on with another one of the same address. This also holds for the built-in services. Without an address among its settings each connection counts for itself.
- The repository search lists a connection as `<title> (<name>)`, or `<title> (연동)` when it has the name of the extension. Without a connection it lists the extension itself, which knows only the settings of the extension.
- While the extension is turned off its connections stay, and their watches continue when it is back.

While the issue service is away, `issue.start` answers with the state of the queued issue. For an issue that is not queued yet, and for `issue.merge-requests`, the run waits and looks again after a minute, or when the service allows it. A refused or missing token or an extension that is turned off is also shown in the inbox, also when the queue finds out. The same goes for a server error. The event `integration.issue` wakes a waiting run at once when its issue has started, failed, was given up, was moved to another key or waits for something else, for example after a part of the mapping was corrected.

`issue.merge-requests` handles the folders one by one: it creates the requests it can and only then waits for a repository whose connection cannot be used now. A connection of an extension that is turned off or gives no answer counts as that if it has the address of the repository. Otherwise it is only waited for when no request could be made, and the folder is noted as skipped with the reason. An extension that offered no repositories is never waited for. An issue that the service does not know ends the run as failed.

Cancelling or pausing an automation run takes its waiting issue out of the queue, unless the user or a watch had queued it. A start that is still under way opens no session any more. A session that is already open stays. The record stays `dismissed` with its prepared folders. Only an automation that asks again, or the user, starts it. If the rule names its connection by ID, only that connection is looked at. A name may have changed or belong to another connection now, so then every queued automatic issue with this key is taken back, and a run that still wants one asks again and keeps its place.

The setting `connection` is the name or ID of a connection. It may be empty when only one fits. With several connections of one kind the repository search lists each of them.

`issue.merge-requests` takes only the issue key. Repositories, branches and targets come from the start of the issue. Folders it cannot propose are listed in `skipped` with the reason.

Talos is optional. Where it is installed, set the start command to `/talos:develop {{issue.key}}`.

## Checks

`npx vitest run src/__tests__/integration-*.test.ts` and `node scripts/real-tests/integration-server.mjs` after a build. Jira, GitHub and GitLab are loopback stand-ins in both, the second one also uses a stand-in `claude`. Repositories and Git are real. `integration-connected.test.ts` uses the real extension, inbox, account, repository and automation features. With `PW` and `BIN` the script also drives the panel in the page of the server in Chromium.
