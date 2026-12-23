# Remove `ccc remote`

`ccc remote` ran a session in a container on another computer over SSH and kept the
project synchronized in both directions with Mutagen. It existed so that the user could
run, build and test on their own computer what the AI had developed. The AI now runs and
tests its work itself, so the command, its Mutagen, Tailscale and SSH code, its tests and
its documents are gone.

`ccc remote` has no special meaning any more. Like any other unknown word it is a command
to run in the container.

CCC does not touch what the command left behind:

- On the computer that ran it: `remote` in `~/.ccc/config.json`, `~/.ccc/remote/*.json`,
  and Mutagen sync sessions. `mutagen sync list` shows them, and
  `mutagen sync terminate <identifier>` ends one.
- On the computer it connected to: the containers, and `~/.ccc/remote-runtime`.

The migration of an old `~/.ccc` no longer moves `~/.ccc/remote/*.json` into `config.json`.

Not affected: port forwarding (localhost proxy), the browser in the container, device
testing, Git remotes, and the planned connection of the user's own devices over Tailscale.
