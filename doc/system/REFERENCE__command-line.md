# CCC command reference

Containers, profiles and commands of the `ccc` command line. For installation and the page in Chrome, see the
[README](../../README.md). For virtual machines and devices, see [Device Lab](REFERENCE__device-lab.md).

## Quick Start

```bash
ccc                        # Run Claude in current project
ccc --continue             # Continue previous session
ccc shell                  # Open bash shell
ccc npm test               # Run arbitrary command
```

## Commands

```bash
ccc                        # Run Claude
ccc shell                  # Open bash shell
ccc <command>              # Run command in container
ccc stop                   # Stop container
ccc rm                     # Remove container
ccc status                 # Show all containers
ccc doctor                 # Health check
ccc labs                   # Show lab-runner container VM readiness
ccc labs smoke             # Non-starting lab-runner VM smoke check
ccc labs shell             # Open bash in the built-in lab-runner profile
ccc clean                  # Clean stopped containers/images
ccc runtime                # Print detected container runtime + flavor
ccc agent serve            # Start the project coordinator and print the private CCC Web link
```

## Container Runtime (Docker or Podman)

`ccc` works with either Docker or Podman. At startup it detects which
runtime is available and picks it automatically.

```bash
ccc runtime                # e.g. runtime=podman version=5.2.3 flavor=podman-rootless socket=...
```

**Selection order (first hit wins):**

1. `--runtime <docker|podman>` CLI flag
2. `CCC_RUNTIME=docker|podman` environment variable
3. `podman` on PATH → Podman
4. `docker` on PATH → Docker

**Podman specifics handled automatically:**

- **Rootless Podman on Linux**: `--userns=keep-id` is added so host UID maps
  to the container `ccc` user. No manual UID remapping needed.
- **SELinux**: bind mounts get the `:Z` relabel suffix when SELinux is
  enforcing. Gate via `CCC_SELINUX_RELABEL=auto|force|off` (default `auto`).
- **podman machine (macOS/Windows)**: treated like Docker Desktop —
  `host.docker.internal` rewriting and the localhost proxy both apply.
- **Host daemon access** is off by default. Use `CCC_DOCKER_SOCKET=1 ccc claude` only for trusted projects. This grants control of the host daemon. A legacy container with the socket is preserved and requires explicit opt-in or manual recreation after saving its files.
- **Podman socket** (opt-in only): `$XDG_RUNTIME_DIR/podman/podman.sock` (rootless) or
  `/run/podman/podman.sock` (rootful) is substituted for `/var/run/docker.sock`
  on the host side; containers still see `/var/run/docker.sock`. Start it
  with `systemctl --user start podman.socket` if tools inside the container
  need to talk to the runtime. Override the path with
  `CCC_RUNTIME_SOCKET=/custom/socket` when needed.

If neither runtime is installed, `ccc` exits with a clear error.

### Docker contexts and Colima

Colima's Docker runtime uses the existing Docker adapter. Select its Docker
context and choose Docker explicitly when Podman is also installed:

```bash
colima start --runtime docker
docker context ls
DOCKER_CONTEXT=colima ccc --runtime docker
```

The example uses the default Colima context; use the context shown for your
profile. `DOCKER_CONTEXT` takes precedence over `DOCKER_HOST`. Failed context
inspection does not select the shadowed host or grant Docker Desktop features.

With `CCC_DOCKER_SOCKET=1`, `CCC_RUNTIME_SOCKET` specifies the socket **on the daemon host or VM** that is
mounted into the CCC container, where it appears as `/var/run/docker.sock`.
Without an override, Docker retains the daemon's `/var/run/docker.sock` source.
The macOS `~/.colima/<profile>/docker.sock` connection endpoint is not
automatically used as that bind source. Custom sources still require matching
mount and daemon identity proofs.

The Docker Desktop SSH-agent bridge is enabled only for verified Desktop.
Other macOS engines omit that bridge; SSH-key mounts retain their existing
behavior. Colima VM sharing must include your project and CCC state paths;
configure additional mounts as described in the [Colima FAQ](https://colima.run/docs/faq/).
Real Mac Colima acceptance for writes/ownership, socket access, SSH, networking
and join/restart remains pending; portable tests alone do not certify those paths.

## Antigravity CLI

Use `ccc agy` or `ccc antigravity`. Run `ccc agy login` for interactive sign-in.
CCC installs Google's native CLI on first use and retains the existing
`~/.gemini` mount because Antigravity keeps data under `~/.gemini/antigravity-cli`.
A saved Gemini preference resolves to agy. Use `ccc --default agy` to save it explicitly.

## Project agent sessions

Start `ccc agent serve` in a trusted repository. In another terminal run
`ccc agent open claude` or `ccc agent open codex`. See the
[delegation commands and limits](../agent/REQ__session-delegation.md)
before launching children in the same working tree.

## Profiles

Switch between different Claude and Codex accounts. Each profile has its own Claude login, Codex login and container, fully isolated. The account used without `CCC_PROFILE` is the built-in profile `default`.

```bash
ccc profile add work       # Create profile
ccc profile list           # List profiles (always includes default)
ccc profile rm work        # Remove profile (default cannot be removed)

CCC_PROFILE=work ccc       # Run with profile
```

### Usage display

`CCC_PROFILE` selects a single profile. Otherwise, each tool uses its configured account pool. On macOS, the fallback shows `mac` and `default` for Claude and Codex, and `mac` for Antigravity. Two profiles can refer to the same account and share one allowance.

Claude and Codex query provider usage endpoints with existing access tokens. These internal endpoints may change. Sign in or renew with the corresponding CLI if necessary. Antigravity uses its native `agy usage --json` command. Missing windows are omitted. No prompts are sent.

### Optional account routing

```bash
export CCC_CLAUDE_ACCOUNTS=mac,work
export CCC_CODEX_ACCOUNTS=mac,work
export CCC_AGY_ACCOUNTS=mac
ccc agy
ccc claude
ccc codex
```

Use `mac` alone for the default macOS login, or list existing CCC profiles such as
`default` and `work`. Each new launch chooses the eligible account with the fewest
active routed sessions for that tool. Order breaks ties. Explicit `CCC_PROFILE`
wins. The pool does not measure remaining quota or move running sessions.
Use `CCC_PROFILE=work` for account administration or to resume a specific profile.

The Mac route reads the Claude Code or Antigravity Keychain login, or Codex's default
ChatGPT file login. The host CLI handles renewal. Only short-lived access
credentials and required account metadata enter container shared memory.
Use only trusted projects and runtimes. Antigravity supports the Mac account only in this pool. Mac sessions omit the Claude, Antigravity and Codex
profile binds and use separate container-local settings and history. Replacing
that container can discard those settings and history. Host profile MCP
forwarding and Codex harness setup are skipped in this mode. For those features
use an ordinary CCC profile, which retains its existing mounts and CLI renewal.
Changing the Mac account while a session is running stops renewal for that session.

Everything ccc keeps on the host lives in `~/.ccc`:

```
~/.ccc/
├── config.json            # settings, including `ccc remote` configs
├── profiles/<name>/       # claude/, claude.json, codex/ — one folder per account
├── run/                   # locks and clipboard files; safe to delete when no session runs
├── devices/               # device lab state shared with containers (read-only)
└── device-broker-private/ # host-only device broker state (keys, VM images)
```

An older `~/.ccc` (with `claude/`, `codex/`, `locks/`, `remote/` at the top) is moved into this layout on the first start while no ccc session is running; each existing container is recreated once. Named profiles created before this layout sign in to Codex once. Details: [REQ__ccc-home-layout](../common/REQ__ccc-home-layout.md).

Profiles are for **credential directory isolation** only. For environment variables (API keys, backend URLs), use [mise environments](../mise-environments.md):

```toml
# mise.toml
[env]
ANTHROPIC_BASE_URL = "http://host.docker.internal:11434/v1"
ANTHROPIC_API_KEY = "dummy"
```

## Worktree Workspaces

```bash
ccc @feature               # Create workspace + run Claude
ccc @feature --continue    # Continue in workspace
ccc @                      # List workspaces
ccc @feature rm            # Remove workspace
```

Each workspace has its own container and can run simultaneously.

## SSH

SSH keys and agent are auto-mounted from host. No setup required.

Every local container invocation mounts the registered credential directories
for all supported coding tools (Claude, Codex, Gemini, and OpenCode), regardless
of which tool or shell command starts the container.

```bash
# If SSH isn't working:
ssh-add ~/.ssh/id_ed25519   # Add key to agent
ccc rm && ccc               # Recreate container
```

## Environment Variables

Host env vars are auto-forwarded (except system vars like `PATH`, `HOME`).

For per-project env configuration (API keys, LLM backends), see [mise environments guide](../mise-environments.md).

For running a local LLM (llama.cpp) with ccc, see [local LLM guide](../llamacpp.md).

## Fork maintenance and upgrades

This fork follows upstream while retaining the fixes described in the
[preservation contract](../runtime/REQ__upstream-fork-preservation.md).
Fetch and inspect `upstream` before beginning changes; adapt remaining fixes to
upstream's current implementation and keep each behavioral change in a focused
commit. Harness engine fixes are maintained separately from CCC's integration.

Linux/WSL project writes use the host user's numeric identity, with separate
tool caches for each identity. Existing running containers are preserved during
upgrades; stop them when their work has finished, then start CCC to apply an
update. Retained state is migrated only when its source and previous owner can
be verified. See [ownership and recovery](../runtime/REQ__host-project-ownership.md)
for the supported mappings and refusal conditions.
