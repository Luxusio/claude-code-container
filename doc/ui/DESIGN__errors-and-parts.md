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
- A request the page built wrongly (schema mismatch, unknown action) is a `defect` too: the user did not write it. A field the user fills in is marked `typed(schema, rule)` by the feature; a mistake there answers `input` with that rule.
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

- `web/app/errors.ts` is the only place that turns a failure into words: `explain(error) -> {kind, title, text, action?, incident?}`. Panels contain no table from codes to text and no `(error as Error).message`. Features register their own texts and next steps there, by code, for the requests whose names start with their prefix. That text comes first. A Korean message of the server is shown only where the feature has no text for the code, because an English message can hold a Korean name.
- Every text says what happened and what to do next, in the words of DESIGN__work-first section 7. A code without text shows a general sentence for its kind plus the code; a test lists such codes.
- An answer that arrives after its place is gone:
  - `app.request` is for reading. It is cancelled when the panel closes, and nobody hears about it.
  - `app.change` is for everything that changes something. It goes on when the panel closes, and its end is told exactly once. If the panel shows the object, the panel tells it (`told: false`). Otherwise the page does: a success in the footer (`about`, the project and the text of `done`), a failure or a longer explanation in a message that stays. `why` gives the reason in the words of the panel, if it knows more about the object than the page. `explain` then has nothing to say about that failure any more, so the panel can go on as usual.
  - `about` names the object, `of` the project it belongs to. The page compares `of` with what it shows. `shown` is for a choice inside the panel, such as the chosen automation. `run` holds everything that belongs to the change, also what it reads.
  - Whether a request reads is declared on the server (`reading` or `action`). `web-change.test.ts` compares every use of `app.request` with it. A new change that is sent the wrong way fails there.
  - An answer that fills a form or a list belongs to the opening of the form that asked (`asker` in `web/repositories/panel.ts`).
- States that are not errors (a stopped container, a paused rule) are not in this table.

## 4. Parts

Atomic design. The user asked on 2026-12-28 for own components everywhere, in atomic layers, after a list of the browser had opened white and unreadable in the dark theme. Until then domains were the third level (2026-12-22); they are now the organisms of a domain. Imports go only downwards, and `src/__tests__/web-parts.test.ts` checks it.

| Layer | Place | Holds | Knows |
| --- | --- | --- | --- |
| 0 Design values | `web/ui/tokens` | colors for both themes, sizes of text, radii, height of what is pressed | nothing |
| 1 Atoms | `web/ui/atoms` | button (main, plain, danger, busy, blocked with reason), icon button, bare button (a line or card pressed as a whole), input, switch, checkbox, choice (one of a few, all in sight), meter, file chooser, tip, badge, state dot, icon, time | design values |
| 2 Molecules | `web/ui/molecules` | select (also without a ground of its own, inside of the box for messages), menu, suggestions, time of the day, file field, field with label, hint and error, notice (one per kind), tabs, list row, preview of effects, empty state, loading, section, details, table | atoms |
| 3 Organisms | `web/ui/organisms` | dialog, confirm, form with its draft, an own box, messages in the corner | molecules |
| 4 Organisms of a domain | `web/<domain>/parts` | how one thing of the domain looks everywhere: its words for states, its colors by token | everything above, parts folders of other domains without cycles |
| 5 Screens | `web/<domain>` | arrangement, data, actions | everything above |

- **Nothing on the page is drawn by the browser.** Its controls look different on each system and do not follow the theme. A test refuses outside of `web/ui`: `h("button" | "input" | "select" | "dialog" | "details" | "meter" …)`, `title` on an element, `alert`, `confirm`, `prompt`, and styles for such elements. Lists, bars and pickers of the browser are refused in `web/ui` too. Left on purpose: the window of the system in which files are chosen, and the questions of the desktop app before it closes.
- `select()` is a button that opens the list of CCC. It is used like the field of the browser: `value`, `disabled`, `name`, the event `change`. `offered` tells what it offers, `alterOption` changes one entry. It is as wide as its longest entry, so a choice moves nothing beside it.
- `tip` in the properties of `h`, or `setTip`, gives an element words that appear when the pointer rests there. Words that only repeat what stands there appear where the line cuts them off. An icon button has its name as its tip.
- Page checks choose with `pickFrom` and read with `valueOf` and `offeredBy` of `scripts/real-tests/pick.cjs`.
- `web/ui/element.ts` is the only element builder.
- A domain part gets plain data and callbacks. It makes no request, reads no store and imports no panel. It belongs to exactly one domain, and exists only if two or more panels show the same thing.
- Panels build from these and bring no own button, dialog, notice or form style. CSS of a panel is only for its layout and for what exists once (graph, diff, terminal, grid).
- Every box above the page is opened with `openBox` (`web/ui/organisms/dialog.ts`). It closes with Escape and with a click beside it, but not with a press that only ends there, the second half of a double click, or while a change is being sent. A dialog in which the user types gives back what was typed if it was left that way.
- One thin line, `--edge-field`, marks what is typed in, and nothing else. A field is a plain sheet (`--bg-field`), what is pressed is a soft area without a line, so an empty field never looks like a wide button. Sections, lists, rows and boxes inside a box have no line: a section is told apart by its ground (`--bg-group`), with the transparent `--edge`. Both become a strong line for whoever asks the system for more contrast. No group stands in a group. A place has at most one emphasised button (`main`). The user asked for this on 2026-12-23, after a version without any lines looked worse.
- A dialog never scrolls sideways and has no ring around itself. Long names and paths break. A command, an address or a key stands whole in `code`, which also copies it. Every check of `scripts/real-tests` reports a dialog that breaks this, also at the width of a phone.
- The state of a thing stands right beside its name, not at the other end of the line.
- Motion is only in `web/ui/motion.css` (what comes, goes or is pressed) and `glide` in `web/ui/motion.ts` (what changes its place). Only transform and opacity, nothing while the page rests, none for whoever asked for less, and never in a terminal. What leaves is dead at once and gone a moment later (`web/ui/leave.ts`), so a test waits until it is detached.
- A panel is shown in one piece: its `ready` ends when it has read what it shows. Until then it has its size but is not seen; after 0.4 seconds it says that it reads, and after 3 seconds it is shown as far as it is.
- A blocked button is flat and grey, never dashed and never louder than its neighbours. It stays focusable and says why with the pointer, the focus or a press. A busy one keeps its width and cannot be pressed twice.
- Parts use the tokens of `web/ui/tokens/tokens.css`. A size of text or a radius that is a token is not written out.
- The settings page gives each section its heading, width and margins. A panel shown there brings none; `frameless` in `web/app/settings.ts` lists the ones that still do.
- `body` keeps Korean words whole (`word-break:keep-all`). A name is shown before a detail: in `row` the detail gets at most 55% of the line. A select outside of a field is at most 260 px wide.
- A class name is either a part or a state, never both. A part has rules of its own (`.choices-loading`). A state is a common word that is added to a part or to `body` and is styled only there (`.dot.waiting`, `body.waiting`), with the class of the part first. A test refuses a name that is both.
- A test refuses outside `web/ui`: `document.createElement` (except SVG drawing, frames and the editor libraries), own functions named like a part, color values, and code-to-text tables. Areas that are not migrated yet are on a list in that test, which may only become shorter. The same test checks the direction of imports and that domain parts have no cycles.
- `web/ui` imports nothing from features. The SDK for extensions stays as it is; extension frames are not styled by these parts.
- `node scripts/ui-gallery.mjs` shows every part in every state, by layer, and `/sheet` one picture of the most used ones. It is for development and is not part of the shipped page.

## 5. Moving a panel to the shared parts

`web/inbox/panel.ts` is the example. One area is one change: move it, take it off `notMigrated` in `src/__tests__/web-parts.test.ts` and lower `mostAreas`.

| Today | Becomes |
| --- | --- |
| own `h`, `el`, `element`, `make`, `document.createElement` | `h` of `web/ui` (`class`, `data`, `attrs`; children after the properties) |
| own `button(...)`, classes `primary`, `plain`, `main`, `bad`, `danger` | `button(label, run, {kind})`. A handler that returns its promise is busy by itself |
| `disabled = true` | `setButton(b, {blocked:"reason"})`, or `busy` while something runs |
| own dialog, `form` and `confirm` | `dialog`, `form`, `confirm` (or `app.confirm`) |
| own fields, selects, tabs, menus, switches | `field`, `input`, `textarea`, `select`, `tabs`, `menu`, `toggle` |
| "불러오는 중", empty lists | `loading`, `empty` with the action that fills it |
| `app.say((error as Error).message, "error")`, own `explain` | `app.failed(error, {again, check})`. `again` only for reading or for a request that carries its request ID |
| `app.request` for something that changes, own bookkeeping of a closed panel | `app.change({about, of, shown, done, run})`, see section 3 |
| a failure that belongs to one place | `notice(explain(error))` there, or `field.error(text)` for `input` |
| table from codes to text | `register("<start of the request names>", {code: text})` in the panel (example with details: `web/repositories/panel.ts`). Drop entries that equal the general text. Take the codes off `withoutText` in `web-errors.test.ts` |
| colors in CSS and code | tokens. A color that exists once (graph, diff) becomes a token of its own |

A failure inside a panel or dialog: `failure(app, error, {again, check, scope})` of `web/app/failure.ts`. Its next step closes the dialog and opens the place that `scope` is about. `form` and `dialog` take `back` for what gets the focus at the end. A `form` cannot be closed while `submit` runs. What may take long before the change is sent goes into `prepare`: closing the dialog then gives up the change.

The first view of the page stays small (`web-panels.cjs` has the limit). `web/app/main.ts`, what it imports, and the notices take the parts of `web/ui` one by one, because the list `web/ui/index.ts` brings all of them; `web-parts.test.ts` checks it. The build puts everything that `main.ts` starts with into one file (`scripts/lib/first-view.mjs`). What the notices need comes in the same file, because the page opens with them. Each file costs a request, its hash in the page, and the names it shares with the others. `web/app/attend.ts` loads the watch over agents (`attention.ts`) with the first agent, or if the user wants notices. `web/app/screen.ts` holds what only a project or session needs, `messages.ts` the texts for refusals. Every late part is asked for with `load` of `web/app/page.ts`: after an update its file is gone, and then the page says that it is of another version (`page-other`) and offers to load itself again. `web/app/acting.ts` (`confirm`, `rename` and all motion) and `messages.ts` come with the first move of the pointer or the first key, or two seconds after the page was opened, so it is not in the first screen that `web-panels.cjs` measures. By then a click opens its question at once, also when the server is away by then. `web/app/questions.ts` loads it and lets only one question through at a time. An icon that only one screen shows is in the `icons.ts` of that screen. `web/ui/index.ts` brings all parts together, so what has to stay small (the first view, 홈) takes its parts one by one. A part of `web/ui` brings its styles only where it is used. `atoms.css` and `molecules.css` hold only the styles that the first view can show.

On the server, for the requests of the same area: `reading(...)` instead of `action(...)` for what changes nothing, so that a defect there does not say that something may have changed; `typed(schema, rule)` for each field the user fills in. Check each one before: some store what they found. `environmentLeft` (forgets containers) stays `action` for that reason.

Left are the areas of `notMigrated`, counted by pattern on 2026-12-22 (a guide to the size, not exact):

| Area | Buttons | Dialogs, forms | Inputs, selects, fields | Failure as text | Colors | `disabled` | Own table of codes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| git | 55 | 4 | 19 | 5 | 103 | 14 | no; most colors belong to graph and diff |
| sessions | 34 | 8 | 13 | 14 | 3 | 10 | no; words for resuming are states |

Parts of domains worth having. Each exists several times today.

| Part | Owner | Drawn today in | Differences |
| --- | --- | --- | --- |
| session state | agent: `sessionWords` in `src/agent/domain/shown.ts` | everywhere, checked by `src/__tests__/session-words.test.ts` | none: one function gives words, tone and sentence |
| session row | sessions: `web/sessions/parts/session.ts`, facts in `parts/state.ts` | `graph/draw.ts` (graph), `app/commands.ts`, `dashboard/widgets.ts` | each draws its own row |
| tool name and mark | sessions: `runtimes`, `toolName` in `web/sessions/parts/state.ts`, `toolMark` in `parts/session.ts` | own tables in `automation/choices.ts` and `environments/panel.ts` | `agy` is translated separately in `environments`, `dashboard/widgets.ts` and `sessions/create.ts` |
| remaining usage | accounts: `web/accounts/parts/usage.ts` | `app/usage.ts`, `dashboard/widgets.ts` | three sets of words for the same states |
| notice | inbox | `inbox/panel.ts` (uses `web/inbox/parts/notice.ts`), `dashboard/widgets.ts` | shared words and tones, two drawings |
| project picker | sessions | `inbox`, `graph`, `dashboard`, `automation`, `integrations/mapping.ts`, `environments` | first entry "모든 프로젝트", none, or a default; archived ones only in some |
| profile picker | accounts: `web/accounts/parts/profile.ts` | `sessions/create.ts`, `integrations/mapping.ts`, `automation` | sign-in state shown only when a session is created |
| container state | environments: `web/environments/parts/container.ts` | `sessions/create.ts` | shared words already, two drawings |
| state of a run | automation | `automation/panel.ts`, `dashboard/widgets.ts` | words shared through `automation/model.ts`, tones are not |
| state of a folder | repositories | in `web/repositories/parts/folder.ts` (`folderPlace`, `folderProblem`), used by `repositories/panel.ts`; still own drawings in `sessions/view.ts`, `files/panel.ts` | "폴더를 찾을 수 없음" or a sentence |

## 6. Codes with two meanings

A wrongly built request is `bad-request`, an exception is `internal`. Still to split:

| Code | Meanings |
| --- | --- |
| `invalid` | a value the user typed; a folder or command that could not be used at the start of a terminal |
| `closing` | the server refused because it ends; the request was cut off and may have happened (always `unsure`) |
| `cancelled` | the user cancelled; the state changed underneath |
| `refused` | a service said no; the start of a session was withdrawn |
| `integrity` | a package file is damaged; a stored copy was changed |
| `unavailable` | a function is off; something could not be stored |
| `in-use`, `last-folder` | the last folder of a project is refused under both |
| `limit`, `not-found`, `missing`, `unfinished`, `extension-stopped` | different things with the same kind; only the text differs |

## 7. Reading: `web/app/reading.ts`

Every panel that shows something of the server reads it through this module. It starts, repeats, stops and forgets, so a panel has no timer, no `AbortController`, no turn number, no `stale` and no own notice for a failed reading.

```ts
const reading = createReading(app);
const list = reading.reader({
    of: () => scope.project,                 // what the panel shows now; undefined: read nothing
    read: (project, signal) => app.request<List>("exampleList", {project}, signal),
    draw(value) { value ? rows(value) : root.replaceChildren(); },
    place: problem,                          // an empty element above the content
    events: ["example.changed"], about: e => !e.project || e.project === scope.project,
    every: 5000,                             // only if no event reports the change
});
return reading.panel({setScope(next) { scope = next; }, dispose() { root.replaceChildren(); }});
```

What a panel has to know:

- **`of` names what is shown**: project, folder, filter, open entry. An answer reaches `draw` only while `of` still says the same. `read` uses its argument, not the variables of the panel.
- **`draw(undefined)`** comes first, and whenever `of` changed. What belongs to the former project goes there. After that `draw` runs only when the answer is another one, so the focus, an open menu and the scroll position stay.
- **`moved()`** after the panel itself changed what `of` answers, for example in the picker of a project. After `setScope`, and after each reading, it happens by itself. `draw` may settle such a choice (the first project, if the wanted one is gone). The answer counts for what `draw` chose, and `value()` gives it during the drawing already. A variable that `of` uses holds only what the user chose; what follows from the answer (the usual profile) is derived from `value()` each time, or it stays when the answer changes.
- **One reader per thing that changes by itself.** A reader may depend on another one: `of: () => list.value() && ...`. Do not chain requests by hand.
- **Events** are gathered for 200 ms. An event during a reading leads to another reading. Hidden panels do nothing, and read when they are shown. After a lost connection every panel is told that it may have missed something (`gap`), also when the same server is back, so a notice about it goes by itself.
- **`refresh()`** for "새로고침" and 상태 확인. It drops an answer that is on its way and tells whether the present state is drawn.
- **Own writes** go through `list.during(() => app.request("exampleSave", ...))`. What is known about the thing it was started for is not read again meanwhile, and it ends when the effect was read too. If the user turns to another project, that one is read as always. So nothing jumps back to the state before the write. What only has to wait for the write (a lock, a busy button) ends inside: `during(() => run().finally(free))`.
- **A failed reading** is said in `place`, above what was known, and goes with the next one that works. `scripts/real-tests/panel-connection.cjs` proves that for every panel: it breaks the connection while the panel is open, and before it was opened. Readers with the same `place` say one cause once. While nothing is known, `place` says 불러오는 중; `waiting: ""` if the panel says it itself. Failed writes still go to `app.failed(error, {check: list.refresh})`. A panel that says them itself asks `list.says(error)` first: true if the notice of the failed reading already says the same.
- **`reading.panel(...)`** makes the panel. Without it nothing is read, and a reader cannot be added afterwards. `setVisible`, `setScope` and `dispose` of the panel only hold what is not about reading.

A panel of the session screen takes the names and states of sessions from the store of the page (`page().store`), not from its own answer, so that it says the same as the list. `web/messages/panel.ts` is the example.

Do not use it for something that is asked once by a press: a preview, a search, a dialog. Those take a signal or compare what is open, as `question` in `web/accounts/parts/question.ts` does.

Moved: inbox, dashboard with its widgets, graph, accounts, environments, repositories, system, messages. The others, with what they have today:

| Area | Goes | Readers |
| --- | --- | --- |
| git | `generation`, `reads`, `stale`, `looks`, `timer`, `poll` in `panel.ts`; `generation` in `graph.ts`; the timer of `count.ts` | repositories; state of the chosen folder (`every` as a function, from the measured duration); references; graph (`of` with branch filter); the chosen commit or file; recovery and points while their tab is open |
| extensions | own `onEvents` with `refresh` in `panel.ts` | the list. `frame.ts` stays: it passes events on |
| automation | `turn`, `stale`, `timer` | rules; runs; the open run (`of: () => run id`); accounts for the pickers |
| integrations | `stale`, `loading`, the loop in `load` | the state with the projects; list of the open connection |
| files | `abort`, `watch` in `panel.ts`; the timer in `editor-panel.ts` | the open folders (`every: watchMs`). In the editor only the check whether the file changed: `draw` must never replace what the user typed |
| sessions | `turn`, `timer`, `follow` in `container.ts`; the timer of `app/usage.ts` is no panel and stays | the container of the chosen place; its operation while it runs (`every: 1000`), as in `web/environments/panel.ts` |

### What the user chose, and what is shown

A value that CCC worked out is never stored where a choice of the user is stored. It is derived again each time it is shown. Otherwise a check, a notice or a save beside it turns it into a choice, and the panel no longer follows when the settings change. A choice ends when its thing is gone; what is shown instead is no new choice. A way to another panel (`app.open(panel, scope)`) names only what the user chose, or what a notice is about.

| Place | The user's choice | Only shown |
| --- | --- | --- |
| environments: profile | `profile` | `shownProfile()`, the usual one of new sessions |
| environments: 새 세션을 실행할 곳 | the place; a profile only after it was picked there, kept while 이 컴퓨터 is chosen | the profile of all projects, or `default`. For one project it is an entry of its own, "모든 프로젝트와 같게 (work)", so that `work` can still be picked |
| environments: 상태 확인 after a lost answer | the project of an own setting; the container that a preparation or question was about | everything else on screen: the check turns nothing |
| new session: place, profile | `wanted` | this computer when Docker cannot be used (`replaced`); `usual`, whose profile is the one for Docker, also when the usual place is this computer. If the usual place cannot be read, the dialog says so and does not take a default |
| new session: way to the environments | a profile other than the usual one | `usual.profile` is left out. The panel then shows the usual one, also if the user had looked at another there |
| general settings in `config.json` | what differs from what the page showed | defaults: they are not written with the change |
| accounts, repositories, extensions, automation, messages, integrations | drafts of the form, sent only if touched or as one form | placeholders and "기본값", which are empty values |
| dashboard, arrangement, filters | the selected ID; what the user moved or ticked | the first dashboard if the selected one is gone; sizes that follow the window |
