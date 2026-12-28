# Localhost proxy routing and verification

The proxy is one Go program in `scripts/localhost-proxy`. `src/localhost-proxy.ts` holds
only its port. `routeProxyConnection` owns metadata refusal, local-first/fallback,
deferred client/upstream lifetime and relay sequencing.

`createLocalhostProxyVerifier` owns `OP-localhost-proxy-setup` decisions. The
existing synchronous facade composes lazy platform/runtime/reach/listener and
diagnostic ports. Fresh Codex/Claude exec invokes it; reused exec skips it.

## Typed native ownership

The Go application uses type parameters for the concrete client pointer and
upstream interface. Native composition binds `*net.TCPConn` and `net.Conn`
directly, without runtime type assertions or wrapper objects. Four routing
capabilities supply destination metadata, dialing, refusal and native relay. Lifecycle
policy stays in application; relay supplies only native copy/half-close mechanics.
The minimal same-package policy, ports and application files are included by the
existing `COPY scripts/localhost-proxy/ .` and `go build .` closure.

## Exact variant behavior

Go rejects metadata errors and port zero. It defers client close before metadata,
tries local then host on any error, defers upstream close after successful dialing
and runs the native relay. Close errors remain ignored; defer/panic ordering stays
the existing behavior. Native relay concurrently copies both directions, applies
the two existing `CloseWrite` calls and waits.
When neither the container nor the host accepts, Go sets `SO_LINGER` 0 before the
deferred close, so the client gets a reset instead of an empty answer.

**Limit: a closed port looks open to a mere connect.** iptables sends every TCP
connection to `127.0.0.1` to the proxy, which accepts before it knows whether
anybody serves the port. `nc -z`, `wait-for-it` and similar checks therefore
succeed at once in a container with the proxy. Wait for an answer of the server
instead, for example with `curl --retry 30 --retry-all-errors`.

Go native dialing retains its three-second timeout. Go listener failure remains
exit 1. The daemon prints `proxy:19999` when it starts and adds nothing to the
bytes that it passes on.

## Selected-runtime verification

Native Linux with a local container host skips without reach or listener probes.
Other cases delegate the existing host-reach observation with a 1500ms budget.
A reachable host skips proxy verification and optionally prints the existing
DEBUG latency diagnostic. Otherwise, native runtime exec reads `/proc/net/tcp`
with the existing 5000ms budget and exact loopback/listener token.

The observation retains raw error/status getters: error truthiness precedes
status-zero success. A missing daemon prints the original two warnings; the
second warning reads the selected Docker/Podman runtime again, lazily. Diagnostic
getter bindings select the current console method before argument interpolation
and preserve its console receiver. Constructor checks do not invoke these getters.
The proc probe makes no recursive TCP connection to the transparent proxy.

Containers that share a network namespace share the iptables rule and one daemon.
Each entrypoint keeps a small loop next to the user command: it runs the daemon,
and while another container holds the port it looks every two seconds
(`CCC_PROXY_WATCH_SEC`) and takes over when that one ends. The loop ends with the
command.

## Verification

`npm run test:go` covers routing, dialing and relay.
`src/__tests__/architecture/localhost-proxy-*` and
`src/__tests__/localhost-proxy-setup.test.ts` cover whether and when CCC looks at the
proxy. Only a run on Docker Desktop or a Podman machine shows the iptables rule at work.
