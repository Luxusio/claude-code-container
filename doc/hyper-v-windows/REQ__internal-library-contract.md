---
area: hyper-v-windows
slug: internal-library-contract
status: current
---

# REQ — Internal Hyper-V Windows library contract

## Purpose

`packages/hyper-v/src/` is the package-ready TypeScript boundary between a
Windows Hyper-V host and higher-level consumers. It has two public layers:

```text
Windows Hyper-V
    <-> hyper-v-windows/low-level
        <-> hyper-v-windows/lifecycle
            <-> consumer adapter (Device Lab today)
```

The low-level layer represents native Hyper-V operations and observations
without consumer policy. The lifecycle layer adds generic reconciliation and
bounded retry behavior. Both layers are one future extraction unit. Device Lab
is a consumer and MUST remain outside that unit.

This requirement defines the supported vertical slices accumulated so far. It
is not a claim of complete WMI v2, HCS, VHD, networking, image, or
guest-management coverage. Networking is split into host fabric (2A), VM
adapter/bootstrap (2B), and setup-network retirement (2C); only a slice whose
production consumer has moved through this boundary is complete.

## Low-level operation contract

The low-level client MUST provide typed counterparts for these native
Hyper-V operations:

| TypeScript operation | Native primitive | Result |
|---|---|---|
| get VM | `Get-VM` | exact VM result array |
| get VM hard disks | `Get-VMHardDiskDrive` | exact hard-disk result array |
| get VM DVD drives | `Get-VMDvdDrive` | exact DVD-drive result array |
| get VM snapshots | `Get-VMSnapshot` | exact checkpoint result array |
| start VM | `Start-VM` | typed success result |
| stop VM | `Stop-VM` | typed success result |
| remove VM | `Remove-VM` | typed success/void; VM only |
| checkpoint VM | `Checkpoint-VM` | the created checkpoint, exactly one |
| remove VM snapshot | `Remove-VMSnapshot` | typed success/void |
| restore VM snapshot | `Restore-VMSnapshot` | typed success/void |
| get virtual switches | `Get-VMSwitch` | exact bounded switch result array |
| create virtual switch | `New-VMSwitch` | exactly one created switch |
| repair virtual-switch notes | `Set-VMSwitch` | typed success/void |
| remove virtual switch | `Remove-VMSwitch` | typed success/void |
| get all VM network adapters | `Get-VMNetworkAdapter -All` | exact bounded attachment evidence |
| get bounded exact-name VMs | `Get-VM` | exact requested-name inventory only |
| get host network adapter | `Get-NetAdapter` | exact bounded adapter result array |
| get host IPv4 addresses | `Get-NetIPAddress` | exact bounded address result array |
| create host IPv4 address | `New-NetIPAddress` | exactly one created address |
| remove host IPv4 address | `Remove-NetIPAddress` | typed success/void |
| get NATs | `Get-NetNat` | exact bounded NAT result array |
| create NAT | `New-NetNat` | exactly one created NAT |
| remove NAT | `Remove-NetNat` | typed success/void |

### Snapshot selector and result contract

A checkpoint is addressed by a VM selector plus a snapshot selector shaped like
the VM selector — `{kind:"id"}` or `{kind:"name"}` — and validated by the same
rules: a canonical GUID, or a non-empty bounded name free of control characters
and the cmdlet wildcard characters `*`, `?`, `[`, `]`.

The snapshot result carries native fields only: `id`, `name`, `vmId`, `vmName`,
`snapshotType`, `parentSnapshotId`, `parentSnapshotName`, and
`creationTimeMilliseconds`. A root checkpoint reports `parentSnapshotId` and
`parentSnapshotName` as `null`; that is a value, not a decode failure.

`Checkpoint-VM` returns the checkpoint the host actually created, via
`-Passthru`, so a caller never re-reads it by name. Exactly one item is
required; zero or many is `result-ambiguous`.

Snapshot resolution inside the transport is exact-match only: the requested
checkpoint MUST match exactly one record, otherwise `snapshot-not-found` or
`snapshot-selector-ambiguous`. The library never applies a consumer naming
convention, and MUST NOT contain any CCC owner, device, or incarnation
identifier.

Each low-level call MUST validate one typed request, make exactly one transport
attempt, strictly decode its bounded response, and then return or throw. The
PowerShell transport resolves an ID/name selector with a scoped `Get-VM` read and,
for operations other than `Get-VM`, invokes exactly one requested target
primitive. It MUST NOT
silently retry, poll for a desired state, translate
an owner identity, reconcile a journal, delete a disk or ISO, release a network,
or mutate Device Lab state.

Selector resolution MUST query the requested ID or name with `Get-VM -Id`
or `Get-VM -Name`, then filter the result to that exact selector. Selector
absence is valid when the scoped query succeeds with no matching record. If it
emits `ObjectNotFound,Microsoft.HyperV.PowerShell.Commands.GetVM` with the
`ObjectNotFound` category, the transport MUST make one confirming host-wide
`Get-VM -ErrorAction Stop` read and exact-filter its result. A valid name query
MAY report the same no-match as `InvalidParameter,Microsoft.HyperV.PowerShell.Commands.GetVM`
with the `InvalidArgument` category; that exact pair MUST use the same confirmation
read and MUST NOT be accepted for ID selectors. Only a successful confirmation
read can establish absence; an error from that read MUST propagate.
The native error ID and target text alone are not proof of absence, because an
existing VM may be inaccessible. Missing cmdlets/modules, host-service
failures, permission errors, and all other native errors MUST propagate as
failure; they MUST NOT be converted to VM absence.

The bounded exact-name inventory read (`Get-VM -Name` with 1–32 distinct names)
follows the same absence rule. Each missing name MAY be reported by either
exact no-match pair above. If any such record appears, the transport MUST make
one confirming host-wide `Get-VM -ErrorAction Stop` read, filter it by
case-sensitive exact name, and return only that result; an error from that read
MUST propagate. Every other error record MUST propagate. `TargetObject` is not
evidence of absence.

The trusted Hyper-V module manifest MAY be installed directly at the protected
System32 `Modules\Hyper-V` root or beneath a numeric version directory such as
`2.0.0.0`. Resolution MUST remain inside that exact system root, accept only a
direct manifest or non-reparse numeric-version child, choose the highest
version deterministically, and verify the imported module base. It MUST NOT
fall back to PATH, `PSModulePath`, or an arbitrary discovered module.

Selectors and operation options MUST model native identity and parameter-set
semantics, such as VM ID or VM name. Consumer identifiers such as `ownerId`,
`deviceId`, `incarnationId`, backend name, MCP command, HTTP status, or a CCC
filesystem layout MUST NOT appear in a low-level public type.

The executor/transport is injected. It owns process execution, timeout,
cancellation, output-size enforcement, and process-tree cleanup. A low-level
client normalizes the executor's result; it does not expose shell argument
arrays, broker `ProviderCommand`, raw parser helpers, or CCC command-runner
options as its public API.

The package-owned PowerShell asset MUST be read and digest-verified once, and
the exact verified source plus JSON request MUST be wrapped by the exported,
bounded in-memory execution-envelope helper. Consumers such as the Device Lab
adapter MUST invoke the exported fixed bootstrap with `-Command`; they MUST NOT
reopen the verified asset with `-File` or send the operation JSON directly to a
script that expects the in-memory envelope.

The fixed bootstrap MUST pass its UTF-8 JSON envelope as Base64 ASCII over the
existing redirected Console streams. It MUST NOT depend on mutable Console
encoding properties or overload-sensitive custom stream construction.
Standalone privileged fixture responses MUST use one
fixed ASCII marker followed by Base64 of UTF-8 JSON rather than assuming all
stdout is one JSON document. The decoder MAY ignore other bounded stdout lines,
but it MUST require exactly one marker and reject invalid Base64, invalid UTF-8,
or malformed JSON without returning raw privileged output in an error.

The repository real-host command MUST execute this scenario as an opt-in
Vitest spec so assertion failures, timing, filtering, and output use the normal
test framework. General Vitest runs MUST skip the privileged scenario unless
the dedicated command enables it. The command MUST compile only the isolated
Hyper-V Windows library and parse only its fixture before Vitest; it MUST NOT
run the generic full-project build. An extracted installed package MAY retain a
prebuilt no-devDependency launcher fallback because Vitest is not a runtime
dependency.

### Host-network type and operation contract

The slice-2A public boundary MUST distinguish semantically different native
values with module-private `unique symbol` brands. At minimum, virtual-switch
ID/name, NAT instance ID/name, interface index, IPv4 address, canonical IPv4
CIDR, and prefix length are mutually non-assignable where their meanings differ.
The module MUST export named opaque types and safe `parseX`, `decodeX`, or
`createX` functions; it MUST NOT export a brand constructor, a cast helper, or
an `unsafe` shortcut. Native notes remain an open string because Windows may
return values unknown to this library.

Factory names communicate the trust transition:

- `decodeX(unknown)` validates an entire external protocol or persisted shape;
- `parseX(string | number)` validates and normalizes one primitive value;
- `createX({...})` validates relationships between fields;
- `planX(observation, request)` is a pure reconciliation decision.

A host-network aggregate factory MUST prove that its CIDR is canonical, its
prefix length is supported, its gateway belongs to that subnet and is not a
reserved network/broadcast address, and its switch/NAT names are valid. CIDR
and prefix length MUST NOT remain independent unchecked public inputs. Invalid
factory input is a named validation failure and invokes no executor.

Operation-specific methods and selectors are required. A host-wide operation
MUST NOT carry a placeholder VM selector, and a switch identity MUST NOT be
accepted where a NAT, VM, or interface identity is required. Each request maps
to exactly one target primitive from the table above. Selector resolution or
result confirmation is a separate read, never a hidden second mutation.
Responses are decoded from `unknown` with exact schema version, operation,
keys, field ranges, and bounded collection sizes. Unknown native type/status
strings remain observable; reconciliation fails closed when an unknown value
would affect a mutation decision.

The following exported names define the source-level construction contract:

```ts
import {
  createHyperVHostNetworkSpec,
  parseHyperVNatName,
  parseHyperVVirtualSwitchName,
  reconcileHyperVHostNetwork,
} from "./hyper-v-windows/index.js";
import type { HyperVHostNetworkObservation } from "./hyper-v-windows/index.js";

const switchName = parseHyperVVirtualSwitchName("ccc-internal");
const natName = parseHyperVNatName("ccc-nat");
const network = createHyperVHostNetworkSpec({
  switchName,
  natName,
  cidr: "172.31.240.0/24",
  gateway: "172.31.240.1",
});

declare const observation: HyperVHostNetworkObservation;
const outcome = reconcileHyperVHostNetwork(observation, network);
```

The negative compile contract MUST contain equivalent rejected examples:

```ts
import {
  createHyperVHostNetworkSpec,
  parseHyperVNatName,
} from "./hyper-v-windows/index.js";
import type { HyperVWindowsNetworkClient } from "./hyper-v-windows/index.js";

const natName = parseHyperVNatName("ccc-nat");

createHyperVHostNetworkSpec({
  // @ts-expect-error a NAT name is not a virtual-switch name
  switchName: natName,
  natName,
  cidr: "172.31.240.0/24",
  gateway: "172.31.240.1",
});

declare const client: HyperVWindowsNetworkClient;

client.removeVMSwitch({
  identity: {
    // @ts-expect-error a raw GUID is not a virtual-switch ID
    id: "11111111-2222-3333-4444-555555555555",
    // @ts-expect-error a raw string is not a virtual-switch name
    name: "ccc-internal",
  },
});
```

Positive and negative fixtures MUST compile under a focused `noEmit`
configuration with `strict`, `exactOptionalPropertyTypes`, and
`noUncheckedIndexedAccess`. The focused contract MUST run from normal build/CI,
compile packed `dist` declarations from a root-entrypoint-only consumer, and
normally finish within 5 seconds with an 8-second ceiling absent host load. A
fixture must also prove that non-exhaustive outcome handling and illegal cleanup
provenance fail compilation. Production code and fixtures MUST NOT use
`as HyperV...`, double casts, or non-null assertions to bypass these contracts.

### Host-network reconciliation contract

Host-network reconciliation is consumer-neutral state adjustment, not a change
to VM start/stop lifecycle. It consumes decoded observations and returns closed
discriminated outcomes such as `settled`, `conflict`,
`needs-administrator`, `execute`, and `indeterminate`. Managed/unmanaged,
adoption, cleanup provenance, and removal results are likewise closed unions,
not optional-boolean combinations. Every controlled union is handled by an
exhaustive `switch`, `assertNever`, or `satisfies Record<...>` table. A branch
that permits mutation carries exact ID/name and precondition evidence in an
implementation-private prepared action that Device Lab cannot construct.
Operation is a correlated type parameter: ensure outcomes/actions cannot be
combined with cleanup outcomes/actions in a transaction result, or vice versa;
operation-specific conflict and indeterminate reasons are correlated as well.
That correlation also holds when consumers use the exported default union
without an explicit operation type argument.

Ensure performs ordinary inspection, makes a pure decision, and asks for
administrator consent only for `needs-administrator`. One callback-scoped
administrator executor is acquired for the attempt. Reconciliation MUST inspect
again after UAC and before its first mutation; an executable plan made before
consent is stale. It then executes one prepared primitive, reinspects, and
confirms the exact native identity before advancing to the next dependency.
Inspection, UAC, mutation, confirmation, and retry share one bounded transaction
deadline.
No primitive issued into the callback-scoped administrator executor MAY enter
the one-in-flight session until the relay has been started and has reported
readiness (or can never do so). The session therefore exposes a request-free
`start()` that the scope uses to start the relay; UAC consent, elevated-child
start, pipe handshake, and session bootstrap are paid there, before any
primitive's caller deadline, health floor, or never-ran queue fraction begins.
Those per-primitive budgets measure running primitives and MUST NOT be consumed
by interactive consent latency. The acquisition wait is bounded by the
transaction deadline and the abort signals, the elevation deadline is
re-checked after it, and a relay that exposes no readiness signal is admitted
as soon as the session has started it.
Session error codes are a closed exported union and the network client MUST
forward them verbatim as bounded transport codes; only strings outside that
union and the elevation union collapse to `executor-failed`.
The generated elevated child program and its actual launch loader MUST enter
the Windows PowerShell parser gate beside the relay bootstrap. If the child
is staged in a temporary file, the loader MUST bound its read, verify the
independently bound byte length and digest, and execute the same verified bytes.
Checking a pathname and subsequently executing it with `-File` is insufficient.
The loader MUST arm qualified elevated expiry before file access; staging and
loading consume the existing acquisition budget. Its Windows shared-counter
expiry MUST be refreshed from the relay's remaining allowance immediately
before RunAs, and the loader and watchdog MUST charge consent and their own
startup time rather than restart a captured duration. The unelevated owner MUST
clean only its exact staged file and empty directory, without recursive removal
through a replaceable pathname. Native RunAs cancellation MUST retain error
1223 so that the existing gate can distinguish refusal from launch failure.
These are derived implementation obligations of the authenticated, bounded
administrator-executor contract above, rather than new user configuration.
Parser success alone does not establish correct loading, authentication or
shutdown; native Windows qualification MUST exercise the actual relay.
Closing the callback-scoped administrator executor MUST also be bounded without
racing termination proof. The medium-integrity PowerShell relay MUST NOT use an
asynchronous copy from its redirected standard input: Windows anonymous pipes
do not support overlapped read/write, so PowerShell 5.1 cannot make completion
of that copy a portable shutdown signal. Instead, after authentication the
relay MUST synchronously forward the existing bounded line protocol. It writes
one request line to the administrator pipe, forwards its one response line to
Node, and flushes both directions before accepting the next request. This is
valid because the session transport permits only one in-flight request. The
relay also MUST NOT rely on its lower-integrity token to terminate the elevated
child. At normal scope closure, only when no request is
pending or queued and before the operation deadline timer has fired, the Node
parent MUST disarm that relay timer and send an explicit session-close frame
to the relay. This control frame MUST contain the relay-only terminal token and
an absolute five-second finalization deadline computed by Node when scope close
begins. The relay validates both, forwards only the existing child session-close
marker through the already authenticated administrator pipe, and never exposes
the relay token to the elevated child. Once the control-frame write callback
confirms that the ordered bytes were accepted, Node MUST end relay stdin. That
write handoff has its own one-second bound; expiry records `relay-input-write`
and enters the abrupt path, so a delayed callback cannot consume the margin
between the inner and outer shutdown owners. A
scope closed with unfinished work, or after deadline handling has begun,
MUST use the abrupt path so the close frame cannot queue behind an unconfirmed
mutation or corrupt an in-progress relay handshake. The relay MUST recognize
the exact correlated close-control line, synchronously write and flush the
child's existing close marker to the administrator
pipe, and stop accepting input without depending on redirected-stdin EOF. The
elevated session MUST consume the frame between operations and leave its request
loop. After exact elevated-child termination reinspection and pipe disposal, the
relay MUST emit one terminal acknowledgement correlated by a separate random
token that is not present in the elevated child source. The relay MUST NOT use
a pipe-to-stdout asynchronous copy: the same thread that forwards a bounded
response line and flushes standard output owns terminal failure and
acknowledgement output. This
single-writer rule makes the last response observably ordered before terminal
output without an asynchronous drainage race. An acknowledgement before normal
scope closure, or any stdout protocol line after the acknowledgement, is
invalid. Successful relay completion requires the terminal acknowledgement,
complete relay-stdout drainage, and the exact Node-owned relay process `exit`
event. This ensures every terminal protocol line has been validated before
success and MUST NOT depend on the later stdio `close` event. The
Node wrapper MUST reject an otherwise successful callback when relay completion
contains any bounded primary failure; primary shutdown failure cannot be
discarded merely because it is not a termination-stage failure. A direct
execution result with valid `status` and `stdout` fields already carrying that
exact bounded failure counts as surfaced; an arbitrary callback object with a
matching `error` property does not.
A callback that already threw retains its own error unless termination identity
is uncertain.
The
elevated watchdog remains bound to the transaction deadline, so this contract
does not promise graceful shutdown after that deadline has expired. Abrupt
transport, protocol, and deadline failures still use the force-stop path.

After the close line is flushed, the medium-integrity PowerShell relay uses the
remaining part of Node's absolute five-second window to confirm the exact
elevated process exit. It always subtracts a 500-millisecond exact-process
force-stop confirmation reserve from the remaining budget before calculating
the graceful wait, including when relay scheduling has already consumed part of
the window.
The relay emits
`hyper-v-network-elevation-termination-unconfirmed` when the same process
remains. The Node-owned relay process then has a strictly longer ten-second
grace from the same scope-closure instant before its force fallback. The
absolute inner deadline cannot slide when relay scheduling or pipe reads are
delayed, leaving strict margin before that force fallback. A missing or invalid
terminal token, undrained relay stdout, and a terminal acknowledgement without
process exit fail closed as separate bounded stages. The callback wrapper MUST
wait a third, strictly longer fifteen-second window for that force fallback to
publish and close the relay; equal adjacent windows are invalid because process
close delivery occurs asynchronously after the force timer fires. Once normal
graceful close has begun, these shutdown windows are not recomputed from the
operation deadline.

The stable error code remains
`hyper-v-network-elevation-termination-unconfirmed`. Its bounded diagnostic
stage MUST distinguish `elevated-child`, `relay-terminal-ack-missing`,
`relay-terminal-ack-invalid`, `relay-process-exit-timeout`,
`relay-output-drain-timeout`, `relay-input-write`, and
`relay-completion-timeout`; no native exception text,
path, PID, or unbounded output may be included. The standalone real-host proof
MUST report that stage separately without changing the stable failure text.
When that stage is a relay fallback, the proof MUST also report a bounded,
typed diagnostic snapshot that distinguishes graceful close from abrupt
discard. Any transition from a graceful close attempt into force-stop MUST be
reported as abrupt. The snapshot names only the last known operation—including
an admitted call that returns locally for cancellation or deadline expiry—or
the operation/error pair from the same failed execution, using their existing
closed sets, and records the last token-correlated relay progress stage,
and states whether the close write, relay exit, stdout drain, stderr presence,
and force timer were observed. Exact non-negative safe-integer counts for
caller-active executions and delivered requests still pending in the session
MUST be captured when
scope closure selects graceful or abrupt shutdown, before closing the session
settles outstanding work; they MUST NOT silently saturate. If the relay's
ten-second force boundary has already recorded a specific bounded termination
stage but stdout cannot drain, the fifteen-second wrapper bound MUST preserve
that stage rather than replace it with `relay-completion-timeout`. It MUST NOT include the correlation token,
native stderr, exception text, a path, or a PID. The exported unknown-error
extractor and any optional injected relay diagnostic provider MUST validate and copy the
snapshot at runtime against private immutable membership tables whose exported
authoritative operation and session-error tuples are frozen at declaration. An invalid or
throwing provider yields a null relay snapshot (while retaining a valid typed
execution snapshot),
rather than replacing the stable termination error or exposing its exception.
Adding diagnostics MUST NOT make the relay injection contract incompatible with
an otherwise valid relay that does not expose a diagnostic provider.
Progress frames are diagnostic
only: they MUST be authenticated by the relay terminal token, filtered from the
session response stream, bounded to a closed stage set, and MUST NOT relax the
terminal acknowledgement or exact-process termination requirements.
A fatal relay-protocol rejection is an absorbing parser state: all later stdout
lines remain drained for lifecycle completion but MUST NOT be interpreted as
control or session frames, overwrite the primary failure, or advance progress.
The authenticated elevated child's explicit termination-unconfirmed failure is
absorbing under the same rule.
Before relay readiness, every stdout line other than the expected control
handshake is a fatal absorbing protocol rejection; ordinary or session output
MUST NOT be silently discarded and followed by privileged execution.
Requests whose transport write completion explicitly reports non-delivery MUST
NOT contribute to the delivered-pending count even while their bookkeeping
entry remains unsettled.
An already-recorded bounded primary relay failure takes precedence over the
later `relay-input-write`, `relay-terminal-ack-missing`, and
`relay-process-exit-timeout` fallbacks, and a primary
failure decoded afterward replaces an earlier fallback. Only the authenticated
elevated child's explicit termination-unconfirmed result replaces a primary
failure and becomes absorbing so later asynchronous relay events cannot erase
the fail-closed result. This preserves primary/fallback ordering while making
the authenticated child result authoritative in every event order.
Every injected relay failure provider and completion value MUST cross an
exception-contained runtime decoder. Completion fields are read once and must
form the correlated closed union; rejection, malformed values, throwing
providers, and invalid codes or stages become bounded fail-closed evidence.
Arbitrary callback results inspected only to avoid duplicating a surfaced relay
error follow the same single-read exception boundary, and cannot replace the
bounded relay failure with a getter or Proxy exception. A relay request-write
failure may notify the session immediately, but MUST NOT resolve relay
completion before exact process exit and stdout drainage are observed or the
existing bounded termination fallback expires.
The wrapper completion watchdog remains a referenced event-loop handle while
awaited, is cleared when completion wins, and makes a bounded best-effort relay
kill before reporting timeout or malformed/rejected completion evidence.
Verification MUST prove that
idle normal close writes the close frame before ending relay stdin, the write
callback ends stdin without waiting for terminal acknowledgement, a missing
write callback fails at the one-second bound, relay completion does not depend
on redirected-stdin EOF, every request has exactly one flushed response before
the next input line is accepted, the token-correlated absolute close deadline is
validated, the exact child close line is flushed before child
termination is inspected, and one synchronous writer owns response and terminal
output,
acknowledgement and exit work in either arrival order, completion waits for
stdout EOF without requiring stdio close, malformed or duplicate
acknowledgements fail closed even when process exit arrives before stdout
drains, and premature or post-terminal lines fail closed. Any unterminated
stdout bytes remaining at EOF enter the typed termination-failure path in both
graceful and abrupt shutdown without erasing an earlier termination stage,
unfinished work and abrupt discard still kill, the session bootstrap recognizes
close before request decoding, the operation timer is disarmed before the frame
write, completion after the ten-second relay force window can still settle, and
a relay which never completes fails closed at the fifteen-second wrapper bound.
Verification MUST separately cover an abrupt discard with a queued/session
failure and a graceful close that stalls or exits inside the relay finalizer, so
neither can collapse back into an unactionable acknowledgement-only diagnostic.
The Windows static job MUST materialize and parse the exact runtime relay
bootstrap as well as the elevated session bootstrap; substring assertions alone
do not prove PowerShell 5.1 syntax. A source-checkout real-host command MUST run
that parser gate before requesting UAC, so malformed relay source cannot reach
the privileged proof. Runtime TypeScript materialization MUST use the installed
transformer supported by the package's Node `>=20.19.0` range and MUST NOT depend
on Node's newer native type stripping. A verification-only flag that disables
native type stripping MUST be enabled through runtime capability detection, not
from the Node major version, because supported early Node 22 releases do not
recognize that flag.

Cleanup decodes provenance, inspects exact identities and VM adapter
attachments, and repeats both checks after privilege transition. It removes
only confirmed managed identities in dependency-reverse order: NAT, gateway,
then switch. A switch still in use is deferred with enough state for a later
attempt. "In use" means a virtual machine's adapter. Management OS adapters
MUST NOT defer cleanup: an Internal switch's own `vEthernet (<name>)` host
endpoint is created with the switch, returned by `Get-VMNetworkAdapter -All`,
carries the managed gateway address, and is removed by `Remove-VMSwitch`, so
counting it defers every Internal switch permanently. If an attachment is present at the initial ordinary inspection,
cleanup does not request administrator access and preserves NAT, gateway, and
switch. If an attachment first appears after NAT removal, that confirmed NAT
removal remains recorded while gateway and switch are preserved for a later
attempt. A same-name resource with a different ID is a successor conflict and
MUST NOT be repaired, adopted, or removed from name/marker evidence alone.

A mutation may have reached Windows even when the response is missing. Such a
result is `indeterminate` and MUST NOT be automatically retried or compensated.
Fresh exact ID/name inspection resolves it as follows: expected resource and
state confirms success; proven absence permits a later create; same name with a
different ID is conflict; ambiguous evidence fails closed while preserving
intent/state. After a mutation response is received, the adapter performs a
fresh exact reinspection and publishes the confirmed action. Device Lab then
atomically checkpoints that action's exact resource receipt before the adapter
may issue the next primitive. If the mutation was applied but its response was
lost, no receipt is invented: a retry may recover only when fresh inspection
exactly matches the unique token-scoped intent (including marker and names).
On restart, any checkpointed switch or NAT ID is supplied to reconciliation
before mutation; a same-name successor therefore conflicts before it can
receive a gateway or NAT. Receipt decoding rejects marker, switch-ID, NAT-name,
prefix, and gateway contradictions both with the intent and between receipts.
If the exact predecessor is proven absent, a confirmed replacement receipt may
supersede it and invalid dependent receipts are cleared before the next
primitive. When a compatible stable↔token CCC identity is recognized without
current state, Device Lab atomically aligns the intent's top-level identity
before creating any missing resource. That checkpoint durably records
`ownershipOrigin: "adopted"`, so a restart cannot reinterpret the aligned token
identity as a fresh intent; pre-existing adopted resources remain unmanaged
both before and after partial-fabric recovery.
When current state already exists, the same exact-ID stable↔token transition
atomically checkpoints marker, NAT name, and NAT instance ID together before
any missing resource is created. Per-action ownership receipts build on that
revised state, so a crash cannot lose ownership of a resource created after the
transition.
Recovery consumes confirmed receipts through the same NAT -> gateway -> switch
cleanup planner; an indeterminate action is never removed before reinspection
proves what occurred.

Networking cmdlets MUST be module-qualified. Hyper-V, NetAdapter, NetTCPIP, and
NetNat manifests are resolved only beneath protected System32 module roots;
missing, outside-root, reparse, and untrusted resolutions fail closed. The
existing outer session request correlation remains authoritative for slice 2A:
one-shot execution has one in-flight request, so this slice does not duplicate
a request ID inside every response envelope.

### Native-fidelity rules

- A native collection is always represented as a readonly array. Absence of
  members is an empty array, never a missing property, `null`, or a synthesized
  scalar.
- In particular, a VM with no hard disks has `hardDiskDrives: []`, and a VM
  with no DVD drives has `dvdDrives: []`. Both are valid observations.
- One or many attachments are preserved in native order with one typed record
  per result. The API MUST NOT collapse them to `diskPath`, the first drive, or
  an inferred base VHD.
- A drive with no mounted path preserves that native fact as `path: null`; the
  drive itself is not omitted. An empty DVD drive is safe. A pathless hard-disk
  record (including a pass-through physical disk identified by `diskNumber`)
  is an attachment conflict until a future explicit physical-disk allowlist
  proves ownership.
- Required identifiers and structural fields are validated. Unknown native
  state, status, controller, and checkpoint strings are preserved as strings
  rather than coerced into a closed enum or an `Unknown` substitute.
- GUID comparisons are case-insensitive and returned GUIDs use lowercase,
  hyphenated `D` format (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`). Windows path ownership comparisons are
  case-insensitive; display values remain the observed strings.
- `Remove-VM` removes only the VM object. VHD/VHDX/AVHDX files, ISO media,
  credentials, journals, Device Lab inventory, and network allocations are not
  low-level side effects.
- A value native spells more than one way gets one opaque type with one
  canonical form, one tolerant parser, and a renderer per external spelling. A
  parser per spelling is not acceptable, because it puts the choice of parser at
  the call site. MAC addresses are the worked example: `Get-VMNetworkAdapter`
  reports bare hex, `Get-NetNeighbor` reports hyphen groups, and Device Lab
  records colons. Separators may not be mixed within one value.
- A native value that cannot be parsed, and a native placeholder standing for
  "not assigned yet", both decode to absent rather than to a value or a dropped
  record. The all-zero MAC of an adapter awaiting a dynamic address is the case
  to reason from: dropping the record would hide an adapter that is holding a
  switch in use, and absent is the one representation no identity comparison can
  match — which is what stops a removal selecting a target by accident.
- A destructive primitive names every part of its target's identity and the
  native side re-resolves from all of them, acting only on exactly one match.
  `Remove-VMNetworkAdapter` carries VM, adapter name and MAC together because
  Hyper-V permits two adapters on one VM to share a name, so a name alone is not
  an identity. This is a second fence behind reconciliation's decision, never a
  substitute for it.

## Failure contract

Every low-level failure MUST reject with an exported `HyperVWindowsError` (or
an exported subclass/discriminated equivalent) carrying a stable category and
the attempted native operation. The stable categories are:

| Category | Meaning | Retry implication |
|---|---|---|
| `validation` | Caller request is invalid or unsafe | terminal; executor was not called |
| `transport` | Executor could not complete, including spawn, timeout, or cancellation | lifecycle may retry only under an explicit bounded policy |
| `protocol` | Output is missing, oversized, malformed, ambiguous, or structurally invalid | terminal/fail closed |
| `native` | Hyper-V/PowerShell completed with an operation failure | preserve native bounded code; policy remains above low-level |

Error objects MUST expose enough bounded context to identify the operation and
category. They MUST NOT expose credentials, request stdin, generated command
text, unbounded stdout/stderr, or unrestricted host paths. Oversized or malformed
native output is a protocol failure, never a partial success. A timeout or abort
is a transport failure, never an inferred native result.

## Lifecycle contract

The lifecycle layer consumes low-level observations and generic expectations.
It MAY provide composite inspection, reconciliation, journal-store ports, a
clock, and bounded retry. It MUST NOT import Device Lab, its broker, MCP/HTTP
contracts, or CCC ownership helpers.

A generic VM expectation contains native identity (`id`, `name`, and optional
exact `notes`) plus an explicit attachment allowlist and/or allowed roots. A
lifecycle intent describes the desired VM operation/state without using
`device_*` command names. The first slice does not persist intents and therefore
does not expose an unused store port. If persistence later moves into the
library, it MUST use a generic injected store interface; the library MUST NOT
choose a filename, root directory, JSON version, or owner partition.

Reconciliation returns a discriminated outcome. The first slice MUST distinguish:

| Outcome | Required meaning | Mutation/retry rule |
|---|---|---|
| `settled` | exact identity, safe attachments, and the terminal state for the intent | caller may commit state and clear its journal |
| `pending` / `transitioning` | identity is safe but native state is transitional or not yet terminal, including an unknown state string | preserve journal; retry only within explicit bounds |
| `absent` | no matching VM exists | remove is idempotently settled; non-remove remains explicit and does not fabricate success |
| `identity-conflict` | duplicate, mismatched ID/name, or mismatched expected Notes prevents unique identity proof | terminal; preserve journal; do not mutate |
| `attachment-conflict` | at least one observed disk or mounted DVD is outside the explicit allowed paths/roots | terminal; preserve journal; do not mutate |

Attachment validation is an observed-subset safety fence. Every observed
hard-disk path and mounted DVD path MUST be inside the expectation's explicit
allowed set or a root allowlist for that attachment kind. A hard-disk root
MUST NOT implicitly authorize DVD media, and a DVD root MUST NOT implicitly
authorize hard disks. Expected attachments are not required to be
present: zero attachments is safe partial residue after identity has been
proven. The settled outcome SHOULD expose that expected attachments are missing
as drift/diagnostic data, but missing expected media MUST NOT be reclassified as
an ownership conflict.

Consequently, each of these is normative:

- exact identity + `hardDiskDrives: []` + `dvdDrives: []` + terminal state
  reconciles as `settled`, possibly with expected-missing drift;
- any foreign disk or mounted DVD reconciles as `attachment-conflict`;
- any pathless hard disk reconciles as `attachment-conflict`; a bounded
  `diskNumber` MAY be retained for diagnostics, but never authorizes removal;
- an unknown/transitional state preserves its raw string and reconciles as
  `pending`/`transitioning`;
- an absent VM satisfies a remove intent without calling `Remove-VM` again;
- destructive removal may occur only after unique identity and attachment
  safety are proven;
- if lookup by expected ID is absent, the Device Lab consuming layer MUST query
  the exact expected VM name before treating remove as settled; any same-name VM
  with a different ID is an identity conflict and preserves all cleanup state;
- low-level/native uncertainty never causes journal clearing or destructive
  consumer cleanup.

Retry MUST have explicit bounds (attempt count and/or deadline), respect
cancellation, stop on settled and terminal conflict outcomes, and use an
injected clock/sleeper where needed for deterministic tests. No implicit
infinite loop is permitted. A consuming adapter that supplies a shared deadline
MUST recompute the remaining timeout for every low-level invocation rather than
reusing a timeout captured before a multi-step reconciliation.

## Device Lab consuming boundary

The Device Lab consuming layer (the dedicated adapter plus broker orchestration)
is the sole translator between current CCC policy and the generic library. It
owns:

- `ownerId`, `deviceId`, `incarnationId`, backend names, the CCC VM name and
  Notes marker;
- the version-1 `operation.json` schema, operation IDs, journal path, and
  atomic persistence;
- translation from `device_start`, `device_stop`, `device_reboot`, and
  `device_delete` to generic lifecycle intents;
- owner/device state mutation, public MCP/HTTP status and error mapping;
- allowed device artifact roots and expected `root.vhdx`, differencing disks,
  and provisioning media;
- post-removal network release and guarded artifact cleanup.

For host networking, Device Lab additionally owns the version-1 network
state/intent decoder and encoder, CCC marker/adoption policy, address and MAC
allocation, storage revision checks, and the administrator-consent message. All
persisted JSON enters that decoder as `unknown`. The decoder applies existing
legacy defaults and rejects impossible provenance combinations; the encoder
retains the existing version, required fields, filenames, and public result and
status shapes. Fresh intent is token-scoped and records enough native identity
to recover a switch, gateway, or NAT created before the final state commit.
Legacy v1 intents remain readable with conservative adoption rules.

The exact-name VM inventory request is bounded to at most the current allocation
batch of 32 names. Device Lab, not the library, correlates native Notes and
owner/device/incarnation identity, and rejects duplicate requested names,
duplicate observations, and foreign ambiguity. After slice 2A production broker
code MUST NOT call the legacy host-fabric ensure, cleanup, or allocation-inspect
generators. The setup command's private network ensure remains a documented 2C
concern and MUST NOT be reported as migrated by 2A.

The adapter module owns journal-command/expectation translation and creation of
the injected executor/client. Its broker command bridge uses the library's
fixed in-memory bootstrap and bounded envelope helper, keeping the production
consumer on the same transport contract as the standalone real-host proof.
Broker orchestration retains journal persistence,
state/public-error mutation, network release, and guarded artifact cleanup. The
Device Lab consuming layer MUST preserve the existing on-disk journal schema;
no migration is required for this slice. Broker orchestration MUST clear that
journal only after a typed settled outcome and the current Device Lab completion
rules. Pending, transport, protocol, native, identity-conflict, and
attachment-conflict paths preserve it.

For recovery from a stable terminal-state mismatch, broker orchestration MAY
invoke the lifecycle outcome's single typed `start` or `stop` action, then MUST
re-inspect under the same bounded deadline. It clears the journal only if that
fresh outcome is `settled`; a still-pending or conflicting outcome preserves it.

Delete remains split. The library validates identity/attachments and invokes
low-level `Remove-VM`; only after that succeeds (or absence is idempotently
settled) may Device Lab run its existing path-contained artifact and network
cleanup. Neither lifecycle nor low-level knows the Device Lab artifact layout.

## Import and extraction constraints

`packages/hyper-v/src/**` MAY import Node standard-library modules and its own
subtree. It MUST NOT import `device-lab*`, `device-lab-broker`, MCP routes,
broker state, or legacy CCC ownership contracts. The lifecycle layer may import
the low-level layer; the reverse dependency is forbidden.

The internal root entrypoint MUST deliberately export the supported low-level
and lifecycle APIs, and declaration generation MUST include them. Consumers
MUST import the root or the `low-level/index` / `lifecycle/index` layer
entrypoints and MUST NOT deep-import private parser, PowerShell framing, or
transport implementation modules.
The future package split MUST be possible by moving low-level and lifecycle
together and adding package metadata/default Windows transport, without moving
Device Lab policy.

## Verification cues

Linux-runnable fake-executor tests MUST prove at least:

1. each public low-level call makes one transport attempt, performs only the
   documented selector-resolution read plus its single target primitive, and
   maps parameters without artifact deletion;
2. zero, one, and multiple disks/DVDs decode as exact arrays, including a DVD
   drive whose path is `null`;
3. unknown native strings survive decoding;
4. invalid requests make no executor call;
5. malformed/oversized/ambiguous output, native failure, executor failure,
   timeout, and cancellation produce the correct typed category;
6. stable Running/Off terminal states settle with zero attachments;
7. transitional/unknown states remain pending;
8. a foreign disk or DVD conflicts and prevents `Remove-VM`;
9. absent remove is idempotently settled;
10. bounded retry stops on success, cancellation, terminal conflict, and its
    configured limit;
11. the Device Lab version-1 journal translates without an on-disk change;
12. a broker regression clears/reconciles stable zero-disk residue, while a
    foreign attachment preserves the journal and prevents cleanup.

Slice-2A fake-executor and adapter tests MUST additionally prove:

13. opaque network identities reject raw and cross-resource values at compile
    time, legal factories accept canonical values, and invalid factories execute
    no native call;
14. malformed, oversized, wrong-schema/operation, missing/extra-key,
    invalid-range, duplicate, and ambiguous network responses fail decoding;
15. every low-level network method invokes one target primitive, and host-wide
    methods carry no VM selector;
16. reconciliation exhaustively covers settled, conflict,
    needs-administrator, prepared execution, and indeterminate outcomes;
17. ordinary inspection precedes the single UAC request and administrator
    acquisition, post-UAC inspection precedes mutation, and cancellation or
    launch failure performs no mutation;
18. an applied mutation with a lost response is not replayed, and exact
    reinspection distinguishes confirmed, absent, successor-conflict, and
    ambiguous states;
19. cleanup rechecks attachments after elevation and confirms NAT → gateway →
    switch removal by exact identity; each confirmed removal is atomically
    checkpointed before the next primitive, terminal removal deletes state,
    and a switch in use is deferred;
20. crash injection after each freshly confirmed ensure and cleanup action,
    before the next primitive, converges by exact identity or fails closed
    while preserving evidence;
21. v1 golden fixtures and legacy defaults remain byte/shape compatible, and a
    failure or revision conflict does not partially replace persisted state;
22. exact-name inventory remains within 32 names and rejects duplicate or
    foreign ambiguity; and
23. the production broker no longer imports or invokes legacy 2A generators.

Static boundary tests MUST reject forbidden import direction and Device
Lab-specific public terminology under `packages/hyper-v/src/`. Typecheck/build
MUST emit declarations through the internal entrypoint. Integrity checks MUST
cover any package-owned PowerShell asset and its manifest digest.

Real Windows Hyper-V execution remains the hardware proof and MUST be reported
as environment-gated when unavailable; Linux fake-executor success is not a
claim that the Windows E2E passed. Slice 2A Windows Level 3 uses token-scoped
fixtures, records ordinary/elevated session invocation counts, proves exact-ID
cleanup without touching unrelated resources, and verifies one UAC prompt for
the complete cold/warm scenario. Both attempts reuse that authenticated elevated
session while each ensure or cleanup transaction still acquires one callback
scope rather than elevating per primitive. Cold/warm wall time and typed native
invocation counts are recorded. The standalone destructive proof intentionally
does not execute a legacy baseline, so it reports a null legacy count and
`not-run-standalone-safety` instead of claiming a measured comparison. Because
that proof drives the low-level library directly, its wall time and invocation
counts do not include Device Lab's bounded per-action intent-file checkpoints;
those durability writes MUST NOT be inferred from the native-call metrics.

The discoverable network-only command is
`npm run test:level3:hyper-v:windows:network:library`. A non-Windows run reports
an explicit skip and does not count as the Windows hardware proof.

## Standalone real-host verification contract

The package MUST provide one discoverable real-host command that validates the
compiled public `packages/hyper-v/dist/index.js` boundary without starting or
importing Device Lab, its broker, MCP, image acquisition, networking, or guest
setup. The command MUST build the isolated library when source/build inputs are
present and use the packaged compiled boundary when they are absent. Non-Windows
hosts MUST report an explicit skip. A Windows host with a
missing Hyper-V module, required cmdlet, elevation, or running VMMS service MUST
fail preflight rather than report a skip or fabricate absence.
When the standalone command starts with a filtered non-administrator token, it
MUST keep Vitest under that token, request UAC once, and wait for a narrow
privileged scenario runner.
The elevation launcher MUST use the absolute System32 Windows PowerShell path,
pass values inside encoded payloads rather than interpolated command text, and propagate
the elevated exit status and bounded test output through an authenticated,
per-run local named pipe. It MUST NOT rely on CLIXML progress output or a
user-writable temporary result file. UAC cancellation or launcher failure MUST
remain an explicit test failure. An already elevated invocation MUST not prompt.
Early pipe closure, including while PROGRAM bytes are being written, MUST be
handled as a bounded transport failure and MUST NOT escape as an unhandled Node
Socket error. The native watchdog, rather than an unsupported pipe stream
`ReadTimeout` property, bounds a connected client that stops reading.
Compilation, asset validation, and privileged-scenario bundling MUST finish
before UAC. The elevated process MUST receive the bounded self-contained bundle
as bytes, verify the pre-UAC SHA-256 digest, materialize it and a digest-matched
copy of the already-running Node executable only inside a non-reparse,
inheritance-protected SYSTEM/Administrators directory, and MUST NOT reopen
checkout JavaScript, TypeScript, PowerShell, test, or helper files.
Before elevated Windows PowerShell invokes `Add-Type`, it MUST create and verify
that protected non-reparse staging directory and set its own `TEMP` and `TMP` to
the directory. CodeDom compilation MUST NOT use the inherited user-writable
temporary directory.
CodeDom may leave generated descendants in that directory. Cleanup MUST verify
every descendant remains inside the canonical staging root, reject reparse
points before descending, traverse with explicit top-directory-only enumeration,
delete deepest-first without recursive-follow behavior, and finish
before sending the authoritative stdout/stderr/result frames.
The elevated Node process MUST NOT inherit caller environment variables. Its
environment MUST be cleared and rebuilt from a fixed allowlist containing only
trusted Windows roots, OS-derived `SystemDrive`/machine identity, an absolute
System32 `COMSPEC`, a `PATH` limited to System32/Windows PowerShell/Wbem, a
fixed executable-only `PATHEXT` (`.COM;.EXE;.BAT;.CMD`), a System32-only
`PSModulePath`, ProgramData, the protected staging directory as
`TEMP`/`TMP`, and deterministic color controls. Its working directory MUST be
the protected staging directory. None of these values may be copied from the
medium-integrity caller. Node startup/configuration variables such as
`NODE_OPTIONS`, `NODE_PATH`, `NODE_REPL_EXTERNAL_MODULE`, `NODE_COMPILE_CACHE`,
and `NODE_V8_COVERAGE` MUST therefore be absent.
Native fixture command failures MUST cross the privileged boundary only as
bounded operation-stage codes (for example `new-vm-failed` or
`new-vhd-failed`), never as localized exception messages, raw output, or paths.
The final fixture catch MUST forward only explicitly declared stable codes;
every other exception becomes a fixed preflight/create/attach/cleanup fallback.
The elevated host MUST consume stdout and stderr incrementally with fixed-size
buffers under one combined byte limit. It MUST terminate the child immediately
when that limit is exceeded and MUST NOT first materialize either unbounded
stream with `ReadToEnd` or an equivalent API.
The elevated PowerShell process and its Node subtree MUST be contained by
kill-on-close Windows Job Objects. Timeout, output overflow, watchdog expiry,
or host exit MUST terminate descendants; post-termination waits MUST be bounded,
and failure to confirm the direct child and stream closure MUST surface as
`elevation-termination-unconfirmed`.
Before pipe connection, staging, decompression, or `Add-Type`, the elevated host
MUST start an independent trusted bootstrap watchdog that force-terminates it
within the outer bound. After native Job Object containment and the in-process
watchdog are armed, the bootstrap watchdog MUST be terminated and disposed.
The bootstrap watchdog MUST capture the target start identity and process handle
before waiting; it MUST NOT reacquire a numeric PID after the delay.
The pipe server MUST withhold PROGRAM bytes until the elevated client sends a
bounded token-authentication frame. Unauthenticated connections MUST be closed
without consuming the authenticated slot. Every accepted socket MUST be tracked
and destroyed when the launcher finishes, and server shutdown MUST have a fixed
upper bound.
Launcher completion MUST NOT immediately destroy an authenticated result socket.
The parent MUST wait within a fixed bound for a terminal frame and authenticated
socket EOF, then fail explicitly if settlement is not observed.
The non-elevated launcher command line MUST remain below the Windows process
command-line limit even when the elevated host contains compiled helper source.
Its variable launch envelope MUST travel over redirected stdin, and bundle bytes
MUST travel over the authenticated pipe; only fixed, path-independent
bootstraps and digest-bound metadata may be passed with `-EncodedCommand`.
The installed command MUST execute compiled JavaScript compatible with the
package's minimum supported Node version; it MUST NOT rely on runtime TypeScript
stripping or a source loader.
Bundling an imported real-host launcher MUST NOT activate that launcher's
direct-execution branch. Main-module detection MUST be tied to the original leaf
entry identity so the privileged bundle executes exactly one scenario.

The real-host fixture MUST be disposable and unbootable by design: a unique
Generation 2, `NoVHD` VM with no network switch. Fixture PowerShell may create
the VM, VHDX files, and empty DVD drives. Fixture safety checks may read native
identity and attachments only to fence setup/teardown; all verification reads
plus Start, forced Stop, lifecycle reconciliation, and Remove assertions MUST
flow through the compiled public library. The proof MUST cover exact empty and
multiple hard-disk/DVD collections, state convergence, safe and conflicting
expectations, exact ID/name absence after removal, and VHDX retention after
`Remove-VM`.

Fixture cleanup is part of the verdict. The real fixture root MUST live under
the exact test-only `%ProgramData%` parent, not a user-writable temporary
directory. The parent MUST reject reparse points and grant full control only to
SYSTEM and Administrators through a protected exact DACL. The per-run root MUST
start with that same exact DACL and MUST remain non-reparse, inheritance-protected,
and High integrity. Hyper-V MAY add explicit runtime ACEs while attachments
exist; after the exact VM is removed, cleanup MUST replace the root DACL with the
exact SYSTEM/Administrators rules and revalidate it before deleting any file.
Merely adding replacement grants while retaining unrelated explicit ACEs is not
sufficient. An
integrity-label check MUST query `LABEL_SECURITY_INFORMATION` explicitly and
free every native security-descriptor allocation; neither default `Get-Acl`
nor its audit-SACL view is evidence that the label is absent. An
existing parent that lacks those protections MUST be refused, never repaired in
place. First creation MUST protect an unpredictable sibling and atomically move
it to the exact parent name; a destination collision MUST fail closed. An
existing VM may be removed only
after exact ID, Name, Notes, marker-token, and fixture-root containment checks
succeed. A missing ID is safe only when the exact Name is also absent. A
pathless hard disk, attachment outside the fixture root, identity disagreement,
or marker mismatch MUST refuse deletion and preserve evidence. Empty DVD paths
are permitted. No prefix scan or broad cleanup is allowed, and cleanup failure
MUST fail an otherwise successful test.
The packaged fixture script MUST be SHA-256 pinned. The exact bytes that passed
the digest check MUST be delivered to PowerShell as an in-memory script through
stdin; PowerShell MUST NOT reopen the mutable package path after verification.
The production operation asset follows the same rule. A partial create failure MUST preserve evidence and defer to
the same guarded cleanup operation; it MUST NOT run a weaker rollback deletion
path.

The Node-to-PowerShell runner used by this command MUST accept JSON through
stdin, bound combined output and time, honor cancellation, and terminate the
child process tree on timeout, cancellation, or output overflow. PID-based tree
termination MUST be gated by a captured process-start identity, its result and
child close MUST be confirmed within a bounded grace period, and unconfirmed
termination MUST prevent fixture cleanup. Privileged PowerShell and tree-kill
executables MUST be absolute paths resolved below the Windows system directory;
the production resolver MUST obtain the actual system root through Windows'
kernel `GLOBALROOT\SystemRoot` alias rather than caller-controlled environment
variables. PATH or current-directory executable lookup is forbidden. Every PowerShell
process MUST import and verify the absolute system Hyper-V module and invoke
Hyper-V cmdlets with module qualification; preflight state does not carry into
later processes. A nonzero
native process status with a valid bounded JSON envelope MUST remain visible to
the low-level decoder; only spawn failure is represented as a transport error.
Its process and orchestration seams MUST remain injectable so Linux unit tests
can prove ordering, interruption, cleanup, and false-pass prevention without a
Hyper-V host.
