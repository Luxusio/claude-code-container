import {
    type HyperVProviderCommand,
    type HyperVCommandOptions,
    type HyperVStartOptions,
} from "./contracts.js";
import {
    psQuote,
    boundedInteger,
    assertIdentity,
    assertPlainPath,
    ownershipMarker,
    jsonScript,
    command,
    ownedVmPrelude,
} from "./core.js";

export function hyperVStatusCommand(options: HyperVCommandOptions): HyperVProviderCommand {
    return command(options.executable, jsonScript([
        ...ownedVmPrelude(options),
        "$Disk = Get-VMHardDiskDrive -VM $Vm -ErrorAction SilentlyContinue | Select-Object -First 1",
        "$DiskPathValue = if ($Disk) { [string]$Disk.Path } else { $null }",
        "if ($DiskPathValue) { try { $DiskChainVhd = Get-VHD -Path $DiskPathValue -ErrorAction Stop; while ($DiskChainVhd -and $DiskChainVhd.ParentPath) { $DiskPathValue = [string]$DiskChainVhd.ParentPath; $DiskChainVhd = Get-VHD -Path $DiskPathValue -ErrorAction Stop } } catch { } }",
        "$Snapshots = @(Get-VMSnapshot -VM $Vm -ErrorAction SilentlyContinue | Where-Object { $_.Name -like ('ccc-' + $ExpectedMarker.Split(':')[1] + '-*') } | ForEach-Object { [ordered]@{ snapshotId = [string]$_.Id; snapshotName = [string]$_.Name; snapshotType = [string]$_.SnapshotType } })",
        "$Result = [ordered]@{ ok = $true; vmId = [string]$Vm.Id; vmName = $Vm.Name; state = [string]$Vm.State; status = [string]$Vm.Status; uptimeMs = [Math]::Floor($Vm.Uptime.TotalMilliseconds); diskPath = $DiskPathValue; checkpointPolicy = [string]$Vm.CheckpointType; snapshots = $Snapshots }",
        "$Result | ConvertTo-Json -Compress -Depth 5",
    ]));
}

export function hyperVStartCommand(options: HyperVStartOptions): HyperVProviderCommand {
    const memoryMb = boundedInteger(options.memoryMb, 1024, 131072, "memory-mb");
    const cpus = boundedInteger(options.cpus, 1, 64, "cpus");
    return command(options.executable, jsonScript([
        ...ownedVmPrelude(options),
        "if ($Vm.State -ne 'Running') {",
        "  $ComputerInfo = Get-CimInstance Win32_ComputerSystem -ErrorAction Stop",
        "  $OperatingSystem = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop",
        "  $TotalMemoryMb = [Math]::Floor([double]$ComputerInfo.TotalPhysicalMemory / 1MB)",
        "  $FreeMemoryMb = [Math]::Floor([double]$OperatingSystem.FreePhysicalMemory / 1KB)",
        "  $MemoryReserveMb = [Math]::Max(2048, [Math]::Floor($TotalMemoryMb * 0.10))",
        `  if (${memoryMb} -gt ($FreeMemoryMb - $MemoryReserveMb)) { throw 'hyper-v-host-memory-capacity-exceeded' }`,
        `  if (${cpus} -gt ([int]$ComputerInfo.NumberOfLogicalProcessors * 2)) { throw 'hyper-v-host-cpu-capacity-exceeded' }`,
        "  Start-VM -VM $Vm -ErrorAction Stop | Out-Null",
        "}",
        "$Vm = Get-VM -Id $ExpectedId -ErrorAction Stop",
        "$Result = [ordered]@{ ok = $true; vmId = [string]$Vm.Id; vmName = $Vm.Name; state = [string]$Vm.State; status = [string]$Vm.Status }",
        "$Result | ConvertTo-Json -Compress -Depth 5",
    ]));
}

export function hyperVStopCommand(options: HyperVCommandOptions, force = false): HyperVProviderCommand {
    return command(options.executable, jsonScript([
        ...ownedVmPrelude(options),
        `if ($Vm.State -ne 'Off') { Stop-VM -VM $Vm ${force ? "-TurnOff " : ""}-Force -ErrorAction Stop | Out-Null }`,
        "$Vm = Get-VM -Id $ExpectedId -ErrorAction Stop",
        "$Result = [ordered]@{ ok = $true; vmId = [string]$Vm.Id; vmName = $Vm.Name; state = [string]$Vm.State; status = [string]$Vm.Status }",
        "$Result | ConvertTo-Json -Compress -Depth 5",
    ]));
}

export function hyperVDeleteCommand(options: HyperVCommandOptions): HyperVProviderCommand {
    assertIdentity(options);
    if (!options.vmId) throw new Error("hyper-v-vm-id-missing");
    if (!options.diskPath) throw new Error("hyper-v-disk-path-missing");
    const diskPath = assertPlainPath(options.diskPath, "disk-path");
    const auxiliaryDiskPaths = (options.auxiliaryDiskPaths || []).map((candidate) => assertPlainPath(candidate, "auxiliary-disk-path"));
    const auxiliaryMediaPaths = (options.auxiliaryMediaPaths || []).map((candidate) => assertPlainPath(candidate, "auxiliary-media-path"));
    if (new Set([diskPath, ...auxiliaryDiskPaths].map((candidate) => candidate.toLowerCase())).size !== auxiliaryDiskPaths.length + 1) {
        throw new Error("hyper-v-disk-path-duplicate");
    }
    if (new Set(auxiliaryMediaPaths.map((candidate) => candidate.toLowerCase())).size !== auxiliaryMediaPaths.length
        || auxiliaryMediaPaths.some((candidate) => [diskPath, ...auxiliaryDiskPaths].some((disk) => disk.toLowerCase() === candidate.toLowerCase()))) {
        throw new Error("hyper-v-media-path-duplicate");
    }
    const marker = ownershipMarker(options.ownerId, options.deviceId, options.incarnationId);
    return command(options.executable, jsonScript([
        `$ExpectedId = [Guid]${psQuote(options.vmId)}`,
        `$ExpectedName = ${psQuote(options.vmName)}`,
        `$ExpectedMarker = ${psQuote(marker)}`,
        `$ExpectedDisk = ${psQuote(diskPath)}`,
        `$ExpectedDisks = @(${[diskPath, ...auxiliaryDiskPaths].map(psQuote).join(", ")})`,
        `$ExpectedMedia = @(${auxiliaryMediaPaths.map(psQuote).join(", ")})`,
        "$OwnedDiskDir = [IO.Path]::GetFullPath((Split-Path -Parent $ExpectedDisk))",
        "if (-not $OwnedDiskDir.EndsWith([IO.Path]::DirectorySeparatorChar)) { $OwnedDiskDir += [IO.Path]::DirectorySeparatorChar }",
        "$Vm = Get-VM -Id $ExpectedId -ErrorAction SilentlyContinue",
        "if (-not $Vm) {",
        "  if (Get-VM -Name $ExpectedName -ErrorAction SilentlyContinue) { throw 'hyper-v-vm-identity-conflict' }",
        "  foreach ($OwnedPath in @($ExpectedDisks) + @($ExpectedMedia)) { Assert-NoReparsePath $OwnedPath; if (Test-Path -LiteralPath $OwnedPath) { Remove-Item -LiteralPath $OwnedPath -Force -ErrorAction Stop } }",
        "  $Result = [ordered]@{ ok = $true; vmId = [string]$ExpectedId; vmName = $ExpectedName; deleted = $true; alreadyMissing = $true; diskPath = $ExpectedDisk }",
        "  $Result | ConvertTo-Json -Compress -Depth 5",
        "  exit 0",
        "}",
        "if ($Vm.Name -ne $ExpectedName -or [string]$Vm.Notes -cne $ExpectedMarker) { throw 'hyper-v-vm-ownership-mismatch' }",
        "$Attached = @(Get-VMHardDiskDrive -VM $Vm -ErrorAction SilentlyContinue | ForEach-Object { [IO.Path]::GetFullPath([string]$_.Path) })",
        "$ExpectedDiskPaths = @($ExpectedDisks | ForEach-Object { [IO.Path]::GetFullPath([string]$_) })",
        "if (@($Attached | Where-Object { $ExpectedDiskPaths -notcontains $_ -and -not $_.StartsWith($OwnedDiskDir, [StringComparison]::OrdinalIgnoreCase) }).Count -ne 0) { throw 'hyper-v-vm-disk-ownership-mismatch' }",
        "$AttachedMedia = @(Get-VMDvdDrive -VM $Vm -ErrorAction SilentlyContinue | Where-Object { $_.Path } | ForEach-Object { [IO.Path]::GetFullPath([string]$_.Path) })",
        "$ExpectedMediaPaths = @($ExpectedMedia | ForEach-Object { [IO.Path]::GetFullPath([string]$_) })",
        "if (@($AttachedMedia | Where-Object { $ExpectedMediaPaths -notcontains $_ }).Count -ne 0) { throw 'hyper-v-vm-media-ownership-mismatch' }",
        "$StopAttempts = 0",
        "while ($Vm -and $Vm.State -ne 'Off') {",
        "  if ($StopAttempts -ge 20) { throw 'hyper-v-vm-delete-stop-timeout' }",
        "  $StopAttempts++",
        "  try { Stop-VM -VM $Vm -TurnOff -Force -ErrorAction Stop | Out-Null } catch { }",
        "  Start-Sleep -Milliseconds 500",
        "  $Vm = Get-VM -Id $ExpectedId -ErrorAction SilentlyContinue",
        "}",
        "if ($Vm) {",
        "  $RemoveAttempts = 0",
        "  while ($true) {",
        "    $RemoveAttempts++",
        "    try { Remove-VM -VM $Vm -Force -ErrorAction Stop; break }",
        "    catch { if ($RemoveAttempts -ge 10) { throw }; Start-Sleep -Milliseconds 500; $Vm = Get-VM -Id $ExpectedId -ErrorAction SilentlyContinue; if (-not $Vm) { break } }",
        "  }",
        "}",
        "function Remove-OwnedItemWithRetry([string]$Path) {",
        "  Assert-NoReparsePath $Path",
        "  for ($ItemAttempts = 1; $ItemAttempts -le 10; $ItemAttempts++) {",
        "    if (-not (Test-Path -LiteralPath $Path)) { return }",
        "    try { Remove-Item -LiteralPath $Path -Force -ErrorAction Stop; return }",
        "    catch { if ($ItemAttempts -ge 10) { throw }; Start-Sleep -Milliseconds 500 }",
        "  }",
        "}",
        "foreach ($OwnedPath in @($ExpectedDisks) + @($ExpectedMedia)) { Remove-OwnedItemWithRetry $OwnedPath }",
        "if (Test-Path -LiteralPath $OwnedDiskDir) { foreach ($Diff in @(Get-ChildItem -LiteralPath $OwnedDiskDir -Filter *.avhdx -File -ErrorAction SilentlyContinue)) { Remove-OwnedItemWithRetry $Diff.FullName } }",
        "$Result = [ordered]@{ ok = $true; vmId = [string]$ExpectedId; vmName = $ExpectedName; deleted = $true; diskPath = $ExpectedDisk }",
        "$Result | ConvertTo-Json -Compress -Depth 5",
    ]));
}
