# One way to fail, one set of parts

Asked for by the user on 2026-12-22: interpret errors in one place, share all components, and tell a user's error from a real one.

## 1. Kinds of failure

Every failure has exactly one kind. The server decides it; the page never guesses it from text.

| Kind | Meaning | Shown as | Logged |
| --- | --- | --- | --- |
| `input` | The user can fix what they entered or chose | at the field or beside the button, neutral; no alarm | no |
| `state` | Valid, but not now: changed meanwhile, in use, still running, not prepared | yellow, with the next step as a button if there is one | no |
| `outside` | Docker, Git remote, network, account, provider or disk refuses or does not answer | yellow, names who failed, with 다시 시도 if repeating is safe | one line |
| `unsure` | It may have taken effect | yellow, "처리됐는지 확인하지 못했습니다", offers 상태 확인, never an automatic or plain retry | one line |
| `defect` | CCC broke its own rules | red, "CCC 내부 오류", with a number and 오류 정보 복사 | full, under that number |

- An exception nobody expected is a `defect`. It is never reported as `invalid`, and never hidden.
- A request the page built wrongly (schema mismatch, unknown action) is a `defect` too: the user did not write it. Values the user typed are checked by the feature, which answers `input`.
- If a defect happens during an action that changes something, the answer also says that the action may have taken effect.
- Cancelling is not a failure and shows nothing.

## 2. The contract

- One base class `CccError(code, message, {kind?, details?, cause?})` in a small shared module without dependencies. The present classes (`ServerError`, `ProjectError`, `TerminalError`, `AgentError`, `RepositoryError`, `IntegrationError`, `ExtensionError`, `AutomationError`, `JobError`) extend it, so `instanceof` keeps working.
- One table `code -> kind`. Every code used in the source must be in it; a test collects the codes and fails for a missing or unused one. One code means one thing: codes used with two meanings are split.
- Answer: `{code, kind, message, details?, incident?}`. Status 400 input, 409 state, 502 outside, 504 unsure, 500 defect. The page reads `kind`, not the status. An answer without `kind` (older server) is treated as `state`, never as a defect of the user.
- `incident` is a short random number. The server log has it with time, action name, code and stack. Never with parameters, message text, paths outside CCC's source, or secrets. The page gets only the number and the action.
- Failures in the page itself (`error`, `unhandledrejection`, a panel that throws) are defects as well and look the same; one broken panel does not take the page down.
- Codes keep their names in the public API where they can. Clients that know only `code` and `message` keep working.

## 3. Interpretation

- `web/app/errors.ts` is the only place that turns a failure into words: `explain(error) -> {kind, title, text, action?, incident?}`. Panels contain no table from codes to text and no `(error as Error).message`. Features register their own texts and next steps there, by code.
- Every text says what happened and what to do next, in the words of DESIGN__work-first section 7. A code without text shows a general sentence for its kind plus the code; a test lists such codes.
- States that are not errors (a stopped container, a paused rule) are not in this table.

## 4. Parts

`web/ui/` holds the only element builder and the only versions of: button (main, plain, danger, busy, blocked with reason), icon button, field with label, hint and error, select, switch, tabs, list row, badge and state dot, menu, dialog and confirm, preview of effects, notice (one per kind), toast, empty state, loading, section, details, table.

- Panels build from these and bring no own button, dialog, notice or form style. CSS of a panel is only for its layout and for what exists once (graph, diff, terminal, grid).
- A blocked button stays focusable and says why. A busy one keeps its width and cannot be pressed twice.
- Parts use the tokens of `web/app/tokens.css`.
- A test refuses outside `web/ui`: `document.createElement` (except SVG drawing, frames and the editor libraries), own functions named like a part, color values, and code-to-text tables.
- `web/ui` imports nothing from features. The SDK for extensions stays as it is; extension frames are not styled by these parts.
