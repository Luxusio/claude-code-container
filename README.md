# Claude Code Container (ccc)

Single command. Isolated environment. No setup required.

## Features

- Per-project isolated containers
- Runs on **Docker or Podman** — auto-detect, Podman preferred when both are installed
- Host env vars, SSH keys, locale, timezone auto-forwarded
- Auto-cleanup on session exit
- [mise](https://mise.jdx.dev/) tool version management (auto-detect `mise.toml`)
- Built-in Chromium for headless testing
- Auto-pull container image on first run

## Installation

### From npm (end users)

```bash
npm install -g --allow-scripts=node-pty claude-code-container
```

The package is already built. Its own postinstall step does nothing. On Linux npm compiles
`node-pty`, the library that opens the sessions of `ccc agent serve`. That needs Python 3,
`make` and a C++ compiler, and from npm 12 on also the permission in the command above.
If CCC says that `node-pty` cannot be loaded, run the command again.

### From source (developers)

```bash
git clone <repo>
cd claude-code-container
npm install                     # also compiles the source
npm run install:global
```

The installer never starts `sudo` itself. If `/usr/local/bin` is not writable, it stops and
prints the command with `sudo` to type. To uninstall: `npm run uninstall:global`.
A container image that already exists stays; `npm run install:global -- --image` makes a new one.
See [Getting started (Korean)](doc/system/GUIDE__getting-started.md) for the first start,
updates and going back.

For development setup, see [CONTRIBUTING.md](CONTRIBUTING.md).

### Fork maintenance and upgrades

This fork follows upstream while retaining the fixes described in the
[preservation contract](doc/runtime/REQ__upstream-fork-preservation.md).
Fetch and inspect `upstream` before beginning changes; adapt remaining fixes to
upstream's current implementation and keep each behavioral change in a focused
commit. Harness engine fixes are maintained separately from CCC's integration.

Linux/WSL project writes use the host user's numeric identity, with separate
tool caches for each identity. Existing running containers are preserved during
upgrades; stop them when their work has finished, then start CCC to apply an
update. Retained state is migrated only when its source and previous owner can
be verified. See [ownership and recovery](doc/runtime/REQ__host-project-ownership.md)
for the supported mappings and refusal conditions.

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
ccc profile list           # List accounts, see Profiles
ccc devices                # Test devices, see Real Device Lab Tests
ccc agent serve            # Start CCC Web, add this folder and print the private link
```

## Container VM Labs

CCC configures ordinary project containers and the built-in `lab-runner`
profile with the same lazy `device-lab` Linux VM contract. On supported native Linux
hosts, containers receive a durable owner-scoped lab state volume plus bounded
`/dev/kvm` access for in-container QEMU. On unsupported hosts (Docker Desktop,
rootless runtimes, or no `/dev/kvm`), new containers get no lab state volume;
CCC injects clear unsupported diagnostics and lab creation reports
`lab-provider-unsupported`, without using `--privileged`, host TUN devices, or
manual environment variables. Older containers keep an existing volume until
they are recreated; see `doc/common/REQ__lab-state-volume.md` for cleanup.
Both `Dockerfile` and `Containerfile` include the QEMU/KVM userland packages
needed by this optional path, so Docker and Podman image builds keep the same
zero-configuration VM capability contract.

`ccc labs` and `ccc labs smoke` inspect this contract without starting a VM.
The smoke output reports the default project container and the built-in
`lab-runner` profile separately, so agents can tell whether ordinary in-container
`device-lab` `linux-vm` work is available or should remain SKIP on the current host.

## Real Device Lab Tests

Real host-provider tests are split by authority level:

```bash
npm run test:level1       # Readiness/inventory only
npm run test:level2       # Creates disposable VMs, simulators, emulators, or sandboxes when prerequisites exist
npm run test:level3       # Runs Level 3 and writes a platform result, or aggregates result files passed after --
npm run test:level3:hyper-v          # Runs only the Hyper-V Windows and Linux VM E2E tests
npm run test:level3:hyper-v:windows  # Runs only the Hyper-V Windows VM E2E test
npm run test:level3:hyper-v:linux    # Runs only the Hyper-V Linux VM E2E test
```

For MCP screen capture, mouse, keyboard, and the screenshot → input → screenshot
workflow, see [Device Lab computer use](doc/device-lab/GUIDE__computer-use-quick-start.md).
The Hyper-V Level 3 tests also verify visible GUI input effects; the
guide identifies provider-specific limits and host proof status.
Run `npm run test:level3:hyper-v` on the Windows Hyper-V host to check
screenshot, keyboard, pointer, and visible scrolling through the packaged MCP
on disposable Windows and Linux VMs.

The targeted Hyper-V commands rebuild the packaged test artifacts and prepare
the host broker automatically before running the selected provider tests.

Run `npm run test:level3` on each provider host. Selecting Level 3 is the
explicit authorization for destructive operations against disposable or leased
test devices. The command runs as a Vitest integration test and writes
`results/device-lab-level3-<platform>.json`; host-specific provider skips remain
in the result because no single host can provide macOS/iOS, Windows Sandbox, and
Linux KVM simultaneously. Collect the results and run the same command with the
files after `--`:

```bash
npm run test:level3 -- results/device-lab-level3-linux.json results/device-lab-level3-darwin.json results/device-lab-level3-win32.json
```

The matrix succeeds only when the result union verifies every public tool with a
direct successful source and packaged-MCP call, every Android/iOS/macOS/Windows
provider through its dedicated real E2E file, physical wireless status, and a
real Linux VM boot. Broker diagnostic calls do not count as provider evidence.

Level 3 writes platform results. To inspect a result manually:

```bash
node scripts/test-level.js --summarize-json results/device-lab-level3-darwin.json
node scripts/test-level.js --assert-json results/device-lab-level3-darwin.json --platform-result
```

The JSON artifact records total/pass/skip/fail counts, every test step, and
MCP tool coverage (`scriptedPublicTools`, `calledPublicTools`,
`uncalledScriptedTools`, and
`unscriptedAdvertisedTools`) plus argument facets such as
`device_broker_appium:action=start`, per-call outcomes, unexpected MCP
`error-result` records, and skip categories. The summary separates missing
provider prerequisites (`provider-prerequisite`), incompatible host platforms
(`host-platform`), missing host permissions such as Hyper-V management access
(`host-permission`), missing virtualization (`host-virtualization`), unproven
tool surfaces, unproven action variants, and incomplete MCP call results
without requiring anyone to scan long terminal logs. On Windows, a missing or
untrusted Android Emulator `qemu-img.exe` (`hyper-v-qemu-img-unavailable` or
`hyper-v-qemu-img-untrusted`) skips linux-vm as `provider-prerequisite` only
when no validated cached ubuntu-lts base image exists. Missing PowerShell, SSH,
or SCP tools (including the macOS VM SSH bridge), the Hyper-V PowerShell
module, and the VMMS service are also `provider-prerequisite`; a missing
hypervisor is `host-virtualization`. Hyper-V base-image conflicts
(`hyper-v-base-image-*`) and unknown reasons stay in `other`, which fails
validation until the operator resolves them.

On a container or host without Android SDK/ADB, Xcode/iOS, Windows Sandbox,
macOS VM, KVM, or leased hardware prerequisites, a platform result records
categorized skips while still requiring zero coverage and outcome failures.
The final matrix, rather than an impossible single-host zero-skip run, rejects
any provider evidence still missing across the collected hosts.
`--assert-json` exits non-zero for real test failures, tool coverage gaps,
incomplete or unexpected MCP call outcomes, or
skip categories outside `provider-prerequisite`, `host-platform`,
`host-permission`, and `host-virtualization`. Override those allowed
categories with `CCC_REAL_DEVICE_LAB_ALLOWED_SKIP_CATEGORIES` when a stricter
CI lane requires `skip=0`.
Inside a CCC project container, `ccc devices broker status`,
`ccc devices backends`, and `ccc devices smoke` also validate the device-lab
container wiring. If the container was created by an older CCC build, these
commands report whether `/home/ccc/.ccc/devices` is missing, then print the
recovery action: restart CCC from the host so the project container is recreated
with the shared device state mount. Owner identity is resolved through the host
broker instead of injected into the container as an environment variable. This
diagnostic is non-starting; it does not create emulators, simulators,
sandboxes, VMs, Appium sessions, or provider processes. `ccc devices smoke`
also runs an installed MCP surface check named `device-lab-mcp-installed`;
if the configured bundled MCP server is missing or the image falls back to a
stale `/opt/ccc/device-lab-mcp/server.mjs`, this check fails with the
advertised-tool/handler mismatch instead of leaving agents to discover
`Unknown tool` later.

Host-backed device definitions can be controlled through the public CCC CLI.
For example, Windows Sandbox creation and startup default to minimized mode:

```text
ccc devices create windows-sandbox dev-sandbox
ccc devices start dev-sandbox
ccc devices status dev-sandbox
ccc devices stop dev-sandbox
ccc devices delete dev-sandbox
```

Create, start, stop, delete, and device-specific status use the authenticated
owner-scoped host broker. Lifecycle calls for the same device are serialized
across CLI and MCP processes.

Use `ccc devices start dev-sandbox --no-minimized` only when a visible Sandbox
window is intentional. The device status reports broker-owned state and the
last successful minimize confirmation; it does not claim to be a continuous
desktop-window monitor. These commands automatically start or reuse the host
broker and do not require direct execution of files under `dist/`.

Hyper-V Windows VMs use the same lifecycle surface. CCC automatically downloads,
validates, and caches the official Windows Server 2025 evaluation VHDX on the
first `windows-vm` create, then makes a verified, owner-scoped full VHDX clone
for each VM:

```text
ccc devices setup hyper-v
ccc devices setup hyper-v --confirm --accept-windows-evaluation-license
ccc devices backends
ccc devices create windows-vm dev-windows --memory-mb 4096 --cpus 2
# Later VMs reuse the verified windows-server cache.
ccc devices create windows-vm dev-windows-2 --memory-mb 4096 --cpus 2
ccc devices start dev-windows
ccc devices status dev-windows
ccc devices reboot dev-windows --wait-for-boot --boot-timeout-ms 600000
ccc devices stop dev-windows
ccc devices snapshot create dev-windows before-install
ccc devices snapshot restore dev-windows before-install --confirm-destructive
ccc devices snapshot delete dev-windows before-install --confirm-destructive
ccc devices delete dev-windows
```

The first setup command is diagnostic only. `--confirm` explicitly permits CCC
to request UAC elevation, enable `Microsoft-Hyper-V-All` with `-NoRestart`, and
add the invoking identity to the built-in `Hyper-V Administrators` group.
`--accept-windows-evaluation-license` records the required one-time acceptance
of the linked Microsoft evaluation terms and the explicit HTTPS/TOFU trust
decision for the allowlisted Microsoft download chain. Microsoft does not
publish a stable digest for that mutable evaluation redirect, so CCC reports
the mode as TOFU, records the first acquired SHA-256, and rejects later cache
changes; it records neither acceptance nor trust silently.
CCC reports whether a reboot or one-time sign-out and sign-in is required to
activate the new group membership; it never reboots or signs out the host itself.

`ccc devices backends` reports whether the required host executables are
discoverable. Use `ccc devices setup hyper-v` for the non-mutating Hyper-V
feature/module/hypervisor/VMMS diagnostic, then use
`ccc devices smoke --real-provider --timeout-ms 30000` for provider readiness;
neither command starts a VM. VM lifecycle commands
verify the owner marker, VM ID, VM name, and disk path before mutation. Image
source paths are restricted to regular VHDX files directly under the project root. Imported
images are hashed, validated with `Get-VHD`, and stored with a versioned
manifest below the host-only `~/.ccc/device-broker-private/images/hyper-v/<profile>`;
links, differencing
parents, profile hash conflicts, cache hash mismatches, and paths outside the allowed roots are refused.
Production checkpoint create/restore/delete uses the same owner-fenced broker
path. Guest command execution and file transfer use an owner-fenced PowerShell
Direct session and a broker-owned DPAPI credential file. CCC injects the
per-device account into the offline child disk, removes bootstrap secrets after
first logon, and waits for PowerShell Direct before reporting a ready start;
credentials are never accepted as MCP arguments. A project-local generalized
Windows 11 VHDX remains available as an explicit `--source-image` override.
Writable VM disks, Linux seed disks, credentials, transfer staging, operation
journals, and CCC-owned NAT allocations also stay in the host-only broker tree,
which is not mounted into project containers. CCC-owned NAT networking is
shared with Hyper-V Linux guests. MAC and IPv4 assignments are deterministic
per owner/device and allocation cleanup is fenced by the VM incarnation.
Overlapping host subnets are rejected; an existing NAT is reused or removed
only when broker-private state proves CCC created it. The CCC switch, NAT, and
gateway are removed after the last allocation. Repeating create with
the same immutable VM configuration returns the existing owner-fenced VM;
conflicting create requests remain errors. Start, stop, and delete are safe to
repeat, and none of these retries adopts an unmarked Hyper-V resource.

Hyper-V Linux VMs automatically download a dated official Ubuntu 24.04 LTS Azure
VHD archive, verify it against CCC's pinned release SHA-256, convert it to VHDX,
and cache it on first create. Later creates reuse it. CCC
creates an owner-scoped SSH key and CIDATA cloud-init disk, assigns a static
address on the CCC NAT, and uses SSH for execution and bounded downloads plus
SCP for bounded uploads:

```text
ccc devices create linux-vm dev-ubuntu --memory-mb 2048 --cpus 2
ccc devices start dev-ubuntu --wait-for-boot --boot-timeout-ms 600000
ccc devices reboot dev-ubuntu --wait-for-boot --boot-timeout-ms 600000
ccc devices snapshot create dev-ubuntu baseline
```

Run destructive Hyper-V durability directly; a first-run cache miss is acquired automatically:

```text
npm run test:durability:device-lab:real -- --target windows-vm --cycles 2
npm run test:durability:device-lab:real -- --target linux-vm --cycles 2
```

For the internal typed library's route inventory, package checks, Windows
PowerShell checks, and real-host verification tiers, see
[`doc/hyper-v-windows/GUIDE__typed-library-support.md`](doc/hyper-v-windows/GUIDE__typed-library-support.md).

The regular Level 3 Windows VM scenario also packs the current CCC candidate,
uploads it with the current Windows `node.exe`, runs `ccc --version` inside the
disposable guest, and downloads the result to
`results/device-lab-real/hyper-v-windows-packaged-ccc-latest.json`. Durability
cycles omit that large package transfer and focus on repeated provider cleanup.

To verify the actual installed MCP server used by a running container image,
run the installed-server smoke directly:

```bash
node scripts/real-tests/installed-mcp-smoke.ts /opt/ccc/dist/device-lab-mcp/server.mjs
```

This catches stale image installs where `tools/list` advertises a public tool
such as `device_status`, but `tools/call` still returns `Unknown tool` or the
current-display device aliases are missing. Use
`CCC_REAL_DEVICE_LAB_MCP_SERVER=<server.mjs>` to point the same check at a
different installed server path.

On macOS, Level 2 now includes real iOS Simulator and Tart-backed macOS VM E2E
coverage when the host has the required tools. iOS Simulator tests require a
full active Xcode install with `xcrun simctl` available. Physical iOS smoke
coverage requires `xcrun xctrace`. Exactly one visible physical iOS device is
selected automatically; when multiple devices are visible,
`CCC_REAL_IOS_DEVICE_UDID=<udid>` selects the leased test device explicitly.
Deeper Appium/XCUITest automation still reports its own
`xcodebuild`/driver prerequisites separately. macOS VM E2E tests require Tart
(`brew install cirruslabs/cli/tart`). A stopped local image explicitly named as
a macOS base/template, such as `ccc-macos-base`, is preferred automatically as
a read-only clone source; unrelated user VMs and registry entries are not
mutated. If multiple equally preferred local candidates exist, the E2E skips
and reports their names instead of guessing. Set
`CCC_REAL_MACOS_VM_SOURCE_IMAGE=<image-or-vm>` to choose explicitly; the older
`CCC_REAL_TART_SOURCE_IMAGE` name is still accepted. The macOS VM E2E always
prepares SSH helper metadata using a default short user derived from the
project name, falling back to `ccc`, and an owner-scoped ed25519 key under
`~/.ccc/devices/real-tests/macos-vm-ssh/`. The corresponding `.pub` key must
already be trusted by the guest image account before guest `exec`, screenshot,
upload/download, and window-list helper coverage can run. The E2E discovers
the guest IP automatically with Tart; set `CCC_REAL_MACOS_VM_SSH_HOST=<host-or-ip>`
only to override discovery. If Tart cannot report an IP within the bounded
wait, the VM lifecycle still passes and guest helper coverage is reported as
skipped. Optional `CCC_REAL_MACOS_VM_SSH_USER`,
`CCC_REAL_MACOS_VM_SSH_PORT`, and `CCC_REAL_MACOS_VM_SSH_KEY_PATH` values
override the defaults. Compatibility names `CCC_REAL_TART_SSH_USER`,
`CCC_REAL_TART_SSH_HOST`, `CCC_REAL_TART_SSH_PORT`, and
`CCC_REAL_TART_SSH_KEY_PATH` are also accepted. When Tart exposes
`--with-softnet`, the backend uses it automatically for VM starts. The Tart
backend first tries the default DHCP lease resolver, then falls back to
`tart ip --resolver=arp`, and records recent IP lookup attempts in the boot
result when discovery still fails. One IP lookup takes at most 10
seconds. The E2E waits up to 5 minutes for the boot; override that with
`CCC_REAL_MACOS_VM_BOOT_TIMEOUT_MS` when the source image is slower. Backend
provider operations are also bounded and can be tuned with
`CCC_MACOS_VM_CLONE_TIMEOUT_MS`, `CCC_MACOS_VM_STOP_TIMEOUT_MS`,
`CCC_MACOS_VM_DELETE_TIMEOUT_MS`, and `CCC_MACOS_VM_IP_TIMEOUT_MS`. macOS VM
guest SSH/SCP helper operations default to 30 seconds and can be tuned per call
with `helperTimeoutMs` or globally with `CCC_MACOS_VM_HELPER_TIMEOUT_MS`; the
real E2E wrapper also accepts `CCC_REAL_MACOS_VM_HELPER_TIMEOUT_MS`.

Level 3 runs destructive checks by definition. Use it only with disposable VM
images, owned emulators, or leased physical devices. Android emulator app
install/launch/reset/uninstall coverage
is enabled when `CCC_REAL_ANDROID_APK=<path-to-disposable.apk>` and
`CCC_REAL_ANDROID_PACKAGE=<package.name>` are both set; compatibility names
`CCC_REAL_DEVICE_LAB_ANDROID_APK` and `CCC_REAL_DEVICE_LAB_ANDROID_PACKAGE` are
also accepted. iOS Simulator app install/launch/reset/uninstall coverage is
enabled when `CCC_REAL_IOS_SIMULATOR_APP=<path-to-disposable.app>` and
`CCC_REAL_IOS_SIMULATOR_BUNDLE_ID=<bundle.id>` are both set; compatibility
names `CCC_REAL_DEVICE_LAB_IOS_SIMULATOR_APP` and
`CCC_REAL_DEVICE_LAB_IOS_SIMULATOR_BUNDLE_ID` are also accepted. Without those
values, the Android emulator and iOS Simulator E2Es still run the safe
device/mobile controls and report app-artifact coverage as skipped. For full
app-specific Level 3 coverage, Android also requires
`CCC_REAL_ANDROID_PERMISSION` for emulator grant/revoke coverage. For physical
Android coverage, set `CCC_REAL_ANDROID_DEVICE_SERIAL` plus
`CCC_REAL_ANDROID_DEVICE_APK`, `CCC_REAL_ANDROID_DEVICE_PACKAGE`, and
`CCC_REAL_ANDROID_DEVICE_PERMISSION` so attach, ADB shell/UI/screenshot,
upload/download, app lifecycle, and permission paths all run. iOS Simulator
requires Appium/XCUITest prerequisites for touch/gesture controls.
iOS physical-device coverage additionally uses `CCC_REAL_IOS_DEVICE_UDID`,
Appium/XCUITest prerequisites, and `CCC_REAL_IOS_DEVICE_BUNDLE_ID`; set
`CCC_REAL_IOS_DEVICE_APP=<path-to-disposable.app>` when install coverage should
run before launch/wait/stop.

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
- **SELinux**: when it is enforcing, containers run with `--security-opt label=disable`.
  CCC never changes the labels of your files. `CCC_SELINUX_RELABEL=auto|force|off`
  (default `auto`) decides when.
- **podman machine (macOS/Windows)**: treated like Docker Desktop —
  `host.docker.internal` rewriting and the localhost proxy both apply.
- **Host daemon access** is off by default. Turn it on only for projects you trust: `ccc docker-access on` in the folder, or on the page **계정 및 설정 → 실행 환경 → 컨테이너에서 Docker 사용**. It applies to containers made after that. `CCC_DOCKER_SOCKET=1` turns it on for every folder. This grants control of the host daemon, and with it access to all your files. Containers made by older versions already have it, see [After updating from an older version](#after-updating-from-an-older-version).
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

With Docker access turned on, `CCC_RUNTIME_SOCKET` specifies the socket **on the daemon host or VM** that is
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
CCC installs Google's native CLI on first use and shares the login and the
conversations under `~/.gemini` with it. Settings are copied into the container:
what you change in there is not saved on your computer. The same holds for Gemini and OpenCode.
`ccc gemini` still runs Gemini CLI, and both tools use the same `~/.gemini`. Use
`ccc --default agy` to make Antigravity the default tool.

## CCC Web

One page in the browser for all your projects: sessions of Claude, Codex, Antigravity and shells,
their changes in Git, and what waits for you. It is used and checked on macOS. The page is in Korean,
and so is the guide to [getting started](doc/system/GUIDE__getting-started.md).

```bash
cd ~/my-project
ccc agent serve            # prints a private link, open it in Chrome
```

**Anyone with this link can run commands with your OS account.** Keep it private. There is one server
per user. Running the command in another folder adds that folder as a project. The link changes when the
server restarts: open pages reconnect by themselves while its port is free, and running the command again prints the present link.

| On the page | |
| --- | --- |
| Projects and sessions | Start, watch, type, continue a conversation, fork it. One window types, others watch; **입력권 가져오기** takes over. [Details](doc/ui/REQ__session-tools.md) |
| Git and repositories | History, partial staging, branches, merge, rebase, conflicts, worktrees, and a separate working copy per task. [Git](doc/git/GUIDE__git-panel.md), [working copies](doc/repository/GUIDE__working-copies.md) |
| 홈, 세션 관계 | What waits for your answer, what runs, what comes next and your own widgets on one page, and who delegated to whom. [Details](doc/dashboard/GUIDE__screens-and-inbox.md) |
| 계정 및 설정 | Profiles, accounts and usage, containers, plugins, the server |

[Automations](doc/automation/GUIDE__automation-engine.md) and the [connections](doc/integration/GUIDE__integrations.md) to Jira, GitHub
and GitLab are not finished and switched off. `CCC_AUTOMATION=1 ccc agent serve` starts the server with them. Without it nothing starts by
itself, and what was saved with them stays.

### What runs where

| Runs | With |
| --- | --- |
| The server with its Git panel, and plugins | All rights of your account, on this computer |
| A session on **이 컴퓨터** | All rights of your account. CCC cannot limit it, and the page says so |
| A session in **Docker** | The container of that folder and profile. It has the project folder, folders that you opened for it when an agent asked (**계정 및 설정 → 실행 환경 → 열어 준 폴더** takes them back), the profile, your SSH keys (read-only) and SSH agent, your Git identity, the login folders of all supported tools (also those outside of the profile) and an open network, see [SSH](#ssh). Agents also get your environment variables |

The page never creates, replaces or stops a container by itself. You prepare it, and replacing one first
shows the affected sessions and the files that get lost. [Execution environments](doc/environment/GUIDE__execution-environments.md)

### Accounts

A profile is a folder with settings and logins, see [Profiles](#profiles). Each tool signs in once per profile, on its
own screen, and choosing the profile of a session chooses the account. CCC never reads or renews a login.
[Details and limits](doc/account/GUIDE__profiles-and-accounts.md)

The bottom bar shows the **remaining allowance** once Claude or Codex told it in a session, usually after the first
answer. Antigravity shows it only on its own screen.

### What happens to sessions

| | Running sessions |
| --- | --- |
| The tab or browser closes | Continue |
| The server stops, crashes, restarts or is updated | Continue. Start it again to see them |
| You log out or restart the computer | End. The conversations of the CLIs stay, and an ended session offers to continue its own if the CLI named it |

Settings, projects and the list of sessions stay in every case. The server can start at login (macOS, off by default).
[Server and updates](doc/system/GUIDE__server-lifecycle.md)

### Plugins

A plugin adds skills and tools for Claude and Codex, screens for the page, or automation steps, runtimes and environments
for CCC itself. It is a folder with `plugin.json` in the open [Agent Plugins](https://agent-plugins.org) format, and you turn
it on for each project. The kit in every installation has the guide, types and an example. The page shows its path under
**계정 및 설정 → 플러그인 → 플러그인 추가 → 직접 만들려면**. Plugins run with all rights of your account, so add only ones you
trust. [Writing a plugin](doc/plugin/GUIDE__plugins.md)

### Undo and remove

| | |
| --- | --- |
| Session | **종료** ends it, **제거** deletes its record |
| Project folder | **연결 해제** forgets the folder and deletes nothing in it |
| Container | If the page keeps it running, first **계정 및 설정 → 실행 환경 → 중지**. Then `ccc rm` in the project folder, with `CCC_PROFILE=<name>` for another profile. Files outside of the project and the mounted settings are lost |
| Profile | `ccc profile rm <name>`, with its logins |
| Server | **계정 및 설정 → 서버 → 서버 끄기**. Turn off **로그인할 때 시작** first |
| CCC | `npm run uninstall:global` in the source folder, or `npm uninstall -g claude-code-container`. `~/.ccc` stays, with logins and settings |

### After updating from an older version

Containers made by older versions can control Docker on your computer. CCC no longer gives this access, so the
first start in each of them is refused and nothing is changed. This also holds for one that still runs: sessions in
it go on, but new ones do not start there. Then choose, for each container:

- **Replace it** (recommended). Copy what you need from it, because files outside of the project and the mounted
  settings are deleted with it. Then run the `ccc rm` command that the refusal prints, and start again. On the page:
  **계정 및 설정 → 실행 환경 → 교체**.
- **Keep the access**, for trusted work only. Copy what you need here too: the setting keeps the access, not the
  container. Once it stopped, `ccc` may have to make a container of an older version anew, and asks before. On the page
  a stopped one needs **교체**. Run `ccc docker-access on` in the folder, or turn on
  **컨테이너에서 Docker 사용** on the page.

An older `~/.ccc` keeps working where it is, with its logins. See [Files on the host](#files-on-the-host).

### Agents that work together

Start `ccc agent serve` in a trusted repository. In another terminal run
`ccc agent open claude` or `ccc agent open codex`. See the
[delegation commands and limits](doc/agent/REQ__session-delegation.md)
before launching children in the same working tree.

## Profiles

Switch between different Claude and Codex accounts. Each profile has its own Claude login, Codex login and container, fully isolated. The account used without `CCC_PROFILE` is the built-in profile `default`.

```bash
ccc profile add work       # Create profile
ccc profile list           # List profiles (always includes default)
ccc profile rm work        # Remove profile, asks first unless --yes (default cannot be removed)

CCC_PROFILE=work ccc       # Run with profile
```

### A profile for one tool

```bash
export CCC_CLAUDE_ACCOUNTS=work
export CCC_CODEX_ACCOUNTS=team
export CCC_AGY_ACCOUNTS=work
ccc codex                  # uses the profile team
```

Each variable names the one profile that this tool uses. `CCC_PROFILE` wins over all of them.
Every tool signs in once per profile, on its own screen. CCC never reads, copies or renews a login
and never chooses among accounts: with several names the command stops and lists them. `mac`, from earlier
versions, now means the profile `default`, where the tool asks for its own sign-in if it has none.
[Details](doc/account/GUIDE__profiles-and-accounts.md)

A sign-in inside a container opens the browser of your computer. Claude and Codex then wait on a port of `localhost`,
so CCC listens on that port of your computer until the browser comes back, ten minutes at most, and hands the visit to the
container. It does not store or log what the visit carries. If your computer keeps that port for something else, CCC
leaves the browser closed: open the address in the terminal yourself. Claude's ends on a page with a code to paste; for Codex
use `codex login --device-auth`.

### Files on the host

Everything ccc keeps on the host lives in `~/.ccc`:

```
~/.ccc/
├── config.json            # settings
├── profiles/<name>/       # claude/, claude.json, codex/ — one folder per account
├── run/                   # locks and clipboard files; safe to delete when no session runs
├── server/                # CCC Web: projects, sessions, inbox, automations, plugins
├── repositories/          # repositories that CCC Web cloned
├── devices/               # device lab state shared with containers (read-only)
└── device-broker-private/ # host-only device broker state (keys, VM images)
```

An older `~/.ccc` (with `claude/`, `codex/`, `locks/` at the top) keeps working at its old paths, so a login stays for example in `~/.ccc/claude`. ccc moves it into this layout only when no session runs and it can prove that no container uses the old paths. It cannot prove that for a folder that is older than its record of containers. For old containers see [After updating from an older version](#after-updating-from-an-older-version). Named profiles created before this layout sign in to Codex once. Details: [REQ__ccc-home-layout](doc/common/REQ__ccc-home-layout.md).

Profiles are for **credential directory isolation** only. For environment variables (API keys, backend URLs), use [mise environments](doc/mise-environments.md):

```toml
# mise.toml
[env]
ANTHROPIC_BASE_URL = "http://localhost:11434"
ANTHROPIC_API_KEY = "dummy"
```

## Worktree Workspaces

```bash
ccc @feature               # Create workspace + run Claude
ccc @feature --continue    # Continue in workspace
ccc @                      # List workspaces
ccc @feature rm            # Remove workspace
```

In PowerShell, write the branch in quotes: `ccc "@feature"`. Without them PowerShell drops the word, and `ccc @feature rm` means the container of
the current folder. `ccc --workspace feature` works in every shell. On Windows `ccc rm` asks first; `ccc rm --yes` does not.

Each workspace has its own container and can run simultaneously.

`ccc @branch` runs no Git hooks. Filters that only the repository's own settings name run once you have allowed them in
the Git panel; filters from your own Git settings, such as Git LFS, always run.

## SSH

SSH keys and agent are auto-mounted from host. No setup required.

Every local container invocation mounts the registered credential directories
for all supported coding tools (Claude, Codex, Gemini, Antigravity and OpenCode), regardless
of which tool or shell command starts the container.

```bash
# If SSH isn't working:
ssh-add ~/.ssh/id_ed25519   # Add key to agent
ccc rm && ccc               # Recreate container
```

## Environment Variables

Host env vars are auto-forwarded (except system vars like `PATH`, `HOME`).

For per-project env configuration (API keys, LLM backends), see [mise environments guide](doc/mise-environments.md).

For running a local LLM (llama.cpp) with ccc, see [local LLM guide](doc/llamacpp.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for architecture, development setup, and release process.

## License

MIT
