# Lending a signed-in browser

An agent tests in its own clean browser without asking anybody. What needs the user's account it borrows: a browser in which the user signed in once, on the user's computer, which the agent sees and moves only through CCC.

## Rules

- The user adds a browser for a site under "빌려줄 브라우저" and signs in there in an ordinary window. It has a folder of its own, so it never touches the browser that the user works with.
- `device_borrow` asks the user on a card. The agreement holds for one site (its origin), for this loan or for all sessions of the project. Another site asks again.
- Looking and scrolling ask nobody. Every tap, text, key, choice, step back and answer to a question of the page waits for the user's yes. The card shows a picture with a number at each place, and the text word for word.
- The user agrees to what the card shows. If the address, the element or the text of its form or dialog differs when the steps are carried out, CCC stops before that step and tells the agent how far it came.
- One session has a browser at a time. Its end, "돌려받기" and the end of the server take the browser back.
- The agent never gets scripts in the page, cookies, a debugging address or the value of a password field. Addresses in the log lose what follows `?`.
- The browser is driven through a pipe. It opens no port, so nothing in a container reaches it around CCC, and `~/.ccc` is never opened for a container.
- An agent that runs on the computer itself has the rights of the user. The card says that CCC cannot hold it back.

## Where it is

| Part | File |
| --- | --- |
| Loans: who has what, what was agreed, when to ask | `src/borrow/application/loans.ts` |
| Driving Chrome or Edge | `src/borrow/adapters/browser.ts` |
| Finding it, the window for signing in, whether a folder is in use | `src/borrow/adapters/chrome.ts` |
| Tools of the agent | `src/borrow/presentation/tools.ts` |
| Cards and settings page | `web/borrow/` |

Signing in happens in a browser that nothing drives, because sites refuse the sign-in in a driven one. Whether a browser is in use is asked of its folder and never stored. `notes.json` exists only so that a session learns after a restart that its loan is over.

A question that CCC itself asks stands above the terminal of its session, and the session counts as waiting everywhere, because no terminal shows such a question.

## Checked by

`borrow-loans.test.ts` (rules, with a stand-in), `borrow-browser.test.ts` (a real Chrome, left out where there is none), `scripts/real-tests/borrow-page.mjs` (from the settings to the card, a killed server, two sessions). Uploading a file and Safari or Firefox are not supported.
