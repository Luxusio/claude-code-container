# Host broker status probe budget

Status: active, 2026-11-13.

## Source and requested outcome

User-explicit source: the broker troubleshooting conversation, request “고쳐줘.”
The user reported `host-broker-health-timeout`, then demonstrated a healthy
protocol-15 `/status` response taking 0.748388s and 0.723484s. Ordinary broker
startup and status must accommodate that observed Windows native lookup cost.

## Derived behavior

Based on [automatic recovery](REQ__host-broker-automatic-recovery.md) and
[host broker launch](REQ__host-broker-launch.md), increasing observation time
must preserve protocol, owner, native listener, PID and process-generation
attestation. A timeout is transport failure, not evidence of an incompatible
protocol. A successfully read legacy response missing its protocol remains
incompatible under the existing contract.

Engineering choice: retain the 250ms default health probe and allow up to
5,000ms for status observation, including owner resolution. This allowance
accommodates the measured case; it is not a universal Windows latency guarantee.
An explicit finite caller timeout continues to control both probes.

Status and owner resolution share one operation allowance. Recompute remaining
time after each awaited stage, do not dispatch after expiry and reject late
positive observations. Newly launched brokers use the same status allowance,
clamped to the remaining HTTP readiness window. Native identity polling,
listener verification and cleanup retain their own allowances; this is not a
wall-clock bound on the complete launch operation.

## Verification

Exercise existing-broker reuse and newly launched readiness with a synthetic
750ms status response, retaining exact attestation and no unnecessary cleanup.
Exercise explicit short timeouts and cumulative status/owner time exceeding
the readiness allowance. Assert timeout diagnostics do not claim unknown
protocol incompatibility, while genuine legacy/stale protocol refusals remain.

Known ceiling: deterministic HTTP/process fixtures establish the timing and
authority behavior, not acceptance on the user's actual Windows installation.
