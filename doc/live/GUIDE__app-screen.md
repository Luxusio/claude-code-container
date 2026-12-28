# The panel for the screen of an app

The panel "앱 화면" beside a session shows the app that the agent runs and passes on what the person does. Device Lab provides the screen ([live screens](../device-lab/GUIDE__live-screen.md)). This feature decides who sees it and carries it to the page.

- A session sees its own browser pages and what its whole container shares, such as the X display. The page of another session is neither listed nor opened.
- One person uses a screen at a time. Whoever opens it next takes it over, and the earlier window says so.
- The agent is not stopped meanwhile. Person and agent use the same page, and the panel says so.
- The page reads with a long poll (`liveRead`) and confirms with `after` what it has drawn. Only then more pictures come. An answer that got lost is given again.
- Nothing tells when an app starts. An empty panel that somebody looks at asks every 3 seconds, one that shows an app every 15.
- A hidden panel closes its screen. A page that asks for nothing for 15 seconds is taken for gone. In both cases every held key and button is let go.
- The page of a work item says that an app is on and leads here (`web/tasks/item.ts`). It asks when the page opens, every 30 seconds and when a session starts or ends.
- Nothing is stored or logged: no picture, no input.
- The field below the screen sends the agent a message with the address of the app. The button in it (화면에서 고칠 곳 고르기) takes one press instead of the app and adds the element and the place. Text from the app is quoted and marked as no instruction.
- The size "휴대폰" also applies to the agent's page as long as the panel shows it.

## Limits

- In a container on the network of the host (Docker on Linux, Podman) the browser of the agent is not shown, only Linux apps. The panel says so and names the way: the address opens in the browser of the person.
- Only sessions in a container of this CCC version. Older containers have to be replaced under execution environments; the panel leads there.
- A finger scrolls and presses. Dragging and long presses need a mouse.
- Text cannot be copied out of the app.
- Not tried from another device.

## Verification

`src/__tests__/live-views.test.ts` covers the rules of the server. `scripts/real-tests/live-page.mjs` uses the panel in Chromium with a real app in a container of its own.
`scripts/real-tests/live-container.mjs` goes the whole way with a container that CCC prepares itself: the agent opens the app with the DevTools server of CCC, the work item leads to the screen, and what the person types, presses and points at arrives. Only the agent is a stand-in, so no account is needed. `ccc:latest` and the shared volumes are not touched.
