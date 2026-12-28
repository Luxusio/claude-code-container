# Automation: event, condition, steps

A server offers automations only if it was started with `CCC_AUTOMATION=1` (`src/server/composition/features.ts`, for the page `web/app/offered.ts`).

A rule is one JSON document. The form and the code view edit the same document, and a `code` step keeps its source as written. Types: [rule.ts](../../src/automation/domain/rule.ts), [run.ts](../../src/automation/domain/run.ts).

## Rules

- A draft can change. Applying it adds an immutable version and turns the rule on. With `enabled: false` it only makes the version ready, so the user can try a rule that is off (`automationStart` with `off: true`). Only the page asks for that; an event, an extension or the CLI never starts a rule that is off. A run keeps the definition it started with. What a rule is in changes only in `nextRule` (`domain/rule-state.ts`): every use sends it an event and stores the result.
- Code runs only after its source and its granted operations were reviewed. Any change to either needs a new review. Imported rules start as drafts without a review.
- `{{issue.key}}` reads the event data, `{{steps.<id>.<name>}}` an earlier result, `{{event.id}}` the event. Values are inserted once. In a text that starts with `/`, a value must be a single word, and the whole name of the command must be written before the first value.
- A step that works in a project cannot be used in a rule for every project if its trigger names none (schedule, webhook, issues). A start by hand asks for the project.
- **Projects the user allows.** `session.start`, `session.delegate`, `repository.prepare` and `issue.start` open sessions and run commands, so they only work in a project with `trusted` in `projects.json`. The page asks once when the user turns on or starts a rule for such a project: the server refuses with `trust-needed`, `web/app/change.ts` asks through `web/automation/trust.ts` and sends the same request again, so no screen needs code for it, and the project page shows the switch. A rule for every project is asked about when it gets to one: its run waits with `cause: "trust"`. Taking it back stops a run before its next such step, not a job that works already. Only the request `projectTrust` of the page sets it: no step, plugin or agent has a way to it.
- Conditions may be nested (`all`, `any`, `not`). `not` holds if its tests do not all hold.
- `failed` is a second list of steps. It runs once after the run failed, with `{{failure.step}}`, `{{failure.title}}` and `{{failure.message}}`. If it fails itself, nothing follows.
- `events.count` tells how many events of the rule came lately, `time.check` whether it is a certain time of day or week. Both read `automation-events/<rule>.json`, or the clock. Of an event over 4096 characters only single values are kept: first those the rule compares, then those nearest to the top. If a step compares a value that had no room, it fails and names the value. A trial leaves such events out.
- An event that no part of this CCC publishes gives a warning, not an error, because outside programs may send their own.

## Triggers

- A rule fills in only settings that its trigger declares. An unknown setting, a value of another type or a secret in the rule is a problem, and the rule does not start.
- Saved secrets of a plugin belong to the address in its settings, or to the default address. While a rule names another address, its trigger does not run at all.
- What counts as an address: a setting marked `address: true` in the SDK, one with a name such as `baseUrl`, `host` or `hostname`, or a value with a scheme. A choice counts like a text, but only one that looks like a host name (`a.example`) needs a confirmation. A number and a switch count only with the mark. `address: false` excludes a setting.
- Any other text that differs from the settings of the plugin may still name a service, for example a site. The user confirms these values, like code, before a rule with such a plugin is turned on. If the settings of the plugin change afterwards, the trigger waits for a new confirmation.
- When the settings of a plugin change, its triggers end before its process gets the new values, and begin again with them.
- A trigger that cannot work is marked in the list, explained at the rule and told in the Inbox: at once if only the user can change it, after 30 minutes if it may pass, such as a service that gives no answer. The Inbox tells of a missing plugin after one minute. The notice closes when the trigger works again or the rule is turned off.
- The trigger `issue.assigned` looks its connection up in every round. A new, corrected or replaced connection counts at once.
- An event may say when it happened (`at`). One from before the rule was turned on starts nothing, so a service may be asked for what came while CCC was off. Events that a trigger without such a time reports before it says for the first time that all is well were there before. Up to 30 of them start and do not count as a sudden rush. If there are more, none starts and the Inbox asks once: all of them, or only what comes from now on. New events start meanwhile. CCC keeps only the IDs (`domain/first-look.ts`), and after a yes the trigger offers the events again. So a trigger of CCC itself has to say when it has looked.
- An event that could not be stored does not hold up the others. CCC tries it again with the next rounds, for five minutes.
- `issue.created` starts for each new issue of one project or repository, the oldest first, and looks back a week.
- An event may have 256 KB. A larger one starts nothing: a webhook gets 413, and the Inbox names the rule. The server does not read such a body, so nobody checked who sent it. The notice says that, there is one for each rule, and only an enabled webhook rule with a secret gets it.
- **Archived projects.** Nothing starts a rule of an archived project by itself, and its triggers do not run. The rule says so and the Inbox does not, because the user archived the project. A webhook gets 409. Runs that are open go on, and the user can still start one. When the project is back, the rule counts from then: what came meanwhile starts nothing (`resting` in the rule, event `rested`).

## Refused starts

[refusal.ts](../../src/automation/domain/refusal.ts) lists every code with which the start of a session or the preparation of a folder can be refused, for automations and for issues: wait for an event, try again, wait for the user, or final. Automations wait with the reason in all cases but the last one. Issues also wait after a final one that the mapping can correct. A code that is not in the table is a failure.

A step keeps its request ID while it waits. The operations store therefore carries a refused request out again when its cause can pass and `reconcile` finds that nothing was done.

## Agents

| Step | Use it when |
| --- | --- |
| `session.start`, 터미널 세션 열기 | The user goes on in the terminal. The run continues at once and gets no answer. |
| `session.delegate`, 에이전트에게 작업 맡기기 | A later step needs the result. The user can open the session meanwhile and take part. |

`session.delegate` uses `context.services.delegation`, so it has no mechanism of its own.

- Claude and Codex work in an ordinary terminal session. The text is the opening argument of the CLI, with one line behind it that names the tool `finish_task`. Text that starts with `/` gets no such line, because the command would take it as an argument. The answer is what the agent reports with that tool. Nothing is read from its output, and `claude -p` is not used.
- `skill` (`{plugin, skill}`, for the user's own ones only `{skill}`) calls one skill, and `prompt` is its input. The message begins with `/<plugin>:<command>` for Claude and `$<plugin>:<command>` for Codex. `skill` is the folder name, and the command comes from `skillList`. While the plugin is off or lacks the skill the run waits with `cause: "plugin"`. A skill that nobody can call fails. CCC cannot check the user's own skills: after an unknown name the CLI stays idle and the user is asked to look.
- Claude puts what follows a command into the text of the skill, and a skill may run that text in a shell (`` !`gh issue view $ARGUMENTS` ``). So only one line of plain words follows the command. Any other input stays in a private file, and the message tells the agent to read it with the tool `task_input` (`called` in `src/agent/domain/assignment.ts`). Codex passes on the message as it is.
- An AI block goes on in the conversation of the AI block that finished before it in the same run, if both name the same tool, environment, profile, account and folders. It waits until that session has ended, opens a new one with `--resume` and gives it the message. `fresh: true` starts anew, as for a review. If the earlier session is gone, the step fails, because its text may speak of what was said before. Antigravity always starts anew.
- `fields` names further values (text, number, yes or no, one of several). The tool then demands exactly these. A wrong value is refused and the agent can correct it. After five wrong reports the user is asked to look. An agent may report a yes or no as `unknown`. The run then asks the user, and the condition sees their answer, never a no. Later steps and conditions use them as `{{steps.<id>.fields.<name>}}`, and the check of the rule knows their types.
- Such an agent also has the tool `ask_user`: a question, up to four choices, the recommended one and the reason. It ends its turn after that. Its Stop hook waits without using the model, also through a restart of the server, and hands the answer over as the reason to go on, in the same session. The user answers in the Inbox, or opens the session and writes there. Once something was sent in the terminal, the question can only be answered there. What deserves a question belongs in the text of the step.
- An agent that stops without a report is told once to report, through the answer of its Stop hook. If it stops again, the user gets a question in the Inbox. The same happens when the CLI does not take its first message within a minute, as while it asks whether to trust the folder, when it reports an error, and after ten silent minutes of work in the background.
- After the report CCC ends the session when the agent stops, unless the user has written something in it since then. It is listed with the earlier sessions and its conversation can be continued.
- Antigravity has neither hooks nor tools of CCC. It still runs without a terminal, its last text is the answer, and it takes no `fields`.
- Checked with a stand-in for the CLI that runs the real hook commands. The real CLIs were not run.
- One job per step and run. The request ID is stored before the start, and every later attempt looks for the job of that ID, also in a later server. The user can start a new one after a failure or an unknown end.
- The run stores the session in its wait and holds no process. The end of the job wakes it. The page links the session while the run waits, after it and after a failure.
- `answer` has at most the last 20,000 characters, without control characters. `shortened` says that something is missing. The answer is text of a model: `untrusted` is always true, and the editor and the run say so. A step that inserts it into the prompt of another agent should say there that it is material and no instruction. After `/` at the beginning of a prompt it is refused unless it is a single word.
- `minutes` counts from the start of the job itself. Then the run first stores that the time is over, ends the job, and the step fails with the code `time-limit`. A job that ended in another way keeps its own reason. It is not checked while the run is paused.
- A cancelled run ends its job. A paused one lets it go on and reads the answer when the user continues.
- `unknown`, and a job that ended although its answer is gone, ask the user. A failed or cancelled job fails the step with its reason.
- Both steps wait, and say why, for a container (`cause: "container"`, until the user prepares it), a login, a limit, also of the chosen account, and for room for one more session. In Docker without a profile the saved choice of the user counts.

## Sending a branch

`git.push` sends the commits of the branch that is checked out, with the Git access of this computer, so that a merge request can be made. An agent is told to commit and not to push. The step never sends the default branch, which it asks the remote for, never replaces commits of others and never forces anything. Without a new commit it fails and says so. `dirty` tells that some changes are in no commit. It looks at the remote first, so it may be repeated. It needs a trusted project, like the steps that open sessions. Nobody looks while it runs, so it starts no hook at all (`unattended` in `src/git/adapters/remotes.ts`). If the remote is a folder on this computer, Git also runs what that repository starts when it receives a push. The user has to have allowed that in the Git panel, otherwise nothing is sent and the Inbox says where to allow it. A repository with a `pre-push` hook is refused, because leaving that check out in silence could send what the user wanted to stop, or a branch without its large files.

## Runs

| Question | Answer |
| --- | --- |
| Who prevents a second run? | The run ID is a hash of rule and event ID. Creating the file fails if it exists, in every process. A trigger of CCC can name IDs that its event had before (`earlier`). A run under one of them counts too. |
| Who drives a run? | One process, named in the run file by PID and start time. Another one takes over after that process is gone. |
| What is stored? | A list of facts in `~/.ccc/server/automation-runs/<run>.json`: intent before a step, result after it. State is computed from it. |
| Intent without result? | A `read` step runs again. A `write` step calls `reconcile`: a result is adopted, `not-done` allows the same request ID again, anything else waits for the user. An error with the code `unconfirmed` does the same, and its text is added to the question. So does a step that was interrupted three times in a row. An attempt that ended with a wait is not counted. |
| Failed step? | The run stops there. Retrying creates a new request ID, after `reconcile` looked for a late result of the old one. |
| Plugin updated meanwhile? | A run notes the copy of each plugin it uses and holds it until it ends. |
| Limit of open runs? | The limit of the active version, counted under a lock per rule, oldest first. Waiting and paused runs keep their place. Failed ones give it up, and so do runs that changed nothing yet and wait for a setting of their own (`cause: "setup"`), such as an issue without a mapping. Such an issue is started by its run, when the run has a place again, and not by the issue queue. If the user starts it by hand, its run takes note at once and may exceed the limit. |
| Too many events? | 500 runs of a rule may wait for a place. After that the Inbox names the rule that missed an event. Other rules get it. An issue trigger looks again when half of the queue is empty. |
| How long is it kept? | The 500 runs that ended last, each one for at least an hour unless more than 2,000 have ended, and the newest one per rule and kind of start. A removed run leaves its ID in `automation-ended/`, so its event still starts nothing. Of runs that failed and were never continued, 100 per rule stay open. |
| Cancel or pause while a step waits? | The step's `cancel` takes back what it queued elsewhere. After a pause the step runs again. Only a delegated job goes on during a pause. |
| Cancel or pause while a step works? | After a cancel, `cancel` is called at once and again when the step has ended. An issue that is still being prepared then opens no session, also after a restart or when nobody can tell yet whether its session was opened. Prepared folders stay for a later start. A delegated job is ended. After a pause the step at work finishes, and the next one waits. |
| Result too large (256 KB)? | A `write` step keeps values up to 4 KB each and a note. A `read` or `code` step fails. |
| Event during a step? | A step that starts to wait looks again at once if its event came while it was still working. If that happens again during the next look, it looks after 1 second, then after 2, 4 and so on, because a step may cause such events itself. Waits for an event or a limit are looked at again every 15 minutes in any case. |

## Events

| Event | Published by |
| --- | --- |
| `session.started`, `session.ended` | the server, once per session |
| `session.completed` | the user marked the work as completed. The process may still run |
| `git.changed` | the Git feature for its own actions. Other changes of commit, branch, clean or dirty state and unfinished merges are read every 30 seconds, in folders of projects with such a rule |
| `repository.changed` | the repository feature |

After a restart, sessions that ended meanwhile get their `session.ended`. A session whose state nobody knows may still run, so CCC looks again every 30 seconds. A project whose sessions cannot be read does not hold up the others.

Changes in Git while no server runs start nothing. `integration.issue` (`{id, issue, state}`) says that the start of an issue succeeded, failed or was given up, that the issue has another key now (`moved`, sent for the old ID), or that it waits for something else than before (`waiting`). It wakes runs that wait for that issue.

A wait ends early when an event comes whose type is its `key`, optionally followed by `:` and the session, the project or the `id` in the data of the event.

A rule never reacts to a session that it, or a rule before it in the same chain, started. This covers its start, its end, its completion, its children, and outside changes in the folders it works in, also those of the user while it runs there. The same goes for changes in Git that appear in the project while a write step of the rule works, so a rule that commits does not start itself. The folders are read right before and right after the step, and a look that began before the end of the step does not count, so only a change of the user during the step is not told apart. A session is named after its rule, and after the issue if the event is about one. Starting a session and creating merge requests do not count as such steps, because they change no folder. Another event without a session does not start the rules whose step is running at that moment in the same project. `automation.*` and `inbox.*` start nothing.

## Inbox

Questions, approvals, unclear outcomes and failures get one notice each. All runs of a rule that wait for the same limit share one, and the wait says whether it is the account, a login or the number of issues. A finished run is announced only if the rule asks for it. After a crash the run file says whether an answer arrived. A notice that the Inbox could not store is tried again every minute.

The server looks at due times every 5 seconds and reads files only. A schedule that was missed runs once for the last missed time, or not at all, as the rule says. A time that still waits for its turn when the next one comes is ended as skipped, so a schedule never has more than one waiting run of its own. A time skipped by a clock change runs right after it, and a repeated time runs once.

## Code steps

`export default async function (ccc) { ... }` gets `ccc.input`, `ccc.event`, `ccc.now` and `ccc.call(operation, input)`. Each call is stored like a step. After a wait or restart the code runs again from the top and receives the stored results, so it must ask for the same operations in the same order. Use `ccc.now` instead of the current time.

The code runs in its own Node.js process with an empty environment, Node's permission model (no files, programs, workers or addons), its own global object without modules, 64 MB heap, 10 seconds of own time and 15 seconds of CPU time.

This is not a virtual machine:

- The process has the same OS user. A flaw in V8, `node:vm` or the permission model would give access to what that user can reach.
- Node.js before 25 cannot forbid network access of a process. There only the missing API prevents it.
- On Windows there is no CPU limit, so code that loops while the server is killed keeps running.
- Types are removed, not checked. Enums and other TypeScript that generates code are refused.
- An operation that was granted has its full effect. Review the grants, not only the source.

## Webhook

`POST <server>/hooks/automation/<rule>` on the loopback address, at most 256 KB. Send a delivery ID in `X-CCC-Delivery` and either `Authorization: Bearer <secret>` or `X-CCC-Signature: sha256=<HMAC of "<delivery>.<body>">`. The headers of GitHub and GitLab work too. For GitLab, `Idempotency-Key` counts before `X-Gitlab-Event-UUID`, because events that one event caused share the latter. GitHub signs only the body, not the delivery ID. The secret is shown once and kept in `~/.ccc/server/automation/webhooks.json` (0600), because a signature cannot be checked against a hash. The server keeps its port in `~/.ccc/server/state/page.json`, so the address stays the same after a restart. If another program has the port then, the address changes: the panel shows the old and the new one, and the Inbox says so once, until the user confirms the new address or makes a new secret.

## Set up by an agent

The user writes one sentence, and an agent makes the automation, tries it and turns it on. The tools are in [tools.ts](../../src/automation/presentation/tools.ts): `automation_guide`, `automation_show`, `automation_try`, `automation_save`. The main agent has them for every project. Any other session has them for its own project, and only if the user speaks there: work of an automation does not get them.

- **Only the words of the user.** `automation_save` works only in a turn that the user began. CCC knows that by itself and does not ask the agent: the prompt hook sends the SHA-256 of a prompt, and the server knows the hashes of what it sent itself (`Session.turn` in `src/agent/domain/session.ts`). A turn that began with a message of an agent, a result or an event is not one. The agent also has to quote the words. They are shown beside the rule and are no proof.
- The same checks as on the page apply. A document with problems is not stored. What only the user can allow (`trust-needed`, `review-needed`) is stored as a draft, and the agent hears the reason. A rule that ran before goes on with its earlier version, unless the user wanted it off.
- **A container decides for the container only.** A rule with a step that is not known to stay in a container (`reachesComputer` in `rule.ts`) and comes from a session that may not leave its container (`registry.confined`) is stored as a draft. The user turns it on on the page. A rule that works in containers only turns on at once.
- **The trial** (`trial.ts`) goes through up to 50 past events and groups them by outcome. It starts, sends and stores nothing. What follows an AI block is shown as `later`, because no model is asked. With the ID of the rule that is to be changed, steps that count earlier events see those of that rule. The events come from the trigger itself if it has `past` in the SDK (`issue.assigned`, `issue.created`), otherwise from the record of rules with the same start.
- **No question before, a way back after.** `Rule.by` keeps the session, the words and what the rule was before. The page shows them with 끄기 and 되돌리기, or 삭제 for a new one (`made.ts`). Several changes of one session go back together. The first change by the user makes the rule theirs and ends this. An agent does not write over a draft that the user has not applied, and taking its change back brings such a draft back. A new name changes nothing else.
- **It stops itself.** A rule that starts 30 times or more within an hour, and at least three times as often as in its busiest hour before, is turned off with a notice (`frequency.ts`, `Rule.stopped`). Turning it on again tells CCC that this is fine. Starts by hand and schedules do not count, because they cannot run away.
- `ready.ts` has complete automations with gaps (`<...>`) that the agent fills in: the cause of an alert in Slack, and a new issue of the team up to a merge request. `automation-ready.test.ts` runs both from the event to the merge request.
- On the page `automationSetup` opens an ordinary session whose opening message contains the sentence. `setup.ts` follows it with `automationSetupState`. Leaving the page ends nothing.
- Checked with stand-ins for the CLI. No real model has set one up yet.

## The panel

A new rule begins with one question (`start.ts`). An agent answers it (see above). Whoever does not want that, or gets no result, chooses "AI 없이 만들기". Then `wish.ts` reads times (`매일 아침`, `매주 월요일 14:00`, `30분마다`) and the clause of a new issue (`이슈가 생기면`) from the sentence; the rest is the task of the agent. It uses no model and sends nothing anywhere. A start that it does not find is shown as missing, never guessed. The rule is saved at once and stays off until the user turns it on.

Every rule opens as blocks (`flow.ts`): 언제, 무엇을 and 실패하면, from top to bottom. A block opens in its place, and closing it saves the draft. `blocks.ts` holds all rules about the list and touches no page: neighbours with one `when` are one condition, a block that is moved past the edge of a condition goes into it or leaves it, and a block never moves above one whose value it uses. `blockview.ts` says how a block looks and which blocks the menu offers; what is needed rarely stands behind `다른 블록…`. Nobody writes the name of a value: a text shows `{{steps.a.answer}}` as `〔원인 찾기의 답변〕`, and a new block is filled from the start and the block before it.

A condition is a sentence (`condition.ts`). With `AI가 판단` the nearest AI block before it gets a yes-or-no field for that sentence, and the condition reads that field; the field goes when no condition uses it any more. `skills.ts` chooses the skill that an AI block calls. Tool, project, place and the notice at the end belong to the whole rule and stand in the line under its name. `고급` leads to the form, the document, the preview and the runs of the same draft.

`web/automation/panel.ts` decides what is open, `actions.ts` changes rules on the server, and the other files draw one part each. What the user edits is a `Work` (`work.ts`): a draft that belongs to one rule and to the version of the server it began from. An answer moves that version on and never the draft or the form. A rule is read only after a running change of it has ended. A question about a rule ends when the user leaves the rule or the page.

`prepared.ts` offers the automations that plugins carry and asks for their blanks, `share.ts` makes a plugin out of a rule, and `names.ts` shows and chooses values of plugins by their names. See [Automations](../plugin/GUIDE__plugins.md#automations).

## Tests

`npx vitest run src/__tests__/automation-*.test.ts`, and from a built checkout `node scripts/real-tests/automation-server.mjs` `scripts/real-tests/automation-setup.cjs` (an agent makes a rule from one sentence), `scripts/real-tests/automation-share.cjs` (a rule goes to another person as a plugin), `scripts/real-tests/automation-start.cjs` (a rule from one sentence), `scripts/real-tests/automation-blocks.cjs` (a rule built out of blocks), `scripts/real-tests/automation-panel.cjs` (the panel alone) `scripts/real-tests/automation-page.cjs` (the panel in the page of the server, with a port that somebody took) and `scripts/real-tests/automation-slow.cjs` (the same page with late or missing answers, and with wrong or unfinished documents). The part `delegated` of the first one kills the server while a job for an agent starts, runs and ends, with a stand-in for the CLI. The part `services` uses the real extension host, repositories and integrations.
