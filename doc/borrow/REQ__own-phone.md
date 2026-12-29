# Lending a phone of the user

What a new Android cannot show is tried on a real phone: the agent's own app on it, or an app in which the user is signed in. The rules for loans and cards are those of the [signed-in browser](REQ__signed-in-browser.md), with an app in place of a site.

## Rules

- The user adds a phone with a cable under "빌려줄 기기". The phone asks once whether this computer may do that. It needs Android 11 or newer.
- `device_borrow` with `phone` and the address `test` asks whether the agent may put its own app on the phone. Inside of such an app nobody is asked, as the user decided. With the name of an app the agent sees that one, and every tap, text and key is asked on a card.
- An app counts as the agent's own only if CCC installed this very file, and only as long as the time of its first installation is the same. An app of the user is never replaced: the agent is told to give its app another name. The app gets no permission by itself, so a question of Android is one more window that the user decides about.
- Only windows of agreed apps leave the phone. What lies over them, such as the bar with the notifications or the keyboard, is black in the picture. If an app lets another one shine through, nothing is shown. The windows are asked for before and after a picture and must be the same, otherwise it is thrown away.
- A tap happens only while the same window is in front, and at the place that the user saw: the same kind, name and row. What has no name must still look the same as on the card. Otherwise CCC stops and tells the agent how far it came. The place must be in the app in front, not in one that shows beside it.
- Looking around is free, so scrolling always moves far enough that no app can take it for a press.
- The agent's own app is free only while no app of the user is seen beside it.
- Text goes through the clipboard of the phone. What the user had copied as text is put back once the field has the text, because a busy app takes it only later. A field that stays as it was is told to the agent.
- The agent gets no shell, and the log only of its own apps. The keys for home, the last apps and the volume are refused.
- CCC holds the phone through USB itself and starts no adb server, because such a server is open to every program that reaches this computer. If another program has the phone, the user is told to close it. If this computer does not let CCC open it, the user is told what to install.
- The phone stays on while it is lent. Taking it back or pulling out the cable ends that. The apps of the agent are ended when it goes back.

## Where it is

| Part | File |
| --- | --- |
| Which windows are on the screen, and what may be seen of them | `src/borrow/adapters/android/windows.ts` |
| The picture without the rest | `src/borrow/adapters/android/picture.ts` |
| Looking, tapping, installing, log | `src/borrow/adapters/android/lent.ts` |
| Holding a phone by its cable | `src/borrow/adapters/android/usb.ts` |

Checked by `borrow-phone.test.ts` with a stand-in, and by `scripts/real-tests/borrow-phone.mjs` with an emulator in place of the phone. The cable itself needs a real phone.
