# Using CCC of another computer

The user's guide is [here](GUIDE__other-computers.md). Requirements stand in [access and data](../server/REQ__access-and-data.md).

- **Two servers, not one.** Each computer runs its own CCC. The other one shows its page, as its own version made it, in a frame, and adds only the side bar. So versions may differ: what travels between them (`Overview`, the headers of the door, the messages in `web/app/within.ts`) only ever gets new fields, and unknown ones are ignored.
- **One door.** `computer/adapters/door.ts` is the only part that listens beyond loopback. Another way to it, such as a relay, ends at the same door and needs no trust of its own.
- **A computer is its key.** Both sides show a self-signed certificate, and the ID is the SHA-256 of its public key. Addresses change, so they only say where to look: the last one, the machine name, a question to the local network, then what the user enters.
- **The code** is never sent. Both sides prove that they know it, with an HMAC over both IDs, keyed by scrypt of the code. Somebody in between has another key, so the proof does not fit. It exists only after the user asked for it.
- **Loopback addresses for the page.** Browsers offer clipboard and cryptography only to such an address or to one with a trusted certificate. The tunnel keeps its ports, so that what the page saved in the browser stays.
- **What stays with the person at the computer.** Actions marked `here` are refused for a page that came through the door. This guards against mistakes, not against the guest: whoever may use the terminals can do everything that the user can.
- **Ports of programs** travel as `CONNECT localhost:<port>` over a connection of their own, so WebSockets work. The page asks for it only after a press on a link. The ports of CCC itself are refused.
- **Wiring** is in `server/composition/computers.ts`, because it needs the page and the sessions. Nothing in `src/computer` knows the server.

Not there yet: reaching a computer from outside of its network, and handing work from one computer to another.

## Checks

| Command | Real | Stand-in |
| --- | --- | --- |
| `npx vitest run src/__tests__/computers.test.ts` | door, codes, tunnel, page, ports | projects and sessions; both computers are one process |
| `node scripts/real-tests/computers.mjs` | two servers with homes of their own, Chromium, a terminal, a killed server | both run on one computer |
| `node scripts/real-tests/computers-system.mjs` | two servers on Windows, macOS or Linux, `ccc agent allow`, the network, a shell, staying awake; with `CCC_REAL_LOGIN=1`, only on a computer that is thrown away, what starts CCC at login | both run on one computer |
