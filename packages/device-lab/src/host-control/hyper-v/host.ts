import { HYPER_V_DEFAULT_SWITCH_ID, HYPER_V_DEFAULT_SWITCH_NAME } from "../../device-lab/domain/lifecycle/hyper-v-default-switch.js";
import {
    type HyperVProviderCommand,
    type HyperVRebootOptions,
} from "./contracts.js";
import {
    psQuote,
    encodedPowerShell,
    jsonScript,
    command,
    ownedVmPrelude,
} from "./core.js";

/**
 * Probe host readiness in the caller's inherited environment.
 *
 * The script keeps PSModulePath as inherited, because resetting it would break
 * Hyper-V module discovery when the broker falls back to pwsh. The qemu-img
 * trust check is the one place that must not depend on that environment: it
 * imports Microsoft.PowerShell.Security by manifest path under $PSHOME and
 * calls the cmdlet module-qualified, so a foreign module earlier on the path
 * cannot turn into a false "untrusted". The reported signature status is a
 * closed set of names; exception text never leaves the host.
 */
export function hyperVReadinessCommand(executable: string): HyperVProviderCommand {
    const script = [
        "$ModuleAvailable = [bool](Get-Module -ListAvailable -Name Hyper-V | Select-Object -First 1)",
        "$ComputerInfo = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue",
        "$OperatingSystem = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue",
        "$HypervisorPresent = [bool]$ComputerInfo.HypervisorPresent",
        "$Vmms = Get-Service -Name vmms -ErrorAction SilentlyContinue",
        "$VmmsRunning = [bool]($Vmms -and $Vmms.Status -eq 'Running')",
        "$HyperVAdministratorsMember = $false",
        "$ManagementAccess = $false",
        "$SessionRefreshRequired = $false",
        "$CurrentUserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
        "try { $HyperVAdministratorsMember = [bool]@(Get-LocalGroupMember -SID ([Security.Principal.SecurityIdentifier]'S-1-5-32-578') -ErrorAction Stop | Where-Object { $_.SID.Value -eq $CurrentUserSid }).Count } catch { $HyperVAdministratorsMember = $false }",
        "if ($ModuleAvailable -and $VmmsRunning) { try { @(Get-VM -ErrorAction Stop) | Out-Null; $ManagementAccess = $true } catch { $ManagementAccess = $false } }",
        "$SessionRefreshRequired = $HyperVAdministratorsMember -and -not $ManagementAccess",
        "$LocalAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)",
        "$QemuImg = if ($LocalAppData) { Join-Path $LocalAppData 'Android\\Sdk\\emulator\\qemu-img.exe' } else { $null }",
        // Same walk as Assert-NoReparsePath in acquisition, but it answers instead of throwing.
        "function Test-CccNoReparsePath([string]$Path) {",
        "  try {",
        "    $FullPath = [IO.Path]::GetFullPath($Path)",
        "    $PathRoot = [IO.Path]::GetPathRoot($FullPath)",
        "    if (-not $PathRoot) { return $false }",
        "    $Current = $PathRoot",
        "    foreach ($Segment in @($FullPath.Substring($PathRoot.Length) -split '[\\\\/]' | Where-Object { $_ })) {",
        "      $Current = Join-Path $Current $Segment",
        "      if (Test-Path -LiteralPath $Current) {",
        "        $Item = Get-Item -LiteralPath $Current -Force -ErrorAction Stop",
        "        if (($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }",
        "      }",
        "    }",
        "    return $true",
        "  } catch { return $false }",
        "}",
        "$QemuImgAvailable = $false",
        "if ($QemuImg -and (Test-CccNoReparsePath $QemuImg) -and (Test-Path -LiteralPath $QemuImg -PathType Leaf)) { try { $QemuItem = Get-Item -LiteralPath $QemuImg -Force -ErrorAction Stop; $QemuImgAvailable = -not $QemuItem.PSIsContainer -and ($QemuItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and [long]$QemuItem.Length -gt 0 } catch { $QemuImgAvailable = $false } }",
        "$QemuImgTrusted = $false",
        "$QemuImgSignatureStatus = $null",
        "$QemuSignatureStatusNames = @('NotSigned', 'HashMismatch', 'NotTrusted', 'UnknownError', 'NotSupportedFileFormat', 'Incompatible')",
        "if ($QemuImgAvailable) {",
        "  $QemuImgSignatureStatus = 'check-failed'",
        "  try {",
        "    $SecurityModuleManifest = Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1'",
        "    Microsoft.PowerShell.Core\\Import-Module -Name $SecurityModuleManifest -ErrorAction Stop",
        "    $QemuSignature = Microsoft.PowerShell.Security\\Get-AuthenticodeSignature -LiteralPath $QemuImg -ErrorAction Stop",
        "    $QemuSignatureStatusName = [string]$QemuSignature.Status",
        "    $QemuImgTrusted = [string]$QemuSignature.Status -eq 'Valid' -and $QemuSignature.SignerCertificate -and [string]$QemuSignature.SignerCertificate.Subject -match '(^|, )O=Google LLC(,|$)'",
        "    $QemuImgSignatureStatus = if ($QemuImgTrusted) { 'Valid' } elseif ($QemuSignatureStatusName -ceq 'Valid') { 'signer-mismatch' } elseif ($QemuSignatureStatusNames -ccontains $QemuSignatureStatusName) { $QemuSignatureStatusName } else { 'check-failed' }",
        "  } catch { $QemuImgTrusted = $false; $QemuImgSignatureStatus = 'check-failed' }",
        "}",
        "$LinuxImageMissing = @()",
        "if (-not $QemuImgAvailable) { $LinuxImageMissing += 'hyper-v-qemu-img-unavailable' } elseif (-not $QemuImgTrusted) { $LinuxImageMissing += 'hyper-v-qemu-img-untrusted' }",
        // A new Linux guest gets its first address there. Only what was really looked at counts as missing.
        `if ($ManagementAccess) { try { if (@(Get-VMSwitch -ErrorAction Stop | Where-Object { [string]$_.Id -eq '${HYPER_V_DEFAULT_SWITCH_ID}' -or [string]$_.Name -ceq '${HYPER_V_DEFAULT_SWITCH_NAME}' }).Count -eq 0) { $LinuxImageMissing += 'hyper-v-bootstrap-dhcp-switch-unavailable' } } catch { } }`,
        "$RebootPending = (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending') -or (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired')",
        "$Missing = @()",
        "if (-not $ModuleAvailable) { $Missing += 'hyper-v-powershell-module' }",
        "if (-not $HypervisorPresent) { $Missing += 'hypervisor' }",
        "if (-not $VmmsRunning) { $Missing += 'vmms-service' }",
        "if ($ModuleAvailable -and $VmmsRunning -and -not $ManagementAccess) { $Missing += 'hyper-v-management-permission' }",
        "$TotalMemoryMb = if ($ComputerInfo) { [Math]::Floor([double]$ComputerInfo.TotalPhysicalMemory / 1MB) } else { 0 }",
        "$FreeMemoryMb = if ($OperatingSystem) { [Math]::Floor([double]$OperatingSystem.FreePhysicalMemory / 1KB) } else { 0 }",
        "$LogicalProcessors = if ($ComputerInfo) { [int]$ComputerInfo.NumberOfLogicalProcessors } else { 0 }",
        "$Result = [ordered]@{ ok = $true; available = ($Missing.Count -eq 0); platform = 'win32'; moduleAvailable = $ModuleAvailable; hypervisorPresent = $HypervisorPresent; vmmsRunning = $VmmsRunning; rebootPending = [bool]$RebootPending; totalMemoryMb = [long]$TotalMemoryMb; freeMemoryMb = [long]$FreeMemoryMb; logicalProcessors = $LogicalProcessors; missing = $Missing; hyperVAdministratorsMember = [bool]$HyperVAdministratorsMember; managementAccess = [bool]$ManagementAccess; sessionRefreshRequired = [bool]$SessionRefreshRequired; qemuImgAvailable = [bool]$QemuImgAvailable; qemuImgTrusted = [bool]$QemuImgTrusted; qemuImgSignatureStatus = $QemuImgSignatureStatus; linuxImageMissing = $LinuxImageMissing }",
        "$Result | ConvertTo-Json -Compress -Depth 5",
    ].join("\n");
    return command(executable, script);
}

export function hyperVRebootCommand(options: HyperVRebootOptions): HyperVProviderCommand {
    return command(options.executable, jsonScript([
        ...ownedVmPrelude(options),
        `$StartIfStopped = ${options.startIfStopped === true || options.force === true ? "$true" : "$false"}`,
        "if ($Vm.State -eq 'Off') {",
        "  if (-not $StartIfStopped) { throw 'hyper-v-reboot-requires-running-vm' }",
        "  try { Start-VM -VM $Vm -ErrorAction Stop | Out-Null } catch { throw 'hyper-v-reboot-start-failed' }",
        "} elseif ($Vm.State -eq 'Running') {",
        // Restart-VM is always a hard restart, so without force the guest shuts down first.
        options.force
            ? "  try { Restart-VM -VM $Vm -Force -Confirm:$false -ErrorAction Stop | Out-Null } catch { throw 'hyper-v-reboot-command-failed' }"
            : "  try { Stop-VM -VM $Vm -Force -ErrorAction Stop | Out-Null; Start-VM -VM $Vm -ErrorAction Stop | Out-Null } catch { throw 'hyper-v-reboot-command-failed' }",
        "} else { throw ('hyper-v-reboot-invalid-state:' + [string]$Vm.State) }",
        "$Vm = Get-VM -Id $ExpectedId -ErrorAction Stop",
        "$Disk = @(Get-VMHardDiskDrive -VM $Vm -ErrorAction Stop | Select-Object -First 1)",
        "$Switch = @(Get-VMNetworkAdapter -VM $Vm -ErrorAction SilentlyContinue | Select-Object -First 1)",
        "$Result = [ordered]@{ ok = $true; vmId = [string]$Vm.Id; vmName = $Vm.Name; state = [string]$Vm.State; status = [string]$Vm.Status; uptimeMs = [long]$Vm.Uptime.TotalMilliseconds; diskPath = if ($Disk) { [string]$Disk.Path } else { $null }; switchName = if ($Switch) { [string]$Switch.SwitchName } else { $null } }",
        "$Result | ConvertTo-Json -Compress -Depth 6",
    ]));
}

/**
 * Enable the Hyper-V feature and grant Hyper-V Administrators membership.
 *
 * Host networking is deliberately not part of this command. It used to be:
 * the caller passed network options and this script ran a hand-written ensure
 * inside the same elevation, which made the host's adoption, repair and
 * rollback policy exist in a second place that could drift from the broker's.
 * The network is now reconciled through the typed library instead.
 */
export function hyperVSetupCommand(executable: string): HyperVProviderCommand {
    const trustedModulePrelude = [
        "$TrustedModuleRoot = Join-Path $PSHOME 'Modules'",
        "$env:PSModulePath = $TrustedModuleRoot",
        "$TrustedModulePrefix = $TrustedModuleRoot.TrimEnd('\\') + '\\'",
        "function Get-TrustedModuleManifest([string]$Name) {",
        "  $Candidates = @(Microsoft.PowerShell.Core\\Get-Module -ListAvailable -Name $Name | Where-Object { $_.Path -and $_.Path.StartsWith($TrustedModulePrefix, [StringComparison]::OrdinalIgnoreCase) } | Sort-Object Version -Descending)",
        "  if ($Candidates.Count -eq 0) { throw ('hyper-v-trusted-module-not-found:' + $Name) }",
        "  return [string]$Candidates[0].Path",
        "}",
        "$DismModule = Get-TrustedModuleManifest 'Dism'",
        "$LocalAccountsModule = Get-TrustedModuleManifest 'Microsoft.PowerShell.LocalAccounts'",
        "Microsoft.PowerShell.Core\\Import-Module -Name $DismModule -Force -ErrorAction Stop",
        "Microsoft.PowerShell.Core\\Import-Module -Name $LocalAccountsModule -Force -ErrorAction Stop",
    ];
    const innerScript = [
        "$ErrorActionPreference = 'Stop'",
        "$ProgressPreference = 'SilentlyContinue'",
        "$PipeName = '__CCC_HYPER_V_SETUP_PIPE_NAME__'",
        "$Envelope = $null",
        "$Watchdog = $null",
        "$WatchdogStartTicks = $null",
        "$ParentPid = [int]'__CCC_HYPER_V_SETUP_PARENT_PID__'",
        "$ParentStartTicks = [int64]'__CCC_HYPER_V_SETUP_PARENT_START_TICKS__'",
        "if ($PipeName -notmatch '^ccc-hyper-v-setup-[a-f0-9]{32}$') { throw 'hyper-v-setup-pipe-name-invalid' }",
        "$Pipe = [IO.Pipes.NamedPipeClientStream]::new('.', $PipeName, [IO.Pipes.PipeDirection]::InOut)",
        "$Pipe.Connect(5000)",
        "$Reader = [IO.StreamReader]::new($Pipe, [Text.UTF8Encoding]::new($false), $false, 4096, $true)",
        "$Writer = [IO.StreamWriter]::new($Pipe, [Text.UTF8Encoding]::new($false), 4096, $true)",
        "try {",
        "  $SelfStartTicks = (Get-Process -Id $PID -ErrorAction Stop).StartTime.ToUniversalTime().Ticks",
        "  $WatchdogSource = \"`$Deadline = (Get-Date).AddSeconds(780); while ((Get-Date) -lt `$Deadline) { Start-Sleep -Seconds 1; `$Parent = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue; if (-not `$Parent -or `$Parent.StartTime.ToUniversalTime().Ticks -ne $ParentStartTicks) { `$Target = Get-Process -Id $PID -ErrorAction SilentlyContinue; if (`$Target -and `$Target.StartTime.ToUniversalTime().Ticks -eq $SelfStartTicks) { Stop-Process -Id $PID -Force -ErrorAction SilentlyContinue }; exit } }; `$Target = Get-Process -Id $PID -ErrorAction SilentlyContinue; if (`$Target -and `$Target.StartTime.ToUniversalTime().Ticks -eq $SelfStartTicks) { Stop-Process -Id $PID -Force -ErrorAction SilentlyContinue }\"",
        "  $WatchdogEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($WatchdogSource))",
        "  $Watchdog = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',$WatchdogEncoded) -WindowStyle Hidden -PassThru -ErrorAction Stop",
        "  $WatchdogStartTicks = $Watchdog.StartTime.ToUniversalTime().Ticks",
        ...trustedModulePrelude.map((line) => `  ${line}`),
        "  $FeatureName = 'Microsoft-Hyper-V-All'",
        "  $FeatureInfo = Get-CimInstance -ClassName Win32_OptionalFeature -Filter \"Name='$FeatureName'\" -ErrorAction Stop",
        "  $BeforeState = if ($FeatureInfo -and [int]$FeatureInfo.InstallState -eq 1) { 'Enabled' } else { 'Disabled' }",
        "  $SetupUserSid = '__CCC_HYPER_V_SETUP_USER_SID__'",
        "  try { $SetupUserIdentifier = [Security.Principal.SecurityIdentifier]::new($SetupUserSid); $SetupUserAccount = $SetupUserIdentifier.Translate([Security.Principal.NTAccount]).Value } catch { throw 'hyper-v-setup-user-sid-invalid' }",
        "  $HyperVGroupSid = [Security.Principal.SecurityIdentifier]'S-1-5-32-578'",
        "  $WasMember = [bool]@(Microsoft.PowerShell.LocalAccounts\\Get-LocalGroupMember -SID $HyperVGroupSid -ErrorAction SilentlyContinue | Where-Object { $_.SID.Value -eq $SetupUserSid }).Count",
        // Nothing on the host changes until the parent has checked which process answered.
        "  if ($null -eq $Reader.ReadLine()) { throw 'hyper-v-setup-parent-unavailable' }",
        "  if ($BeforeState -ne 'Enabled') { Dism\\Enable-WindowsOptionalFeature -Online -FeatureName $FeatureName -All -NoRestart -ErrorAction Stop | Out-Null }",
        "  $ExistingMember = @(Microsoft.PowerShell.LocalAccounts\\Get-LocalGroupMember -SID $HyperVGroupSid -ErrorAction Stop | Where-Object { $_.SID.Value -eq $SetupUserSid })",
        "  if ($ExistingMember.Count -eq 0) { Microsoft.PowerShell.LocalAccounts\\Add-LocalGroupMember -SID $HyperVGroupSid -Member $SetupUserAccount -ErrorAction Stop }",
        "  $AfterState = 'Enabled'",
        "  $AdministratorsMember = [bool]@(Microsoft.PowerShell.LocalAccounts\\Get-LocalGroupMember -SID $HyperVGroupSid -ErrorAction Stop | Where-Object { $_.SID.Value -eq $SetupUserSid }).Count",
        "  $Pending = (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending') -or (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired')",
        "  $Observation = [ordered]@{ ok = ($AfterState -eq 'Enabled' -and $AdministratorsMember); featureName = $FeatureName; beforeState = $BeforeState; afterState = $AfterState; changed = ($BeforeState -ne $AfterState); rebootRequired = [bool]$Pending; hyperVAdministratorsMember = [bool]$AdministratorsMember; membershipChanged = [bool](-not $WasMember -and $AdministratorsMember) }",
        "  $Envelope = [ordered]@{ ok = $true; observation = $Observation }",
        "} catch {",
        "  $Candidate = [string]$_.Exception.Message",
        "  $ErrorCode = if ($Candidate -match '^hyper-v-[a-z0-9-]+$') { $Candidate } else { 'hyper-v-setup-elevated-operation-failed' }",
        "  $Envelope = [ordered]@{ ok = $false; error = $ErrorCode }",
        "} finally {",
        "  try {",
        "    $Writer.Write(($Envelope | ConvertTo-Json -Compress -Depth 8))",
        "    $Writer.Flush()",
        "    $Reader.Dispose()",
        "    $Writer.Dispose()",
        "    $Pipe.Dispose()",
        "  } catch {}",
        "  if ($Watchdog -and $WatchdogStartTicks) { $ObservedWatchdog = Get-Process -Id $Watchdog.Id -ErrorAction SilentlyContinue; if ($ObservedWatchdog -and $ObservedWatchdog.StartTime.ToUniversalTime().Ticks -eq $WatchdogStartTicks) { Stop-Process -Id $Watchdog.Id -Force -ErrorAction SilentlyContinue } }",
        "}",
        "if (-not $Envelope.ok) { exit 1 }",
    ].join("\n");
    const innerEncoded = encodedPowerShell(innerScript);
    const outerScript = [
        "$ErrorActionPreference = 'Stop'",
        "$ProgressPreference = 'SilentlyContinue'",
        `$Executable = ${psQuote(executable)}`,
        `$InnerEncoded = ${psQuote(innerEncoded)}`,
        "$IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
        "$SetupUserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
        "$HyperVGroupSid = [Security.Principal.SecurityIdentifier]'S-1-5-32-578'",
        "$TokenHasHyperVGroup = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole($HyperVGroupSid)",
        "$PipeName = 'ccc-hyper-v-setup-' + [Guid]::NewGuid().ToString('N')",
        "Add-Type -TypeDefinition @'",
        "using System;",
        "using System.Runtime.InteropServices;",
        "public static class CccHyperVSetupPipeNative {",
        "  [DllImport(\"kernel32.dll\", SetLastError = true)]",
        "  [return: MarshalAs(UnmanagedType.Bool)]",
        "  public static extern bool GetNamedPipeClientProcessId(IntPtr pipe, out uint clientProcessId);",
        "}",
        "'@",
        "$PipeSecurity = [IO.Pipes.PipeSecurity]::new()",
        "$ElevatedAdministratorsSid = [Security.Principal.SecurityIdentifier]'S-1-5-32-544'",
        "$PipeRule = [IO.Pipes.PipeAccessRule]::new($ElevatedAdministratorsSid, [IO.Pipes.PipeAccessRights]::ReadWrite, [Security.AccessControl.AccessControlType]::Allow)",
        "$PipeSecurity.SetAccessRule($PipeRule)",
        "$Pipe = [IO.Pipes.NamedPipeServerStream]::new($PipeName, [IO.Pipes.PipeDirection]::InOut, 1, [IO.Pipes.PipeTransmissionMode]::Byte, [IO.Pipes.PipeOptions]::Asynchronous, 4096, 4096, $PipeSecurity)",
        "$Wait = $null",
        "$Child = $null",
        "$ChildStartTicks = $null",
        "$OperationCompleted = $false",
        "$EnvelopeJson = $null",
        "$ParentStartTicks = (Get-Process -Id $PID -ErrorAction Stop).StartTime.ToUniversalTime().Ticks",
        "$InnerSource = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($InnerEncoded))",
        "$InnerSource = $InnerSource.Replace('__CCC_HYPER_V_SETUP_PIPE_NAME__', $PipeName).Replace('__CCC_HYPER_V_SETUP_USER_SID__', $SetupUserSid).Replace('__CCC_HYPER_V_SETUP_PARENT_PID__', [string]$PID).Replace('__CCC_HYPER_V_SETUP_PARENT_START_TICKS__', [string]$ParentStartTicks)",
        "$InnerEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($InnerSource))",
        "$InnerSource = $null",
        "try {",
        "  $Wait = $Pipe.BeginWaitForConnection($null, $null)",
        "  if ($IsAdmin) {",
        "    $Child = Start-Process -FilePath $Executable -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',$InnerEncoded) -WindowStyle Hidden -PassThru -ErrorAction Stop",
        "  } else {",
        "    try { $Child = Start-Process -FilePath $Executable -Verb RunAs -ArgumentList @('-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',$InnerEncoded) -WindowStyle Hidden -PassThru -ErrorAction Stop } catch { throw 'hyper-v-setup-elevation-failed' }",
        "  }",
        "  $ChildStartTicks = $Child.StartTime.ToUniversalTime().Ticks",
        "  if (-not $Wait.AsyncWaitHandle.WaitOne(30000)) { try { if ($Child -and -not $Child.HasExited) { $Child.Kill() } } catch {}; throw 'hyper-v-setup-pipe-handshake-timeout' }",
        "  $Pipe.EndWaitForConnection($Wait)",
        "  [uint32]$ClientProcessId = 0",
        "  if (-not [CccHyperVSetupPipeNative]::GetNamedPipeClientProcessId($Pipe.SafePipeHandle.DangerousGetHandle(), [ref]$ClientProcessId) -or $ClientProcessId -ne [uint32]$Child.Id) { throw 'hyper-v-setup-pipe-client-mismatch' }",
        "  $Writer = [IO.StreamWriter]::new($Pipe, [Text.UTF8Encoding]::new($false), 4096, $true)",
        "  $Writer.WriteLine('continue')",
        "  $Writer.Flush()",
        "  $Writer.Dispose()",
        "  $Reader = [IO.StreamReader]::new($Pipe, [Text.UTF8Encoding]::new($false), $false, 4096, $true)",
        "  $EnvelopeJson = $Reader.ReadToEnd()",
        "  $Reader.Dispose()",
        "  if (-not $EnvelopeJson -or $EnvelopeJson.Length -gt 65536) { throw 'hyper-v-setup-result-invalid' }",
        "  $Envelope = $EnvelopeJson | ConvertFrom-Json -ErrorAction Stop",
        "  if (-not $Envelope.ok) { $ChildError = [string]$Envelope.error; if ($ChildError -notmatch '^hyper-v-[a-z0-9-]+$') { $ChildError = 'hyper-v-setup-elevated-operation-failed' }; throw $ChildError }",
        "  if (-not $Child.WaitForExit(10000) -or $Child.ExitCode -ne 0) { throw 'hyper-v-setup-enable-failed' }",
        "  $Observation = $Envelope.observation",
        "  $ManagementAccess = $IsAdmin -or $TokenHasHyperVGroup",
        "  $SessionRefreshRequired = [bool]$Observation.hyperVAdministratorsMember -and -not $ManagementAccess",
        "  $Result = [ordered]@{ ok = [bool]$Observation.ok; featureName = [string]$Observation.featureName; beforeState = [string]$Observation.beforeState; afterState = [string]$Observation.afterState; changed = [bool]$Observation.changed; elevated = $IsAdmin; rebootRequired = [bool]$Observation.rebootRequired; hyperVAdministratorsMember = [bool]$Observation.hyperVAdministratorsMember; membershipChanged = [bool]$Observation.membershipChanged; managementAccess = [bool]$ManagementAccess; sessionRefreshRequired = [bool]$SessionRefreshRequired }",
        "  $OperationCompleted = $true",
        "  $Result | ConvertTo-Json -Compress -Depth 5",
        "} finally {",
        "  if ($Wait) { $Wait.AsyncWaitHandle.Dispose() }",
        "  if ($Pipe) { $Pipe.Dispose() }",
        "  if (-not $OperationCompleted -and $Child -and $ChildStartTicks) { $ObservedChild = Get-Process -Id $Child.Id -ErrorAction SilentlyContinue; if ($ObservedChild -and $ObservedChild.StartTime.ToUniversalTime().Ticks -eq $ChildStartTicks) { Stop-Process -Id $Child.Id -Force -ErrorAction SilentlyContinue } }",
        "  if (-not $OperationCompleted -and $Child) { try { if (-not $Child.WaitForExit(5000)) { throw 'hyper-v-setup-elevated-child-termination-unconfirmed' } } catch { if ([string]$_.Exception.Message -eq 'hyper-v-setup-elevated-child-termination-unconfirmed') { throw } } }",
        "}",
    ].join("\n");
    return command(executable, outerScript);
}
