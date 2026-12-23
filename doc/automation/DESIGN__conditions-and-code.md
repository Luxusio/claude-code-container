# Conditions and code blocks

Design of 2026-12-23. Built since then: nested conditions, settings of a rule, counts and times (`events.count`, `time.check`), the account of an automation, the record of past events, and the trial. [The guide](GUIDE__automation-engine.md) says how they work. **Not built:** an AI that judges past events in the trial, the code block with QuickJS, and automations that start each other. "Today" below means before all that.

The user agreed to these: sentences on the screen with exact rules underneath, and a trial over past events ("ㅇㅇ 좋은듯", 12-23). The user refused a new container for a code block ("이거 하나 하자고 컨테이너 새로 띄우면 또 무겁잖어", 12-23). Everything else is a proposal.

Order: conditions and the trial belong to the block automation. Automations that start each other and the code block come later.

## What `when` can express today

A `when` is a list of comparisons. All of them must hold. They read the event and the results of earlier steps: equal, not equal, contains, one of, exists, missing, above, below.

| Wanted | Today | Missing |
| --- | --- | --- |
| All of several facts | yes | |
| Any of several facts | only for one value, with `one-of` | a test that holds if any of its tests holds |
| Otherwise | only by writing the opposite by hand. The opposite of several tests cannot be written, and a missing value fails almost every test, also the opposite one | a test that holds if its tests do not |
| How often in a time window | no. An event that starts no run is not kept, so nothing can be counted | a record of events, and a step that counts in it |
| Time since a deployment | no. There is no time arithmetic | the same record, and a step that gives the minutes since the last matching event |
| Working hours | no. `event.at` is a number of milliseconds | a step that gives the weekday and time in the chosen time zone |
| "심각하면" | yes, once an AI block has declared fields (part 1) | |

## Proposed format

- `Test` gets two more forms: `{any: Test[]}` and `{not: Test[]}`. Existing documents stay valid. "Otherwise" is a group whose `when` is the `not` of the group before.
- Counts and times are `read` steps whose results a `when` compares. So each value is stored with the run, a restart does not count again, and the run shows why it went this way.
- Values a person may want to change (count, minutes, hours, channel) are named settings of the rule with a title, a type and a value. Steps and tests refer to them. The screen shows them on the block. Changing one needs no AI.
- The sentence is stored with the group. The rule underneath is written once by the AI and computed by CCC. Changing the sentence writes it again.

## Account of an automation

The user wants to choose which account an automation runs with ("팀용은 무슨 계정으로 돌릴지 지정만 할 수 있으면 될듯?", 12-23). A login belongs to a profile, one per tool, so the document gets an optional `profile`. Agent blocks without a profile of their own use it. It applies to Docker only: an agent on this computer uses the login of the computer, and the check says so. Without it the usual profile of the project counts, as today.

## Trial over past events

Today a preview shows one given event and changes nothing. It stops at the first result that only a real run has, which includes every AI block.

Missing: past events, a view of many of them grouped by outcome, and an answer for AI blocks. The trial therefore says "여기서 AI가 판단합니다" and shows both ways, unless the user lets the AI judge these events. It asks first and says how many events that covers, because it uses the subscription of the user.

Past events come from the service itself where it can list them, such as the history of a Slack channel or the issues of a project. The record of events above serves the others and starts empty. It holds text of other people, so it needs a limit in size and age, and the user can clear it.

## Code block

### Today

A `code` step already runs without a container: in its own Node.js process with an empty environment, `--permission`, a `node:vm` context without modules, 64 MB of heap and 10 seconds. It took 85 to 115 ms per run on the user's Mac (10 runs, Node 25.9.0).

This is no boundary against hostile code. Node's documentation says that the permission model ["does not protect against malicious code"](https://nodejs.org/api/permissions.html), and `node:vm` is none either. Until now the review of every code step by the user made up for it. A block that the AI writes and turns on without a review needs a real boundary, so this must change first.

### Proposal

- QuickJS compiled to WebAssembly, inside the same kind of short-lived child process. The engine gives the code no files and no network. The process stays, so that an endless loop or a flaw of the engine does not reach the server.
- The code gets functions only for what the block was given: results of earlier blocks, reading or writing one project, calling a named address. It starts with none of them.
- A secret never reaches the code. CCC adds it to the call, and only for the address it belongs to. The answer of that address does reach the code.
- The AI chooses the access and the block shows it in one line. CCC asks only when a later change needs more than before.
- Input is the results of earlier blocks by name. Output is declared, and the run fails if it does not match.
- Each automation has a small store for values it remembers between runs. A run that repeats after a restart must not count twice, so a write is stored with the step, like every other call.
- Shell commands such as git or tests run in the environment that the project already uses. This is a block of its own and not something the code can reach.
- Anything bigger is an AI block.

### Checked and not checked

| Question | Found |
| --- | --- |
| Library | `quickjs-emscripten` 0.32.0, MIT, npm entry last changed 2026-02-16. Below 1.0. Its README claims safe evaluation of untrusted code. No independent audit was found |
| Limits | its documentation has a memory limit per runtime and a handler that can interrupt running code |
| Size | the main package is 2.4 MB unpacked, with four engine builds as dependencies. `quickjs-emscripten-core` (0.8 MB) with one release build (0.65 MB) is about 1.4 MB |
| Start time | not measured. The child process alone costs most of the time given above |
| Time, memory and escape under real load | not tested |
