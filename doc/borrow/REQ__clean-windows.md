# A new Windows for each test

As the [new Android](REQ__clean-android.md): an agent borrows a Windows that is new, does with it what it wants, and it is thrown away. Nobody is asked.

## Rules

- It is the Sandbox that belongs to Windows, from Windows 11 24H2 on. CCC turns on nothing by itself. What is missing is told to the agent and on the settings page.
- Windows allows only one at a time. One that is open already is never touched, because it can be the user's.
- It shares two folders with the computer. From one it can only read, into the other one only it writes. CCC opens files there without following links. The clipboard, camera, microphone, printers and graphics card are not shared. It has the network, as the new Android does.
- A helper in it carries out what the agent asks for: a picture and the names of what the window in front shows, taps, text in every language, keys, commands in PowerShell, files of the project. Values of password fields are left out.
- It ends when the agent gives it back, its session ends, the user turns it off or closes its window, the server ends, or nobody used it for 30 minutes. That also holds while it still starts. One that could not be turned off, or that a server left which ended suddenly, is turned off at the next start of the server and before the next Sandbox. Its folder with its id stays until then.

## Where it is

| Part | File |
| --- | --- |
| Who has one | `src/borrow/application/clean.ts` |
| Starting and ending the Sandbox | `src/borrow/adapters/windows/sandbox.ts` |
| Asking the helper, and what an agent reads | `src/borrow/adapters/windows/guest.ts` |
| The helper | `scripts/windows-guest/guest.ps1` |

Checked by `borrow-windows.test.ts` with a stand-in for the program of the Sandbox, and by `scripts/real-tests/borrow-windows.mjs` with the real helper on a Windows that nobody works on. Starting the Sandbox needs a computer with Windows 11.
