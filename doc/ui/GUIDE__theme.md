# Light and dark

`화면 테마` in the settings: system (default), dark or light. It is kept in `localStorage` of the browser under `ccc-theme`, so it belongs to the address (host and port) of the page.

- `web/app/tokens.css` has both sets. Every color needs a value in both; `src/__tests__/web-theme.test.ts` compares them and computes the contrast (4.5 for text, 3 for fields, buttons, dots and focus) of the pairs it finds in the sources and of a list for what libraries draw. `--yellow-line` and `--border-strong` are for lines that only decorate, not for the edge of a button or a field.
- The ring of the focus lies inside of an element, because lists cut off what is outside. Around a filled button (`.primary`, `.danger`) it lies outside, with `outline-offset:1px`: it has no contrast to the fill. An input without a ring of its own (`outline:none`) needs one on its frame, as `.filter` has.
- Hints in empty fields get their color from one `::placeholder` rule in `web/app/app.css`.
- `web/editor.ts` has the Korean words of the editor libraries. The test reads the installed packages and names each one that is missing.
- `themeScript` in `src/web/presentation/page.ts` sets `data-theme` before the style sheet is read. `web/app/theme.ts` takes over: it follows the choice, the system and other tabs.
- CSS follows by itself. Code that hands colors to a library reads them with `token("--…")` and repeats that in `onTheme(...)`, which returns its removal: terminal and editor.
- In the light terminal xterm darkens colors of programs that could not be read (`minimumContrastRatio`). In the dark one programs keep their colors.
- An extension page gets the scheme of its frame and follows without loading anew. It should use `CanvasText`, `light-dark()` or `prefers-color-scheme`.

## Panels that stay dark for now

`staysDark` in `web/app/theme.ts` keeps the dark tokens (`.theme-dark`) in panels that have colors of their own. When a panel uses tokens only, the test asks to take it off the list; then look at it in the light theme.

| Panels | Colors in | What breaks in light |
| --- | --- | --- |
| dashboard, graph, settings file | `web/dashboard/dom.ts`, `web/graph/draw.ts` | widgets, dialogs and nodes with dark grounds; light text, edges and state dots |
| automation | `web/automation/dom.ts` | dark grounds, blue buttons, pale states |
| extensions | `web/extensions/style.ts` | dark buttons and notices, pale green and orange |
| accounts | `web/accounts/panel.ts` | pale red and blue text |
| integrations | `web/integrations/dom.ts` | dark fields and buttons with `#eee` text |
| environments | `web/environments/panel.ts` | dark fields and buttons, pale red and yellow |
| repositories | `web/repositories/panel.ts` | dark ground of the sheet, pale red and yellow |
| messages | `web/messages/panel.css` | dark field, light button, pale yellow and green |
| server | `web/system/panel.ts` | pale red |

`web/app/activity.css` (sessions) has fallbacks behind tokens and two halos around dots. They work in both themes.
