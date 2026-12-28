---
area: device-lab
slug: hyper-v-linux-checkpoint-verify-and-fallback
status: current
---

# REQ — Checkpoint observation must tolerate Get-VMSnapshot visibility lag

## Requirement
The snapshot adapter (packages/device-lab/src/device-lab/broker/hyper-v/snapshots.ts) MUST take the
identity of a new checkpoint from `Checkpoint-VM -Passthru`, and MUST then tolerate the
lag until `Get-VMSnapshot` reports that exact ID before it publishes the snapshot.

It MUST NOT create a second checkpoint on a transiently-empty read.

## Why
On a Linux guest, a production `Checkpoint-VM` DOES create the checkpoint, but
`Get-VMSnapshot -VM $Vm` (using the pre-checkpoint `$Vm` object) does not always
report it on the first read. A single immediate observation saw zero snapshots
(`hyper-v-snapshot-observed-none-created`) even though the checkpoint existed
(a separate later process — the reconcile — saw it).

An earlier attempt to "fall back to a Standard checkpoint when no snapshot was
observed" was WRONG: because the production checkpoint had actually been created,
the fallback produced a SECOND snapshot with the same name → duplicate
(`hyper-v-snapshot-reconciliation-ambiguous` / `hyper-v-snapshot-standard-fallback-failed`).
The correct handling is to WAIT for the existing checkpoint to become visible, not
to create another one.

## Invariant / consistency
- After the bounded wait the missing checkpoint is still reported, so a genuine
  failure stays identifiable.

## Regression coverage
- `src/__tests__/hyper-v-windows-snapshot-adapter.test.ts`

## History
- v1: exception-only fallback; single immediate observation → visibility lag
  produced false `observed-none-created`. Superseded.
- v2 (WRONG): fell back to Standard on a missing snapshot → duplicated the
  already-created production checkpoint (ambiguous). Reverted.
- v3: observation re-fetches `$Vm` and bounded-retries until the created
  checkpoint is visible; no second checkpoint on an empty read.
- v4 (current): the typed client gets the ID from `Checkpoint-VM -Passthru` and
  waits for that exact ID.
