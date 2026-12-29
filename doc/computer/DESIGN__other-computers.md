# Using CCC of another computer

The user's guide is [here](GUIDE__other-computers.md). Requirements stand in [access and data](../server/REQ__access-and-data.md).

- **Two servers, not one.** Each computer runs its own CCC. The other one shows its page, as its own version made it, in a frame, and adds only the side bar. So versions may differ: what travels between them (`Overview`, the headers of the door, the messages in `web/app/within.ts`) only ever gets new fields, and unknown ones are ignored.
- **One door.** `computer/adapters/door.ts` is the only part that listens beyond loopback. Another way to it, such as a relay, ends at the same door and needs no trust of its own.
- **A computer is its key.** Both sides show a self-signed certificate, and the ID is the SHA-256 of its public key. Addresses change, so they only say where to look: the last one, the machine name, a question to the local network, then what the user enters. A computer that others use has one key. The one that looks makes a new key for each connecting (`computer/identity.json`, `at`).
- **The code** is never sent. Both sides prove that they know it, with an HMAC over both IDs, keyed by scrypt of the code. Somebody in between has another key, so the proof does not fit. It exists only after the user asked for it, and ends with its time, its use, or when a computer is removed. Tries are checked one after the other and do not end it. Chance decides who is next, and who gives up uses up nothing, so nobody in the network can keep the user out; the other side asks again while it is told `code-busy`. `codeOver` in `computerState` tells the page which code no longer counts.
- **Loopback addresses for the page.** Browsers offer clipboard and cryptography only to such an address or to one with a trusted certificate. It is `ccc-page-<id>.localhost`, not 127.0.0.1, because a page can read the cookies of everything that runs under its own name. The tunnel keeps its ports, so that what the page saved in the browser stays. After each start of CCC or connecting, `number` of the computer is another one, and the page asks for the address again.
- **Signs of life.** While `/overview` waits, the door sends a space every three seconds. After nine silent seconds the other side counts as away, and every connection to it is dropped, because all of them went the same way. Nothing else needs a time limit of its own.
- **The frame** has a `sandbox` and leads nowhere by itself: it cannot replace the page around it, and what it asks for counts only while it is visible and somebody has just pressed something. It writes to the clipboard and does not read it, and takes the keyboard only when it is given it.
- **What stays with the person at the computer.** Actions marked `here` are refused for a page that came through the door. This guards against mistakes, not against the guest: whoever may use the terminals can do everything that the user can.
- **Ports of programs** travel as `CONNECT localhost:<port>` over a connection of their own, so WebSockets work. The browser gets each computer under a name of its own, `ccc-<id>.localhost`, because it keeps cookies, storage and workers for each name: under `localhost` a program there would get those of the programs here. So the port answers to that name only, which the first bytes of a connection say (`asked-name.ts`). Safari finds such names, and so the page in the frame, only if macOS knows them. CCC says so otherwise. The page around the frame asks the user once for each port. The port here is given back after half an hour without a connection, or in the settings. The ports of CCC itself are refused.
- **Giving a computer up** works while it is away. The key moves to `leaving` in `identity.json`, and CCC goes on trying, also after a new start, until that computer has heard it or 30 days are over. What a computer had last is kept too, so its projects stay in the side bar.
- **Wiring** is in `server/composition/computers.ts`, because it needs the page and the sessions. Nothing in `src/computer` knows the server.

Not there yet: reaching a computer from outside of its network, and handing work from one computer to another.

## Checks

| Command | Real | Stand-in |
| --- | --- | --- |
| `npx vitest run src/__tests__/computers.test.ts` | door, codes, tunnel, page, ports | projects and sessions; both computers are one process |
| `node scripts/real-tests/computers.mjs` | two servers with homes of their own, Chromium, a terminal, a killed server | both run on one computer |
| `node scripts/real-tests/computers-system.mjs` | two servers on Windows, macOS or Linux, `ccc agent allow`, the network, a shell, staying awake; with `CCC_REAL_LOGIN=1`, only on a computer that is thrown away, what starts CCC at login | both run on one computer |
