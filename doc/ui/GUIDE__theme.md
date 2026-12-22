# Light and dark

`화면 테마` in the settings: system (default), dark or light. Like the other settings it applies at once, says what changed and can be taken back. It is kept in `localStorage` of the browser under `ccc-theme`, so it belongs to the address (host and port) of the page, needs no server and is not part of an exported settings file. If the browser refuses to save it, the settings say so as long as that is true (`themeKept`).

- `web/app/tokens.css` has both sets for the page and the shared parts. `web/app/work-tokens.css` has those that only the terminal, the editor, diffs, the history and the session relations draw with. Each of these areas imports it, so the first view does not carry it.
- Every color in `web` is a token, also in code. Only panels on the list below may have colors of their own. A new token must be measured by the test or be on its list `decorative`.
- Every color needs a value in both themes; `src/__tests__/web-theme.test.ts` compares them and computes the contrast (4.5 for text, 3 for fields, buttons, dots and focus) of the pairs it finds in the sources and of a list for what libraries draw. `--yellow-line` and `--border-strong` are for lines that only decorate, not for the edge of a button or a field.
- The ring of the focus lies inside of an element, because lists cut off what is outside. Around a filled button (`.primary`, `.danger`) it lies outside, with `outline-offset:1px`: it has no contrast to the fill. An input without a ring of its own (`outline:none`) needs one on its frame, as `.filter` has.
- Hints in empty fields get their color from one `::placeholder` rule in `web/app/app.css`.
- `web/editor.ts` has the Korean words of the editor libraries. The test reads the installed packages and names each one that is missing.
- `themeScript` in `src/web/presentation/page.ts` sets `data-theme` before the style sheet is read. `web/app/theme.ts` takes over: it follows the choice, the system and other tabs.
- CSS follows by itself. Code that hands colors to a library reads them with `token("--…")` and repeats that in `onTheme(...)`, which returns its removal: terminal and editor.
- The editor names every color that its libraries draw in `surface` of `web/editor.ts`. A search match has one text color, because the colors of the code are not readable on its ground.
- In the terminal xterm changes colors of programs that could not be read (`minimumContrastRatio` 4.5), in both themes.
- Do not make text or marks fainter with `opacity`: no pair of tokens shows the contrast that is left. Use `--muted`. Something that takes clicks keeps a fill: an SVG shape with `fill:none` is hit only on its line.
- An extension page gets the scheme and some colors (`--ccc-…`) by a message and follows without loading anew, see `doc/extension/GUIDE__extensions.md`.

## Check the real page

`scripts/real-tests/web-theme.cjs [picture folder]` opens every page, tool and section at 1440 and 390 px and measures text, marks, dots and edges in both themes. It also clicks inside of quiet boxes of the session relations. `scripts/real-tests/ui-parts.mjs` measures every shared part in every state, with the notices and a dialog, in both themes. `THEME_LOOK=<file>` makes every other check that uses `web-support.cjs` write down what is hard to see in the states it walks through:

```sh
THEME_LOOK=/tmp/faint.txt PW=<playwright-core> BIN=<chromium> node scripts/real-tests/automation-page.cjs
```

The measuring switches the theme of the page for a moment. A check that compares computed styles (`dashboard-page.mjs`) must run without it.

## Panels that stay dark for now

`staysDark` in `web/app/panels.ts` keeps the dark tokens (`.theme-dark`) in panels that have colors of their own. When a panel uses tokens only, the test asks to take it off the list; then look at it in the light theme.

| Panels | Colors in | What breaks in light |
| --- | --- | --- |
| integrations | `web/integrations/dom.ts` | dark fields and buttons with `#eee` text |
