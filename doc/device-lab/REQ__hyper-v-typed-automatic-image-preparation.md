---
area: device-lab
slug: hyper-v-typed-automatic-image-preparation
status: current
---

# REQ — Prepare automatic Hyper-V images through typed VHD operations

## Supported profiles and compatibility

An actual `device_create` using the automatic `windows-server` or `ubuntu-lts`
profile MUST prepare the catalog image under the existing private profile root
and publish a version-3 manifest only after the image has been fully verified.
The catalog source, expected generation, license acceptance, source cache rules,
public parameters, response shape, deadline errors, and bounded diagnostics MUST
remain compatible. Dry runs MUST leave the host unchanged. A valid cached image
MAY be reused; a base without a manifest and without an acquisition record MUST
be preserved and reported as a conflict rather than deleted or overwritten. A recognized prior
catalog manifest MAY be removed with its associated base for reacquisition only
after its profile, source provenance, exact path, size and file hash match.
Malformed or foreign manifests and their bases MUST remain untouched.
The validated prior pair MUST remain recoverable until the replacement manifest
commits. An interrupted retirement MUST be recovered before the next acquisition.

An omitted create profile MUST resolve to `windows-server` for Windows and
`ubuntu-lts` for Linux, including configuration checks on an existing device.
A matching repeat create MUST return that device without provider mutations.
An explicitly different profile, or conflicting requested base digest or source,
MUST still fail; an existing device MUST NOT determine the automatic default.

## Typed VHD boundary

The production automatic path MUST inspect every source, partial, and published
VHD through typed `Get-VHD`. Ubuntu preparation MUST use typed `Convert-VHD` to
convert the verified fixed VHD to a dynamic VHDX and typed `Resize-VHD` only when
the converted virtual size is below the catalog target. The fixed source MUST
have no parent and the expected virtual size. Every accepted partial and final
image MUST be VHDX, non-differencing, parentless, and the exact target virtual
size. Windows Server automatic preparation MUST likewise use typed `Get-VHD` to
validate its downloaded partial and published image.

Download, QEMU conversion and content comparison, hashing, ACLs, path ownership,
locking, manifest publication and public error mapping remain Device Lab and
host-control responsibilities. The low-level library MUST remain independent of
catalog profiles and Device Lab roots, and each typed mutation MUST target only
one native Hyper-V operation without an implicit retry.

## Failure and cleanup

The automatic transaction MUST apply one acquisition deadline across all phases
and typed operations, including conversion that can outlast the library's normal
short operation timeout. At every process boundary it MUST recheck exact paths,
non-reparse components, file identity and hash before trusting files created in
an earlier phase. A missing, mutated or malformed source or partial MUST stop
publication. An uncertain convert or resize outcome MUST NOT be accepted as
success solely because an output file exists.

Before its first file, an acquisition MUST write a record (`.acquisition.json`)
into the profile root, under the preparation lock and only while no base exists.
Until the record is removed, the partial, the work directory and a base without
a manifest belong to that acquisition. On failure or timeout they MUST be
removed; after a killed broker the next create MUST remove them, before a prior
pair is restored, and prepare the image again. The record MUST be removed last,
and MUST stay while a file cannot be removed because a surviving process has it
open. Create then refuses and says so. Partial and work files, and `.retained`
files of earlier versions, carry names that only an acquisition uses and are
removed even without a record. A valid bounded Ubuntu source cache and every
other file MUST be preserved.
An image that the owner imported MUST NOT be replaced by the shared image when
it fails its checks: create and dry run refuse and name the folder and the way
out.
No manifest may be published from an uncertain outcome, and a bounded,
redacted error MUST be returned. Public
diagnostics MUST NOT expose host paths or raw native output.

## Verification

Tests MUST cover both automatic profiles through broker routing, exact typed VHD
operation order and arguments, Ubuntu convert and conditional resize branches,
wrong VHD metadata, changed source/partial bytes, malformed or lost mutation
responses, deadline behavior, existing-base preservation, cleanup ownership, a
broker killed at each stage, and no manifest after uncertainty. Static and package tests MUST cover the trusted
PowerShell asset. Linux simulation cannot prove native Windows Hyper-V behavior;
Windows-host acquisition remains a separate parent Goal requirement.
