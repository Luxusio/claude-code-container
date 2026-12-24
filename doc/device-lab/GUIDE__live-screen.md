# Live screens

A person can watch an app of the agent and use it directly. Device Lab provides the picture and the input. Who may watch, and whether the person or the agent is in control, is decided by the program that starts the screen.

`packages/device-lab/providers/live-entry.mjs` runs beside the app, in the container of the session:

- `list` prints the screens that exist now, as JSON: `id`, `kind`, `title`, `address` and the CCC `session` if it is known.
- `<screen id>` shows that screen over standard input and output until the input closes. It opens no port. The caller starts it with `docker exec -i`.

Titles, addresses, names and questions come from the app. Treat them as untrusted text.

## Parts

| Part | Decides |
| --- | --- |
| `domain/live-control.mjs` | Which requests are valid |
| `application/live-control.mjs` | Order of input, held keys and buttons, how many pictures are underway |
| `ports/live-control.d.mts` | What a kind of screen provides (`LiveSource`) |
| `contracts/live-wire.mjs` | How events, pictures and requests are written to the stream |
| `display/x11-live.mjs`, `display/web-live.mjs` | The two kinds that exist |

A further kind, such as a simulator or another computer, adds a `LiveSource` and an entry in `list`. The viewer does not change.

## Rules

- Press, move and release are separate, so a drag, a long press and a selection work as with a real mouse.
- Moves that follow each other are joined. Nothing else is skipped or reordered.
- A held key or button is let go when the viewer leaves, also after a press whose outcome is unknown. Letting go is never refused.
- At most two pictures are underway. The viewer answers each with `shown`. A slow connection therefore gets fewer pictures and not older ones.
- A picture covers only the changed area. Its coordinates are the pixels that input uses.

## X display

One connection to display `:99` reads changed areas (DAMAGE) and sends input (XTEST). Text goes through `xdotool`, because letters such as Korean need a change of the keyboard mapping. It is listed only while an app shows a window there, because it always runs for the clipboard. It is not started by looking at it, and its size cannot be changed.

## Web page

The viewer joins the browser of the agent through its DevTools port, so both see the same page. The managed `chrome-devtools` server opens that port only if `CCC_LIVE_WEB=1` is set for the first process of the container. CCC sets it for a container with its own network, where only programs of the container reach the port. A container on the host network lists no web page.

The question of `alert`, `confirm`, `prompt` or of leaving a page is not part of the picture. It arrives as the event `question` and is answered with `answer`. The open list of a `<select>` and a file dialog are not in the picture either. The list still works with the arrow keys and Enter.

## Verification

`src/__tests__/device-lab-live-control.test.ts` covers the rules. `node scripts/real-tests/live-screen.mjs` checks both kinds in a container of its own, with the real DevTools server of the agent.
