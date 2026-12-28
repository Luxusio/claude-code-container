import { Resolver } from "dns";
import { isIPv4 } from "net";
import { isAbsolute, relative, resolve, sep } from "path";
import { hiddenWindowsPowerShellArgs } from "../../windows-system-powershell.js";

import {
    type HyperVProviderCommand,
    type HyperVCommandOptions,
    type HyperVLinuxSshOptions,
} from "./contracts.js";

export const HYPER_V_RESULT_MARKER = "CCC_HYPER_V_RESULT_B64:";
export const OWNER_ID_PATTERN = /^[a-f0-9]{16}$/;
export const DEVICE_ID_PATTERN = /^(?!\.\.?$)[A-Za-z0-9._:-]{1,128}$/;
export const INCARNATION_ID_PATTERN = /^[a-f0-9]{32}$/;
export const VM_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SNAPSHOT_NAME_PATTERN = /^(?!\.\.?$)[A-Za-z0-9._-]{1,64}$/;

export function psQuote(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}

export function encodedPowerShell(script: string): string {
    return Buffer.from(script, "utf16le").toString("base64");
}

export function boundedInteger(value: number, minimum: number, maximum: number, label: string): number {
    if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error(`hyper-v-${label}-invalid`);
    return value;
}

export function assertIdentity(options: HyperVCommandOptions): void {
    if (!OWNER_ID_PATTERN.test(options.ownerId)) throw new Error("hyper-v-owner-id-invalid");
    if (!DEVICE_ID_PATTERN.test(options.deviceId)) throw new Error("hyper-v-device-id-invalid");
    if (!INCARNATION_ID_PATTERN.test(options.incarnationId)) throw new Error("hyper-v-incarnation-id-invalid");
    if (options.vmName !== hyperVVmName(options.ownerId, options.deviceId, options.incarnationId)) throw new Error("hyper-v-vm-name-not-owner-scoped");
    if (options.vmId && !VM_ID_PATTERN.test(options.vmId)) throw new Error("hyper-v-vm-id-invalid");
}

export function assertPlainPath(value: string, label: string): string {
    if (!value || value.includes("\0") || !isAbsolute(value)) throw new Error(`hyper-v-${label}-invalid`);
    return resolve(value);
}

export function assertPathInside(root: string, candidate: string, label: string): string {
    const resolvedRoot = assertPlainPath(root, `${label}-root`);
    const resolvedCandidate = assertPlainPath(candidate, label);
    const rel = relative(resolvedRoot, resolvedCandidate);
    if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        throw new Error(`hyper-v-${label}-outside-owner-root`);
    }
    return resolvedCandidate;
}

export function ownershipMarker(ownerId: string, deviceId: string, incarnationId: string): string {
    return `ccc-device-lab:${ownerId}:${deviceId}:${incarnationId}`;
}

export function jsonScript(lines: string[], initialStage?: string, deferHyperVImport = false): string {
    if (initialStage && !/^hyper-v-[a-z0-9-]{3,128}$/.test(initialStage)) {
        throw new Error("hyper-v-diagnostic-stage-invalid");
    }
    return [
        "$ErrorActionPreference = 'Stop'",
        "$ProgressPreference = 'SilentlyContinue'",
        ...(initialStage
            ? [
                `$env:CCC_HYPER_V_STAGE = ${psQuote(initialStage)}`,
                `[Console]::Out.WriteLine(${psQuote(`CCC_HYPER_V_STAGE:${initialStage}`)})`,
            ]
            : []),
        "$TrustedModuleRoot = Join-Path $PSHOME 'Modules'",
        "$env:PSModulePath = $TrustedModuleRoot",
        ...(!deferHyperVImport ? ["Import-Module Hyper-V -ErrorAction Stop"] : []),
        "function Assert-NoReparsePath([string]$Path) {",
        "  $FullPath = [IO.Path]::GetFullPath($Path)",
        "  $PathRoot = [IO.Path]::GetPathRoot($FullPath)",
        "  if (-not $PathRoot) { throw 'hyper-v-path-root-invalid' }",
        "  $Current = $PathRoot",
        "  $Remainder = $FullPath.Substring($PathRoot.Length)",
        "  foreach ($Segment in @($Remainder -split '[\\\\/]' | Where-Object { $_ })) {",
        "    $Current = Join-Path $Current $Segment",
        "    if (Test-Path -LiteralPath $Current) {",
        "      $Item = Get-Item -LiteralPath $Current -Force -ErrorAction Stop",
        "      if (($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'hyper-v-path-reparse-point-rejected' }",
        "    }",
        "  }",
        "}",
        ...lines,
    ].join("\n");
}

/** Otherwise names come and go in the code page of the system, and only ASCII is the same in UTF-8. */
const UTF8_OUTPUT = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)";
const UTF8_INPUT = "[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)";

export function command(executable: string, script: string, input?: string): HyperVProviderCommand {
    const encodedScript = input === undefined
        ? [UTF8_OUTPUT, script].join("\n")
        : [UTF8_OUTPUT, UTF8_INPUT, "$CccCommandInput = [Console]::In.ReadToEnd()", script].join("\n");
    const encoded = encodedPowerShell(encodedScript);
    if (encoded.length > 24000) {
        const program = input === undefined
            ? script
            : [
                `$CccCommandInputBase64 = ${psQuote(Buffer.from(input, "utf8").toString("base64"))}`,
                "$CccCommandInput = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($CccCommandInputBase64))",
                "$CccCommandInputBase64 = $null",
                script,
            ].join("\n");
        const loader = [
            UTF8_OUTPUT,
            "$ErrorActionPreference='Stop'",
            "$E=[Console]::In.ReadToEnd().Trim()",
            "if(!$E -or $E.Length -gt 16777216){throw 'hyper-v-powershell-program-invalid'}",
            "try{$D=[Convert]::FromBase64String($E)}catch{throw 'hyper-v-powershell-program-invalid'}",
            "if(!$D.Length -or $D.Length -gt 12582912){throw 'hyper-v-powershell-program-invalid'}",
            "$P=[Text.Encoding]::UTF8.GetString($D);$E=$null;$D=$null",
            "$env:CCC_HYPER_V_STAGE=$null",
            "try{$B=[ScriptBlock]::Create($P)}catch{throw 'hyper-v-powershell-parse-failed'}",
            "try{&$B}catch{$M=[string]$_.Exception.Message;if($M-match'^hyper-v-[a-z0-9-]{3,128}$'){throw $M};$S=$env:CCC_HYPER_V_STAGE;if($S-match'^hyper-v-[a-z0-9-]{3,128}$'){throw $S};throw 'hyper-v-powershell-execution-failed'}",
        ].join("\n");
        return {
            mode: "exec",
            provider: "hyper-v",
            executable,
            args: hiddenWindowsPowerShellArgs(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodedPowerShell(loader)]),
            input: Buffer.from(program, "utf8").toString("base64"),
        };
    }
    return {
        mode: "exec",
        provider: "hyper-v",
        executable,
        args: hiddenWindowsPowerShellArgs(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded]),
        ...(input !== undefined ? { input } : {}),
    };
}

export function isoWriterLines(fileSystems: 3 | 7 = 7): string[] {
    if (fileSystems !== 3 && fileSystems !== 7) throw new Error("hyper-v-provisioning-media-filesystems-invalid");
    const fileSystemSelection = fileSystems === 3
        ? ["    try { $Image.FileSystemsToCreate = 3 } catch { throw 'hyper-v-provisioning-media-filesystem-selection-failed' }"]
        : [
            "    try { $Image.FileSystemsToCreate = 7 } catch {",
            "      try { $Image.ChooseImageDefaultsForMediaType(1) } catch { throw 'hyper-v-provisioning-media-filesystem-selection-failed' }",
            "    }",
        ];
    return [
        "if (-not ('CccIsoStreamWriter' -as [type])) {",
        "  Add-Type -TypeDefinition @'",
        "using System;",
        "using System.IO;",
        "using System.Runtime.InteropServices;",
        "using System.Runtime.InteropServices.ComTypes;",
        "public static class CccIsoStreamWriter {",
        "  [DllImport(\"shlwapi.dll\", CharSet = CharSet.Unicode, PreserveSig = true)]",
        "  private static extern int SHCreateStreamOnFileEx(string path, uint mode, uint attributes, bool create, IStream template, out IStream stream);",
        "  public static void Write(object source, string destination, int blockSize, long totalBlocks) {",
        "    if (blockSize <= 0 || blockSize > 1048576) throw new ArgumentOutOfRangeException(\"blockSize\", \"hyper-v-provisioning-media-block-invalid\");",
        "    if (totalBlocks <= 0 || totalBlocks > (long.MaxValue / blockSize)) throw new ArgumentOutOfRangeException(\"totalBlocks\", \"hyper-v-provisioning-media-block-invalid\");",
        "    IStream input = source as IStream;",
        "    if (input == null) throw new InvalidCastException(\"hyper-v-provisioning-media-stream-invalid\");",
        "    long expectedBytes = checked((long)blockSize * totalBlocks);",
        "    IStream output = null;",
        "    IntPtr readPointer = IntPtr.Zero;",
        "    IntPtr writtenPointer = IntPtr.Zero;",
        "    try {",
        "      readPointer = Marshal.AllocHGlobal(sizeof(long));",
        "      writtenPointer = Marshal.AllocHGlobal(sizeof(long));",
        "      const uint STGM_WRITE_CREATE_EXCLUSIVE = 0x00001011;",
        "      const uint FILE_ATTRIBUTE_NORMAL = 0x00000080;",
        "      int result = SHCreateStreamOnFileEx(destination, STGM_WRITE_CREATE_EXCLUSIVE, FILE_ATTRIBUTE_NORMAL, true, null, out output);",
        "      if (result < 0 || output == null) throw new IOException(\"hyper-v-provisioning-media-output-open-failed\");",
        "      Marshal.WriteInt64(readPointer, 0);",
        "      Marshal.WriteInt64(writtenPointer, 0);",
        "      input.CopyTo(output, expectedBytes, readPointer, writtenPointer);",
        "      long readBytes = Marshal.ReadInt64(readPointer);",
        "      long writtenBytes = Marshal.ReadInt64(writtenPointer);",
        "      if (readBytes != expectedBytes || writtenBytes != expectedBytes) throw new EndOfStreamException(\"hyper-v-provisioning-media-copy-incomplete\");",
        "      output.Commit(0);",
        "    } finally {",
        "      if (output != null && Marshal.IsComObject(output)) { try { Marshal.FinalReleaseComObject(output); } catch {} }",
        "      if (readPointer != IntPtr.Zero) Marshal.FreeHGlobal(readPointer);",
        "      if (writtenPointer != IntPtr.Zero) Marshal.FreeHGlobal(writtenPointer);",
        "    }",
        "  }",
        "}",
        "'@ -Language CSharp -ErrorAction Stop",
        "}",
        "function Remove-CccIsoSourceRoot([string]$SourceRoot) {",
        "  Assert-NoReparsePath $SourceRoot",
        "  if (-not (Test-Path -LiteralPath $SourceRoot)) { return }",
        "  $SourceRootItem = Get-Item -LiteralPath $SourceRoot -Force -ErrorAction Stop",
        "  if (-not $SourceRootItem.PSIsContainer -or ($SourceRootItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'hyper-v-provisioning-media-source-directory-failed' }",
        "  $SourceChildren = @(Get-ChildItem -LiteralPath $SourceRoot -Force -ErrorAction Stop)",
        "  foreach ($SourceChild in $SourceChildren) {",
        "    if ($SourceChild.PSIsContainer -or ($SourceChild.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'hyper-v-provisioning-media-source-directory-failed' }",
        "  }",
        "  foreach ($SourceChild in $SourceChildren) {",
        "    $CurrentChild = Get-Item -LiteralPath $SourceChild.FullName -Force -ErrorAction Stop",
        "    if ($CurrentChild.PSIsContainer -or ($CurrentChild.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'hyper-v-provisioning-media-source-directory-failed' }",
        "    Remove-Item -LiteralPath $CurrentChild.FullName -Force -ErrorAction Stop",
        "  }",
        "  Remove-Item -LiteralPath $SourceRoot -Force -ErrorAction Stop",
        "}",
        "function Write-CccIso([Collections.IDictionary]$Files, [string]$IsoPath, [string]$VolumeName, [string]$SourceRoot) {",
        "  Assert-NoReparsePath $IsoPath",
        "  Assert-NoReparsePath $SourceRoot",
        "  if ($null -eq $Files -or $Files.Count -lt 1 -or $Files.Count -gt 8) { throw 'hyper-v-provisioning-media-source-entry-invalid' }",
        "  [Console]::Out.WriteLine('hyper-v-provisioning-media-volume-name-invalid')",
        "  $NormalizedVolumeName = ([string]$VolumeName).ToUpperInvariant()",
        "  if ($NormalizedVolumeName.Length -lt 1 -or $NormalizedVolumeName.Length -gt 15 -or $NormalizedVolumeName -notmatch '^[A-Z0-9_]+$') { throw 'hyper-v-provisioning-media-volume-name-invalid' }",
        "  if (Test-Path -LiteralPath $IsoPath) { Remove-Item -LiteralPath $IsoPath -Force -ErrorAction Stop }",
        "  try { Remove-CccIsoSourceRoot $SourceRoot } catch { throw 'hyper-v-provisioning-media-source-directory-failed' }",
        "  $Image = $null",
        "  $ImageRoot = $null",
        "  $ResultImage = $null",
        "  $ImageStream = $null",
        "  $CccIsoFailure = $null",
        "  try {",
        "    [Console]::Out.WriteLine('hyper-v-provisioning-media-source-directory-failed')",
        "    try {",
        "      New-Item -ItemType Directory -Path (Split-Path -Parent $SourceRoot) -Force -ErrorAction Stop | Out-Null",
        "      New-Item -ItemType Directory -Path $SourceRoot -ErrorAction Stop | Out-Null",
        "      $SourceAcl = Get-Acl -LiteralPath $SourceRoot -ErrorAction Stop",
        "      $SourceAcl.SetAccessRuleProtection($true, $false)",
        "      foreach ($Rule in @($SourceAcl.Access)) { [void]$SourceAcl.RemoveAccessRuleAll($Rule) }",
        "      $SourceIdentity = [Security.Principal.WindowsIdentity]::GetCurrent().User",
        "      $SourceRule = [Security.AccessControl.FileSystemAccessRule]::new($SourceIdentity, [Security.AccessControl.FileSystemRights]::FullControl, ([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit), [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)",
        "      $SourceAcl.SetAccessRule($SourceRule)",
        "      Set-Acl -LiteralPath $SourceRoot -AclObject $SourceAcl -ErrorAction Stop",
        "    } catch { throw 'hyper-v-provisioning-media-source-directory-failed' }",
        "    Assert-NoReparsePath $SourceRoot",
        "    [Console]::Out.WriteLine('hyper-v-provisioning-media-com-unavailable')",
        "    try { $Image = New-Object -ComObject IMAPI2FS.MsftFileSystemImage } catch { throw 'hyper-v-provisioning-media-com-unavailable' }",
        "    [Console]::Out.WriteLine('hyper-v-provisioning-media-filesystem-selection-failed')",
        ...fileSystemSelection,
        "    [Console]::Out.WriteLine('hyper-v-provisioning-media-volume-name-failed')",
        "    try { $Image.VolumeName = $NormalizedVolumeName } catch { throw 'hyper-v-provisioning-media-volume-name-failed' }",
        "    $ImageRoot = $Image.Root",
        "    $TotalSourceBytes = [long]0",
        "    foreach ($Entry in $Files.GetEnumerator()) {",
        "      $EntryName = [string]$Entry.Key",
        "      $EntryBytes = [byte[]]$Entry.Value",
        "      [Console]::Out.WriteLine('hyper-v-provisioning-media-source-entry-invalid')",
        "      if ($EntryName -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' -or $null -eq $EntryBytes -or $EntryBytes.Length -lt 1 -or $EntryBytes.Length -gt 1MB) { throw 'hyper-v-provisioning-media-source-entry-invalid' }",
        "      $TotalSourceBytes += $EntryBytes.Length",
        "      if ($TotalSourceBytes -gt 8MB) { throw 'hyper-v-provisioning-media-source-entry-invalid' }",
        "      $EntryPath = Join-Path $SourceRoot $EntryName",
        "      [Console]::Out.WriteLine('hyper-v-provisioning-media-source-file-failed')",
        "      try {",
        "        [IO.File]::WriteAllBytes($EntryPath, $EntryBytes)",
        "        $EntryItem = Get-Item -LiteralPath $EntryPath -Force -ErrorAction Stop",
        "      } catch { throw 'hyper-v-provisioning-media-source-file-failed' }",
        "      if ($EntryItem.Length -ne $EntryBytes.Length -or ($EntryItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'hyper-v-provisioning-media-source-file-invalid' }",
        "    }",
        "    Assert-NoReparsePath $SourceRoot",
        "    [Console]::Out.WriteLine('hyper-v-provisioning-media-add-tree-failed')",
        "    try { $ImageRoot.AddTree($SourceRoot, $false) } catch { throw 'hyper-v-provisioning-media-add-tree-failed' }",
        "    [Console]::Out.WriteLine('hyper-v-provisioning-media-result-image-failed')",
        "    try { $ResultImage = $Image.CreateResultImage() } catch { throw 'hyper-v-provisioning-media-result-image-failed' }",
        "    $ImageStream = $ResultImage.ImageStream",
        "    [Console]::Out.WriteLine('hyper-v-provisioning-media-output-open-failed')",
        "    [CccIsoStreamWriter]::Write($ImageStream, $IsoPath, [int]$ResultImage.BlockSize, [long]$ResultImage.TotalBlocks)",
        "  } catch {",
        "    if (Test-Path -LiteralPath $IsoPath) { Remove-Item -LiteralPath $IsoPath -Force -ErrorAction SilentlyContinue }",
        "    $Cause = $_.Exception",
        "    for ($Depth = 0; $Cause -and $Depth -lt 8; $Depth++) {",
        "      $CauseMessage = [string]$Cause.Message",
        "      if ($CauseMessage -match '\\b(hyper-v-provisioning-media-(?:block-invalid|stream-invalid|output-open-failed|copy-incomplete|com-unavailable|configure-failed|filesystem-selection-failed|volume-name-invalid|volume-name-failed|source-entry-invalid|source-directory-failed|source-file-invalid|source-file-failed|add-tree-failed|result-image-failed))\\b') { $CccIsoFailure = [string]$Matches[0]; break }",
        "      $Cause = $Cause.InnerException",
        "    }",
        "    if ($null -eq $CccIsoFailure) { $CccIsoFailure = 'hyper-v-provisioning-media-create-failed' }",
        "  } finally {",
        "    foreach ($ComObject in @($ImageStream, $ResultImage, $ImageRoot, $Image)) {",
        "      if ($null -ne $ComObject -and [Runtime.InteropServices.Marshal]::IsComObject($ComObject)) {",
        "        try { [Runtime.InteropServices.Marshal]::FinalReleaseComObject($ComObject) | Out-Null } catch {}",
        "      }",
        "    }",
        "    $ImageStream = $null; $ResultImage = $null; $ImageRoot = $null; $Image = $null",
        "    try { Remove-CccIsoSourceRoot $SourceRoot } catch {",
        "      [Console]::Out.WriteLine('hyper-v-provisioning-media-source-cleanup-failed')",
        "      if ($null -eq $CccIsoFailure) { $CccIsoFailure = 'hyper-v-provisioning-media-source-cleanup-failed' }",
        "    }",
        "  }",
        "  if ($null -ne $CccIsoFailure) { [Console]::Out.WriteLine($CccIsoFailure); throw $CccIsoFailure }",
        "  $IsoItem = Get-Item -LiteralPath $IsoPath -Force -ErrorAction Stop",
        "  if ($IsoItem.Length -le 0 -or $IsoItem.Length -gt 32MB -or ($IsoItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {",
        "    Remove-Item -LiteralPath $IsoPath -Force -ErrorAction SilentlyContinue",
        "    throw 'hyper-v-provisioning-media-invalid'",
        "  }",
        "}",
    ];
}

export function ownedVmPrelude(options: HyperVCommandOptions): string[] {
    assertIdentity(options);
    if (!options.vmId) throw new Error("hyper-v-vm-id-missing");
    const marker = ownershipMarker(options.ownerId, options.deviceId, options.incarnationId);
    return [
        `$ExpectedId = [Guid]${psQuote(options.vmId)}`,
        `$ExpectedName = ${psQuote(options.vmName)}`,
        `$ExpectedMarker = ${psQuote(marker)}`,
        "$Vm = Get-VM -Id $ExpectedId -ErrorAction Stop",
        "if ($Vm.Name -ne $ExpectedName -or [string]$Vm.Notes -cne $ExpectedMarker) { throw 'hyper-v-vm-ownership-mismatch' }",
    ];
}

export function assertLinuxGuestPath(value: string): string {
    if (!value || value.length > 4096 || !/^\/[A-Za-z0-9._/+~=-]*$/.test(value)) {
        throw new Error("hyper-v-linux-guest-path-invalid");
    }
    return value;
}

export function assertLinuxUsername(value: string): string {
    if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(value)) throw new Error("hyper-v-linux-guest-username-invalid");
    return value;
}

export function assertIpv4(value: string, label: string): string {
    const parts = value.split(".");
    if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) {
        throw new Error(`hyper-v-${label}-invalid`);
    }
    return value;
}

export function sshBaseArgs(options: HyperVLinuxSshOptions): string[] {
    const privateRoot = options.privateRoot || options.deviceRoot;
    const privateKeyPath = assertPathInside(privateRoot, options.sshPrivateKeyPath, "linux-ssh-private-key");
    const knownHostsPath = assertPathInside(privateRoot, options.knownHostsPath, "linux-ssh-known-hosts");
    const username = assertLinuxUsername(options.guestUsername);
    const address = assertIpv4(options.networkAddress, "linux-network-address");
    const hostKeyAlias = options.hostKeyAlias
        ? assertIpv4(options.hostKeyAlias, "linux-host-key-alias")
        : "";
    const strictHostKeyChecking = options.strictHostKeyChecking || "yes";
    if (strictHostKeyChecking !== "yes" && strictHostKeyChecking !== "accept-new") {
        throw new Error("hyper-v-linux-ssh-host-key-policy-invalid");
    }
    const timeoutSec = Math.min(30, Math.max(1, Math.ceil((options.timeoutMs || 30000) / 1000)));
    return [
        "-F", "NUL",
        ...(options.verboseHostKeyDiagnostics ? ["-v"] : []),
        "-i", privateKeyPath,
        "-o", "BatchMode=yes",
        "-o", "IdentitiesOnly=yes",
        "-o", `StrictHostKeyChecking=${strictHostKeyChecking}`,
        "-o", "HostKeyAlgorithms=ssh-ed25519",
        // ssh splits this value at spaces, even when it arrives as one argument.
        "-o", `UserKnownHostsFile="${knownHostsPath}"`,
        ...(hostKeyAlias ? [
            "-o", `HostKeyAlias=${hostKeyAlias}`,
            "-o", "CheckHostIP=no",
        ] : []),
        "-o", `ConnectTimeout=${timeoutSec}`,
        "-o", "ConnectionAttempts=1",
        `${username}@${address}`,
    ];
}

function hyperVNameSuffix(deviceId: string): string {
    return deviceId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "vm";
}

export function hyperVVmName(ownerId: string, deviceId: string, incarnationId: string): string {
    if (!OWNER_ID_PATTERN.test(ownerId)) throw new Error("hyper-v-owner-id-invalid");
    if (!DEVICE_ID_PATTERN.test(deviceId)) throw new Error("hyper-v-device-id-invalid");
    if (!INCARNATION_ID_PATTERN.test(incarnationId)) throw new Error("hyper-v-incarnation-id-invalid");
    return `ccc-${ownerId}-${hyperVNameSuffix(deviceId)}-${incarnationId}`;
}

// Linux allows 64 characters, and the VM name is longer than that.
export function hyperVGuestHostname(deviceId: string, incarnationId: string): string {
    return `ccc-${hyperVNameSuffix(deviceId)}-${incarnationId.slice(0, 12)}`;
}

// The host's own servers also answer in networks that block public DNS. The public ones
// stay as the last resort, for a computer that moves to another network.
export function hyperVGuestDnsServers(hostServers: readonly string[] = new Resolver().getServers()): string[] {
    const usable = hostServers.filter((server) => isIPv4(server) && !/^(?:0|127|169\.254|22[4-9]|2[3-5]\d)\./.test(server));
    return [...new Set([...usable.slice(0, 2), "1.1.1.1", "8.8.8.8"])];
}

export function hyperVSnapshotName(ownerId: string, snapshotName: string): string {
    if (!OWNER_ID_PATTERN.test(ownerId)) throw new Error("hyper-v-owner-id-invalid");
    if (!SNAPSHOT_NAME_PATTERN.test(snapshotName)) throw new Error("hyper-v-snapshot-name-invalid");
    return `ccc-${ownerId}-${snapshotName}`;
}
