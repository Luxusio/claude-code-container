# Localhost proxy routing and verification

`scripts/localhost-proxy` is the only proxy. The image builds it as
`/usr/local/bin/ccc-proxy`, and `scripts/ccc-entrypoint.sh` starts it behind an
iptables redirect. `routeProxyConnection` owns metadata refusal, local-first and
host-fallback dialing, connection lifetime and relay sequencing.

`createLocalhostProxyVerifier` owns the check whether the proxy runs. The
synchronous facade `src/localhost-proxy-setup.ts` composes platform, runtime,
reach, listener and diagnostic ports. A fresh Codex or Claude exec invokes it.
A reused exec skips it.

## Go daemon

The Go application uses type parameters for the concrete client pointer and
upstream interface. Native composition binds `*net.TCPConn` and `net.Conn`
directly. Three routing capabilities supply destination metadata, dialing and
native relay. Lifecycle policy stays in the application. The relay supplies only
native copy and half-close mechanics.

It rejects metadata errors and port zero. It defers client close before metadata,
tries local then host on any error, defers upstream close after successful dialing
and runs the native relay. The relay copies both directions, applies `CloseWrite`
to each side and waits. Dialing has a three-second timeout. A listener failure
exits with 1. The daemon prints `proxy:19999` at its start and adds nothing to the
bytes that it forwards.

## Selected-runtime verification

Native Linux with a local container host skips without reach or listener probes.
Other cases delegate the host-reach observation with a 1500ms budget. A reachable
host skips proxy verification and optionally prints the DEBUG latency diagnostic.
Otherwise a native runtime exec reads `/proc/net/tcp` with a 5000ms budget and
looks for the listener on loopback port 19999. A missing daemon prints two
warnings. The probe makes no TCP connection to the transparent proxy.

Run `npm run test:go` for the daemon. The mock and TCP tests do not establish real
Docker Desktop, Podman machine or iptables routing.
