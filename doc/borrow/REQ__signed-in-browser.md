# Lending a signed-in browser

An agent tests in its own clean browser without asking anybody. What needs the user's account it borrows: a browser in which the user signed in once, on the user's computer, which the agent sees and moves only through CCC.

## Rules

- The user adds a browser for a site under "빌려줄 기기" and signs in there in an ordinary window. It has a folder of its own, so it never touches the browser that the user works with.
- `device_borrow` asks the user on a card. The agreement holds for one address, for this loan or for all sessions of the project, because an address can do something too. The sites of the agreed addresses are open for looking. On the card for a further page the user can also let every address of its site be opened until the browser is given back.
- Everything that reads or does something in a page asks at one place (`border.ts`) whether the site shown now is agreed to. If a page went to another site, the agent learns only its name and can ask for it with `device_borrow`. The page stays as it is meanwhile, so that a sign-in that leads through other sites goes on after the yes. Parts of other sites in a page are left out of the text and covered in the picture.
- Looking and scrolling ask nobody. Every tap, text, key, choice, step back and answer to a question of the page waits for the user's yes. The card shows a picture with a number at each place, and the text word for word. A tap on an area names what its middle meets. A key names what has the focus. Only known keys are pressed, and those that copy or paste are refused under each of their names. A place with a part of another site in it cannot be tapped.
- The user agrees to what the card shows. If the address, the element, its row or card, the text of its form or dialog, or the focus of a key differs when the steps are carried out, CCC stops before that step and tells the agent how far it came. For the steps after the first one the text of the form may differ, because the steps before change it.
- One card at a time: what is asked for while a card is open is refused with these words, and never dropped in silence.
- The answer to a question of the page may be agreed to together with the step that causes it. The card says that the question is not known yet.
- A press that the page never got, because Chrome shows a window of its own over it, is reported as not done.
- After "돌려받기" a yes that was kept counts for that session only after a new yes.
- The session shows while it has something of the user, with "돌려받기". The settings list each kept yes with its full address.
- One session has a browser at a time. Its end, "돌려받기" and the end of the server take the browser back.
- The agent never gets scripts in the page, cookies, a debugging address or the value of a password field. Addresses, also in the text and the log, keep the names of what follows `?` and lose the values. What a page itself writes into its log or shows as text is not searched for secrets.
- A message of CCC to the agent never holds words of a page. Those are only in the answers of the tools.
- The browser is driven through a pipe. It opens no port, so nothing in a container reaches it around CCC, and `~/.ccc` is never opened for a container.
- An agent that runs on the computer itself has the rights of the user. The card says that CCC cannot hold it back.

## Where it is

| Part | File |
| --- | --- |
| Loans: who has what, what was agreed, when to ask | `src/borrow/application/loans.ts` |
| Driving Chrome or Edge | `src/borrow/adapters/browser.ts` |
| What of a page reaches the agent | `src/borrow/adapters/border.ts` |
| Finding it, the window for signing in, whether a folder is in use | `src/borrow/adapters/chrome.ts` |
| Tools of the agent | `src/borrow/presentation/tools.ts` |
| Cards and settings page | `web/borrow/` |

Signing in happens in a browser that nothing drives, because sites refuse the sign-in in a driven one. Whether a browser is in use is asked of its folder and never stored. `notes.json` exists only so that a session learns after a restart that its loan is over.

A question that CCC itself asks stands above the terminal of its session, and the session counts as waiting everywhere, because no terminal shows such a question.

## Checked by

`borrow-loans.test.ts` (rules, with a stand-in), `borrow-browser.test.ts` and `borrow-border.test.ts` (a real Chrome, left out where there is none), `scripts/real-tests/borrow-page.mjs` (from the settings to the card, a killed server, two sessions). Uploading a file and Safari or Firefox are not supported.
