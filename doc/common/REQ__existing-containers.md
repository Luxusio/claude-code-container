---
type: REQ
status: active
created: 2026-12-28
source: user decisions of 2026-12-28 ("먼저 물어보기", "그대로 두고 알려만 주기")
---

# What happens to a container that a project has already

A container is used as it is. That CCC would make it differently today is no
reason to change it. `containerFitness` in
`src/container/domain/container-fitness.ts` is the only place that decides.

1. **Left alone.** It cannot be proved to be CCC's container of this project, or
   the engine does not say everything about it. Nothing is started, stopped or
   removed. The message names the way out.
2. **Made anew, only after a yes.** The question names the reason, what is lost
   and what stays. Without a terminal nobody can say yes, and nothing is removed.
   The reasons are these five:
   - it has access to this computer that CCC would not give it: all rights, a
     Docker socket without `ccc docker-access on`, a device or group, a folder
     that is none of CCC's for this project and profile, or, before it is started
     again, writing where it should only read;
   - before it is started again: it has a network of its own on an engine without
     a VM, from which its sessions cannot reach CCC (see
     [REQ__container-isolation.md](../container/REQ__container-isolation.md));
   - it was made for another user ID;
   - it was made before `LOWEST_SHAPE`, a number that is raised by hand;
   - the engine refuses to start it.
3. **Started again.** It runs, and something else is on this computer now at the
   path of a folder that it writes to. No files are lost. While another session
   is in it, a new one is refused instead.
4. **Used** in every other case. An update of CCC never replaces it, and no new
   image is downloaded for it.

A container without the label `ccc.tools=own` was made when containers still had
the folders of Gemini, Antigravity and OpenCode of the computer. It goes on with
them, sign-ins and conversations included; a new one has its own.

A container that goes on without something, such as the newer image or a folder
that new containers have, says so in one line, once. `ccc rm` and then `ccc`
makes a new one. A test in `docker-args.test.ts` lists the places of a new
container and asks whether older ones can go on whenever that list changes.

Before a session joins, CCC proves whose container it is. Where trying again
does not help (it is paused, another container has the name, another folder is at
the path), the message says what does (`src/session/domain/unusable-container.ts`).
A folder of the user that is gone, such as `~/.ssh`, is made for the user before
the start, since the engine would make it for root.
