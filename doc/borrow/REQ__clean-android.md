# A new Android for each test

An agent borrows an Android that is as after its first start, does with it what it wants, and gives it back. It is thrown away then. Nobody is asked, because nothing of the user is on it.

## Rules

- `device_borrow` with `android` answers with the first picture, or within 40 seconds with "starting", and CCC tells the agent when it runs.
- The emulator of Android Studio is used, with the newest Android that is installed. CCC installs nothing. What is missing is told to the agent and on the settings page, with the way to get it.
- The first start is saved once per version of the emulator and of Android. Each later one begins from there in seconds, and several run at once. None of them writes anything down.
- It ends when the agent gives it back, its session ends, the user turns it off, the server ends, or nobody used it for 30 minutes. What a server left that ended suddenly is turned off at the next start. It is known by its folder, so an emulator of the user is never touched.
- CCC speaks to Android itself and starts no adb server, because such a server is open to every program that reaches this computer and hands out the phones of the user too. The user's own adb does not find our emulators.
- With less than 4 GB of free memory none is started.
- An app comes from an `.apk` in the project. CCC installs a copy, so a link in the project leads nowhere else.
- Text goes through the clipboard of the device with the server of scrcpy, because Android itself types only plain letters.

## Where it is

| Part | File |
| --- | --- |
| Who has one | `src/borrow/application/clean.ts` |
| Finding the emulator and an Android | `src/borrow/adapters/android/sdk.ts` |
| Starting, saving, turning off | `src/borrow/adapters/android/emulator.ts` |
| Speaking to Android and to the emulator | `src/borrow/adapters/android/link.ts`, `console.ts` |
| Looking, tapping, installing, log | `src/borrow/adapters/android/phone.ts` |

Checked by `borrow-android.test.ts`, and with a real emulator by `scripts/real-tests/borrow-android.mjs`, which needs the tools of Android and is not part of the page checks.
