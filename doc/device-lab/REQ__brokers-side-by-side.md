# Device brokers of several CCC versions

Status: active, 2026-12-26. The user asked that another CCC version can start,
run and end while a `ccc` session is open, without closing or disturbing it.

Projects, containers and session locks were separate already. The device broker
was not: every CCC of a user wanted the one at port 17373.

## Behavior

- `ensureHostDeviceBroker` first tries the usual port. If the broker there can be
  neither used nor replaced, it runs its own at the first free port of
  `DEVICE_BROKER_SIDE_PORTS` (17375 to 17382). Its metadata is `runtime-<port>.json`,
  so `runtime.json` stays that of the other CCC. 17374 belongs to
  [Level 3](REQ__level3-broker-isolation.md).
- An installation whose broker already runs at a side port uses that one first, so
  all its new sessions share one broker.
- A port given by the caller or by `CCC_DEVICE_BROKER_PORT` is the only one tried.
- CCC stops an older or broken broker of its own installation only while no other
  session lock of the user is held. Otherwise it leaves it and uses a side port.
  A lock that cannot be read counts as held.
- A broker that does not answer within 250 ms is asked once more with the longer
  limit of the status request. It may be busy with the work of another session.
- A session gets the port of a side broker as `CCC_DEVICE_BROKER_PORT`. Codex passes
  the variable on because its managed configuration names it in `env_vars`.
- A side broker ends itself after ten minutes without a request, once no session
  lock is held. The broker at the usual port stays, as before.

## Unchanged

Trusted entry paths, listener and process checks, and the refusal to replace a newer
protocol. Both brokers use the same owner registrations, credentials, leases and
host locks. Two versions that open the same project still share its container and its
devices.

## Known limits

- A broken broker of the same installation is not repaired while another session is
  open. New sessions get a side broker. The other session gets its own back when it
  starts again alone.
- In a container the variable selects loopback, which reaches the host through
  `ccc-proxy`. With `CCC_DISABLE_PROXY=1` on Docker Desktop a side broker cannot be
  reached.

Tests: `device-lab-broker.endpoint-isolation.test.ts`, `device-lab-unused-broker.test.ts`,
`architecture/container-exec.test.ts`.
