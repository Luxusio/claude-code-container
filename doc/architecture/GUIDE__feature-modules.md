# CCC feature modules

Start in the feature directory under `src`. Keep only the layers a feature needs.

| Layer | Responsibility |
| --- | --- |
| domain | Values, invariants, deterministic decisions |
| ports | Interfaces for observations and effects |
| application | Use cases and sequencing against the ports |
| adapters | Filesystem, Docker, OS and network implementations |
| presentation | Server actions, CLI output and cancellation |
| composition | Wire implementations into a runnable use case |

The CLI and compatibility entry points at the root retain their existing paths.
A core importing a different feature uses an explicit export from that feature's
`domain/index.ts`, `ports/index.ts` or `application/index.ts`. Keep type exports
type-only. The layer remains visible so domain code cannot acquire an application
dependency via a barrel. Composition and native facades wire concrete adapters.
A feature without a `composition` folder, such as `git`, `task` or `board`, wires them in its
`presentation/feature.ts`. Add the folder once something other than its server actions needs the wired feature.
Device Lab has its own package boundary. Its launch policy lives in
`packages/device-lab/src/device-lab/broker/launch`.

Use `createHostSession(events)` for each embedded invocation. Never mix the legacy
singleton CLI functions with these sessions. Supply a cancellation registration
that returns a disposer and an ownership-loss callback for this invocation.
Ownership receipts, pending acquisition, cleanup and publication belong to the
invocation. Native filesystem locks still coordinate processes and workspaces.
A new scope cannot adopt or exempt a peer claim by passing its path.

Run `npm run typecheck:architecture` and the architecture tests, including
`core-boundary.test.ts` and `module-graph.test.ts`. They cover inward dependencies,
cross-feature entry points and cycles, including type edges. Run `npm run build`
before integration tests that load emitted modules.

## Plugin platform

See the [platform design](DESIGN__extension-platform.md), [dashboard and Git interactions](DESIGN__dashboard-git.md), and [migration plan](ROADMAP__extension-platform.md). The [implementation status](ROADMAP__extension-platform.md#구현-상태-2026-12-22) says what is built. The layer rules above apply to all of it.
