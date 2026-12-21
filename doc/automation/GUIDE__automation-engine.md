# Automation: event, condition, steps

A rule is one JSON document. The form and the code view edit the same document, and a `code` step keeps its source as written. Types: [rule.ts](../../src/automation/domain/rule.ts), [run.ts](../../src/automation/domain/run.ts).

## Rules

- A draft can change. Applying it adds an immutable version and turns the rule on. A run keeps the definition it started with.
- Code runs only after its source and its granted operations were reviewed. Any change to either needs a new review. Imported rules start as drafts without a review.
- `{{issue.key}}` reads the event data, `{{steps.<id>.<name>}}` an earlier result, `{{event.id}}` the event. Values are inserted once. In a text that starts with `/`, a value must be a single word.

## Runs

| Question | Answer |
| --- | --- |
| Who prevents a second run? | The run ID is a hash of rule and event ID. Creating the file fails if it exists, in every process. |
| Who drives a run? | One process, named in the run file by PID and start time. Another one takes over after that process is gone. |
| What is stored? | A list of facts in `~/.ccc/server/automation-runs/<run>.json`: intent before a step, result after it. State is computed from it. |
| Intent without result? | A `read` step runs again. A `write` step calls `reconcile`: a result is adopted, `not-done` allows the same request ID again, anything else waits for the user. |
| Failed step? | The run stops there. Retrying creates a new request ID, after `reconcile` looked for a late result of the old one. |
| Extension updated meanwhile? | A run notes the copy of each extension it uses and holds it until it ends. |
| Limit of open runs? | Counted under a lock per rule. Waiting and paused runs keep their place, failed ones give it up. Oldest first. |

A rule never reacts to the end of a session that it, or a rule before it in the same chain, started.

The server looks at due times every 5 seconds and reads files only. A schedule that was missed runs once for the last missed time, or not at all, as the rule says. A time skipped by a clock change runs right after it, and a repeated time runs once.

## Code steps

`export default async function (ccc) { ... }` gets `ccc.input`, `ccc.event`, `ccc.now` and `ccc.call(operation, input)`. Each call is stored like a step. After a wait or restart the code runs again from the top and receives the stored results, so it must ask for the same operations in the same order. Use `ccc.now` instead of the current time.

The code runs in its own Node.js process with an empty environment, Node's permission model (no files, programs, workers or addons), its own global object without modules, 64 MB heap, 10 seconds of own time and 15 seconds of CPU time. It needs Node.js 22.13 or later.

This is not a virtual machine:

- The process has the same OS user. A flaw in V8, `node:vm` or the permission model would give access to what that user can reach.
- Node.js before 25 cannot forbid network access of a process. There only the missing API prevents it.
- On Windows there is no CPU limit, so code that loops while the server is killed keeps running.
- Types are removed, not checked. Enums and other TypeScript that generates code are refused.
- An operation that was granted has its full effect. Review the grants, not only the source.

## Webhook

`POST <server>/hooks/automation/<rule>` on the loopback address, at most 256 KB. Send a delivery ID in `X-CCC-Delivery` and either `Authorization: Bearer <secret>` or `X-CCC-Signature: sha256=<HMAC of "<delivery>.<body>">`. The headers of GitHub and GitLab work too. GitHub signs only the body, not the delivery ID. The secret is shown once and kept in `~/.ccc/server/automation/webhooks.json` (0600), because a signature cannot be checked against a hash. The port changes when the server starts again.

## Tests

`npx vitest run src/__tests__/automation-*.test.ts`, and from a built checkout `node scripts/real-tests/automation-server.mjs` and `scripts/real-tests/automation-panel.cjs`. The part `services` of the first one uses the real extension host, repositories and integrations.
