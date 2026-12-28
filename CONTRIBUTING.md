# Contributing Guide

Development guide for claude-code-container (ccc).

## Development Setup

### Requirements

- Node.js 24.15 or newer, but not 25, which gets no more updates and which Appium refuses. Releases are built with Node.js 24.
- Either **Docker** or **Podman** (Podman is preferred when both are installed)
- npm

### From Source

```bash
git clone https://github.com/Luxusio/claude-code-container.git
cd claude-code-container
npm install && npm run build

# Build the container image with whichever runtime you have:
docker build -t ccc .     # or
podman build -t ccc .     # reads Containerfile automatically
```

Local builds are never auto-replaced by the registry image. The CLI detects
dev builds by the absence of a `cli.version` image label.

To force a specific runtime during development:

```bash
CCC_RUNTIME=podman node dist/index.js runtime
# or
node dist/index.js --runtime docker status
```

### Device Lab packages

Device Lab is split into npm workspaces in the same repository. The root CLI
owns containers and sessions; `@ccc/device-lab` owns providers and the host
broker; `@ccc/device-lab-mcp` owns MCP tools and responses; `@ccc/hyper-v` owns
its typed Windows library. X11 screen controls use the Device Lab provider and
the same public actions with `deviceId: "x11-current-display"`.

Run `npm ci` once at the repository root, then `npm run build:packages` to build
core dependencies. Individual builds use `npm run build --workspace <name>`.
`npm run build` also embeds the runtime packages in the CCC distribution, so end
users still install only CCC. The build and an install check only the types of
what runs; `npm run typecheck` checks those of the tests and tools.
`npm run test:packages` checks package boundaries
and the extracted distribution; normal unit tests use `npm test`. Native provider
E2Es still require their corresponding host and devices.

See [the package architecture decision](doc/device-lab/ADR__workspace-packages.md)
for dependency and asset ownership.

Keep Windows and Linux dependency trees separate. When the checkout is mounted
from Windows into a Linux container, run Linux installs and builds in a separate
Linux-owned checkout or Docker builder. Linux workspace symlinks can prevent
Windows npm from cleaning the shared `node_modules` directory.

If Windows `npm ci` fails unlinking a workspace link, preserve the dependency
tree outside the repository and reinstall from PowerShell:

```powershell
$backup = Join-Path (Split-Path -Parent $PWD.Path) ("ccc-dependencies-backup-" + [guid]::NewGuid().ToString("N"))
Move-Item -LiteralPath .\node_modules -Destination $backup -ErrorAction Stop
npm ci
if ($LASTEXITCODE -eq 0) { npm run build }
```

Do not delete a workspace link's target. Keep the backup outside the repository
so source snapshots and nested VM tests do not include it. If moving fails,
inspect the link and the original error before changing permissions.

### Build Commands

| Command | Description |
|---------|-------------|
| `npm install` | Install dependencies |
| `npm run build` | Build workspaces, CLI and embedded distribution |
| `npm test` | Run tests (vitest) |
| `npm run test:watch` | Run tests in watch mode |

### Running Locally

```bash
# Run CLI directly from source
node dist/index.js

# Or link globally for development
npm link
ccc
```

## Architecture

### Directory Layout

[The home layout](doc/common/REQ__ccc-home-layout.md) describes `~/.ccc`: profiles, session
locks, settings, and how older homes are migrated. `~/.ccc/server` belongs to CCC Web, see
[what it stores](doc/terminal/REQ__session-server.md#what-is-on-disk).

Containers share two Docker volumes: `ccc-mise-cache` (tools of mise) and
`ccc-codex-packages` (packages of the Codex daemon). Images made for another user ID on
Linux have their own, with that ID in the name.

### Container Structure

```
Container (ccc-<project>-<hash>):            # No profile
Container (ccc-<project>-<hash>--p--work):   # Profile "work"

├── /project/<project>-<hash>   # Project path mount
├── /home/ccc/.claude           # Claude config mount (profile-specific)
├── /home/ccc/.codex            # Codex config mount (profile-specific)
├── /home/ccc/.ssh              # SSH keys (read-only)
├── /tmp/ssh-agent.sock         # SSH agent socket
└── /home/ccc/.local/share/mise # mise cache (named volume)
```

### Profile System

Profiles provide credential directory isolation. Each profile gets separate `~/.ccc/profiles/<name>/{claude/,claude.json,codex/}` entries mounted into its own container.

- `CCC_PROFILE` env var selects the profile at runtime
- No profile → the `default` profile, `~/.ccc/profiles/default/` (older homes are migrated on first start; see doc/common/REQ__ccc-home-layout.md)
- Container naming: `ccc-{projectId}--p--{profile}`
- Session locks use `--` separator: `{projectId}--p--{profile}--{sessionId}.lock`
- `getClaudeDir(profile?)`, `getClaudeJsonFile(profile?)` and `getCodexDir(profile?)` in `utils.ts` resolve paths through `home-layout.ts`
- Environment variables (API keys, backends) are NOT managed by profiles — use `mise.toml` `[env]`

### Image Management

| Scenario | Behavior |
|----------|----------|
| npm install (first run) | Auto-pulls matching version from Docker Hub |
| npm update | Detects version mismatch, auto-pulls new image |
| Local `docker build -t ccc .` | Uses local image, never auto-replaced |
| Offline with stale image | Warns but continues with existing image |
| Offline with no image | Error with instructions to build locally |

Override the registry: `export CCC_REGISTRY=myregistry/claude-code-container`

### Image Resolution

The CLI uses Docker image labels (`cli.version`) to manage versions:

1. Local `ccc` with **no label** → dev build, use as-is (never auto-replaced)
2. Local `ccc` with **matching label** → correct version, use as-is
3. **Mismatch or missing** → pull `DOCKER_REGISTRY_IMAGE:CLI_VERSION`, tag as `ccc`
4. Pull failure with stale image → warn, continue
5. Pull failure with no image → error with manual build instructions

### Session Lifecycle

1. **Start**: `ccc` runs → container created/started + session lock file created
2. **Running**: Multiple sessions possible for the same project (different lock files)
3. **Exit**: Lock file deleted → container auto-stops if no active sessions remain
4. **Crash recovery**: Stale lock files cleaned up on next `ccc` run

Container names are fixed per path hash, so `claude --continue` and `--resume` work correctly.

### Auto Container Upgrade

When the ccc image is rebuilt (locally or via registry pull), the next `ccc` run detects the SHA mismatch and automatically recreates the container. If other sessions are active, it defers the upgrade with a message.

### Environment Variable Forwarding

1. **Auto-forwarded from host**: All env vars except system ones (PATH, HOME, etc.)
2. **Locale/Timezone**: `LANG`, `LC_*`, `TZ` auto-forwarded; defaults to `en_US.UTF-8` and auto-detected timezone
3. **Container marker**: `container=docker` auto-set inside container

### Transparent Localhost Proxy (macOS/Windows)

On macOS/Windows, `--network host` doesn't truly share the host network (runs in a VM). A transparent proxy handles this:

1. iptables REDIRECT rule captures all TCP traffic to `127.0.0.1`
2. Proxy tries connecting to `localhost:PORT` first (container server)
3. On ECONNREFUSED, falls back to `host.docker.internal:PORT` (host server)
4. On Linux, this is skipped entirely (`--network host` works natively)

### Signal Handling

- SIGINT (Ctrl+C), SIGTERM, SIGHUP: cleanup and exit
- Normal exit: delete lock file, stop container if no other sessions

## Project Structure

| Folder | Content |
| --- | --- |
| `src/<feature>/` | One feature with the layers it needs. [Feature modules](doc/architecture/GUIDE__feature-modules.md) explains the layers and the checks. |
| `src/*.ts` | Entry points and compatible facades. `src/index.ts` is the CLI. |
| `src/__tests__/` | Vitest tests |
| `web/` | The page of CCC Web. [Feature contract](doc/architecture/GUIDE__feature-contract.md) explains how a feature connects to its server and page. |
| `packages/`, `device-lab-mcp/` | npm workspaces: Device Lab, Hyper-V, the Plugin SDK and built-in plugins |
| `scripts/` | Build, tests and files for the image. `scripts/install.js` is the installer behind `npm run install:global` and `postinstall`. |
| `doc/` | Requirements, designs and guides by feature |
| `dist/` | Build output, ignored by Git |

CCC Web is started with `ccc agent serve`. Its server is in `src/server` and `src/web`, the
process that keeps the terminals in `src/terminal`. Start with
[who owns what](doc/terminal/REQ__session-server.md).

## Key Components

### Container Runtime (`container-runtime.ts`)

- `runtimeCli()`: Returns `"docker"` or `"podman"` — the string to pass as the first arg of `spawnSync` anywhere a container CLI is invoked. **Never hardcode `"docker"`** in source outside this file.
- `getRuntimeInfo()`: Cached detection result (runtime, flavor, version, socket path, rootless, remote).
- `setRuntimeOverride(name)`: Apply `--runtime` flag at CLI entry.
- `bindMountArgs(host, container, {readonly})`: Emits `-v <host>:<container>[:ro][:Z]` with SELinux relabel applied on rootless Podman.
- `runtimeExtraRunArgs()`: Returns `["--userns=keep-id:uid=1000,gid=1000"]` on rootless Podman (maps host user to container `ccc` UID 1000); empty otherwise.
- `isContainerHostRemote()`: True for Docker Desktop or podman machine (use instead of `isDockerDesktop()` in new code).

### Container Management (`docker.ts`)

Despite the filename, this module is runtime-agnostic — every `spawnSync`
call goes through `runtimeCli()`.

- `ensureImage()`: Label-based version matching with auto-pull from registry
- `getImageLabel()`: Read image labels
- `pullImage()` / `tagImage()`: Registry image operations
- `startProjectContainer()`: Create/start project container
- `stopProjectContainer()` / `removeProjectContainer()`: Container lifecycle
- `isContainerImageOutdated()`: SHA-based container upgrade detection

### Session Management (`session.ts`)

- `createSessionLock()`: Create session lock file
- `removeSessionLock()`: Delete lock file
- `hasOtherActiveSessions()`: Check for other active sessions
- `cleanupSession()`: Cleanup session (delete lock + decide container stop)
- `setupSignalHandlers()`: Register signal handlers

### mise Integration (`index.ts`, `scanner.ts`)

- `ensureMiseConfig()`: Check for `mise.toml` or `.mise.toml`, offer to create `mise.toml` if both are missing
- `scanVersionFiles()`: Find version files of the project, which help to detect its tools

### Localhost Proxy (`scripts/localhost-proxy`, Go)

- `routeProxyConnection()`: Try local first, fallback to host.docker.internal. The image builds it as `/usr/local/bin/ccc-proxy`
- `setupLocalhostProxy()` (`src/localhost-proxy-setup.ts`): Check that the proxy runs in the container if it is needed

### Utilities (`utils.ts`)

- `CLI_VERSION`: Build-time injected version from package.json
- `DOCKER_REGISTRY_IMAGE`: Docker Hub registry path (overridable via `CCC_REGISTRY`)
- `hashPath()` / `getProjectId()`: Path-based container naming
- `EXCLUDE_ENV_KEYS`: Environment variables excluded from forwarding

## Testing

```bash
# Run all tests and save their output and Vitest JSON report
npm test

# Run a specific test file with the same saved results
npm test -- src/__tests__/docker.test.ts

# Run tests in watch mode
npm run test:watch
```

Each `npm test` invocation saves script-test, build and Vitest output in a unique
`results/tests/<timestamp-pid-random>/` directory. Start with
`results/tests/latest.json` to locate the most recently finished run's `test.log`,
`vitest.json` and metadata. Results are ignored by Git and retained without
automatic deletion.

`node scripts/test-regression.mjs` runs everything except the tests that build
container images, in parts and away from your own CCC, Claude and Codex folders, and
prints one short summary. See [the complete safe regression](doc/verification/GUIDE__complete-regression.md).

See [saved test results](doc/verification/GUIDE__test-results.md) for failure and
interruption handling, focused commands and Mac host evidence requirements.

## Release Process

Releases are automated via a single GitHub Actions workflow (`.github/workflows/release.yml`).

### Steps

1. Tag the commit and push the tag:
   ```bash
   git tag v1.2.3
   git push origin v1.2.3
   ```
2. GitHub Actions takes the version from the tag and writes it into every `package.json`:
   - **docker-build**: Builds the image for amd64 and arm64 and pushes it to Docker Hub with the `cli.version` label
   - **npm-publish**: Runs only if docker-build succeeds. Publishes to npm and commits the version to `master`
   - **docker-test**: Runs an integration test inside the published image. A failure does not stop the release

### Version Coherence

- npm package version and Docker Hub tag are always in lockstep
- Docker image includes `cli.version` label matching the npm version
- CLI detects version mismatches on startup and auto-pulls the correct image

### Docker Hub

Images are published to [`luxusio/claude-code-container`](https://hub.docker.com/r/luxusio/claude-code-container) with tags:
- `luxusio/claude-code-container:<version>` (e.g., `1.0.0`)
- `luxusio/claude-code-container:latest`

### Secrets Required

| Secret | Description |
|--------|-------------|
| `DOCKERHUB_USERNAME` | Docker Hub username |
| `DOCKERHUB_TOKEN` | Docker Hub access token |

npm publishing uses OIDC Trusted Publishing (no token required). Configure it at [npmjs.com → package → Settings → Trusted Publishers](https://www.npmjs.com/settings) with the GitHub repository.

## Troubleshooting

### `ccc` command not found (npm install)

```bash
npm install -g --allow-scripts=node-pty claude-code-container
```

### Build Errors

```bash
rm -rf node_modules dist
npm install
npm run build
```

### Container Issues

```bash
ccc doctor              # Health check
ccc status              # Show all containers
docker logs ccc-<name>  # Check container logs
ccc rm && ccc           # Recreate container
```

### Image Rebuild (Local Development)

```bash
# Docker
docker rmi ccc
docker build -t ccc .

# Podman (Containerfile is auto-detected)
podman rmi ccc
podman build -t ccc .

ccc rm
ccc
```

### Podman-specific troubleshooting

```bash
# Start rootless Podman socket on Linux
systemctl --user start podman.socket

# Confirm ccc sees Podman correctly
ccc runtime

# Force Docker when both are installed
CCC_RUNTIME=docker ccc

# Disable SELinux :Z relabel temporarily
CCC_SELINUX_RELABEL=off ccc
```

### Stale Session Cleanup

```bash
ls -la ~/.ccc/run/locks/
rm ~/.ccc/run/locks/*.lock    # Only if no ccc session runs
```

## Code Style

- TypeScript with ES2022 target, ESM modules
- Keep code concise and minimal
- Per-project containers with path-hash naming
- Lock files for session tracking and crash recovery
- Fail-open pattern for non-critical operations (image inspect, etc.)
