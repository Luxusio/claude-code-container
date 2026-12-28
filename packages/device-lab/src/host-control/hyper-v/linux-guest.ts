import { randomUUID } from "crypto";
import { resolve } from "path";

import {
    type HyperVProviderCommand,
    type HyperVLinuxSeedOptions,
    type HyperVLinuxSshOptions,
    type HyperVBootstrapNetworkCleanupOptions,
    type HyperVBootstrapNetworkOptions,
    type HyperVLinuxNetworkFinalizeOptions,
} from "./contracts.js";
import {
    psQuote,
    boundedInteger,
    assertIdentity,
    assertPlainPath,
    assertPathInside,
    jsonScript,
    command,
    isoWriterLines,
    ownedVmPrelude,
    assertLinuxGuestPath,
    assertLinuxUsername,
    assertIpv4,
    sshBaseArgs,
    hyperVGuestDnsServers,
    hyperVGuestHostname,
} from "./core.js";
import { hyperVPowerShellFileCommand } from "./powershell-assets.js";
import { hyperVOwnedVmContractV1 } from "./powershell-contracts.js";

export function hyperVLinuxSeedCommand(options: HyperVLinuxSeedOptions): HyperVProviderCommand {
    assertIdentity(options);
    if (!options.vmId) throw new Error("hyper-v-vm-id-missing");
    if (!options.diskPath) throw new Error("hyper-v-disk-path-missing");
    const deviceRoot = assertPlainPath(options.deviceRoot, "device-root");
    const privateRoot = assertPlainPath(options.privateRoot, "private-root");
    const diskPath = assertPathInside(deviceRoot, options.diskPath, "linux-disk-path");
    const seedDiskPath = assertPathInside(deviceRoot, options.seedDiskPath, "linux-seed-disk");
    if (!/\.iso$/i.test(seedDiskPath)) throw new Error("hyper-v-linux-seed-media-format-invalid");
    const privateKeyPath = assertPathInside(privateRoot, options.sshPrivateKeyPath, "linux-ssh-private-key");
    const publicKeyPath = assertPathInside(privateRoot, options.sshPublicKeyPath, "linux-ssh-public-key");
    const hostPrivateKeyPath = assertPathInside(privateRoot, options.sshHostPrivateKeyPath, "linux-ssh-host-private-key");
    const hostPublicKeyPath = assertPathInside(privateRoot, options.sshHostPublicKeyPath, "linux-ssh-host-public-key");
    const knownHostsPath = assertPathInside(privateRoot, options.knownHostsPath, "linux-ssh-known-hosts");
    const mediaSourceRoot = assertPathInside(
        privateRoot,
        resolve(privateRoot, "media-staging", `${randomUUID()}.source`),
        "linux-seed-source-root",
    );
    const username = assertLinuxUsername(options.guestUsername);
    const address = assertIpv4(options.networkAddress, "linux-network-address");
    assertIpv4(options.networkGateway, "linux-network-gateway");
    boundedInteger(options.networkPrefixLength, 16, 30, "linux-network-prefix-length");
    const macAddress = String(options.macAddress || "").toLowerCase();
    if (!/^02(?::[0-9a-f]{2}){5}$/.test(macAddress)) throw new Error("hyper-v-mac-address-invalid");
    const bootstrapMacAddress = `06${macAddress.slice(2)}`;
    const hostname = hyperVGuestHostname(options.deviceId, options.incarnationId);
    const metadata = `instance-id: ${options.ownerId}-${options.deviceId}\nlocal-hostname: ${hostname}\n`;
    return command(options.executable, jsonScript([
        "function Set-CccProvisionStage([string]$Stage) {",
        "  $script:CccProvisionStage = $Stage",
        "  [Console]::Out.WriteLine(('CCC_HYPER_V_STAGE:hyper-v-linux-seed-' + $Stage + '-command-failed'))",
        "}",
        "Set-CccProvisionStage 'path-validation'",
        "try {",
        `$ExpectedId = [Guid]${psQuote(options.vmId)}`,
        `$ExpectedName = ${psQuote(options.vmName)}`,
        `$DeviceRoot = ${psQuote(deviceRoot)}`,
        `$DiskPath = ${psQuote(diskPath)}`,
        `$SeedDisk = ${psQuote(seedDiskPath)}`,
        `$PrivateKey = ${psQuote(privateKeyPath)}`,
        `$PublicKey = ${psQuote(publicKeyPath)}`,
        `$HostPrivateKey = ${psQuote(hostPrivateKeyPath)}`,
        `$HostPublicKey = ${psQuote(hostPublicKeyPath)}`,
        `$KnownHosts = ${psQuote(knownHostsPath)}`,
        `$BootstrapMac = ${psQuote(bootstrapMacAddress)}`,
        `$MediaSourceRoot = ${psQuote(mediaSourceRoot)}`,
        `$MetadataBase64 = ${psQuote(Buffer.from(metadata, "utf8").toString("base64"))}`,
        `$GuestUsername = ${psQuote(username)}`,
        "Assert-NoReparsePath $DeviceRoot",
        "Assert-NoReparsePath $SeedDisk",
        "Assert-NoReparsePath $PrivateKey",
        "Assert-NoReparsePath $PublicKey",
        "Assert-NoReparsePath $HostPrivateKey",
        "Assert-NoReparsePath $HostPublicKey",
        "Assert-NoReparsePath $KnownHosts",
        "Assert-NoReparsePath $MediaSourceRoot",
        "New-Item -ItemType Directory -Path (Split-Path -Parent $SeedDisk) -Force | Out-Null",
        "New-Item -ItemType Directory -Path (Split-Path -Parent $PrivateKey) -Force | Out-Null",
        "function New-CccSshKey([string]$Executable, [string]$Comment, [string]$Path) {",
        "  if ($Comment -notmatch '^ccc-device-lab(?:-host)?-[a-f0-9-]{36}$' -or $Path.Contains('\"')) { throw 'hyper-v-linux-ssh-keygen-arguments-invalid' }",
        "  $StartInfo = [Diagnostics.ProcessStartInfo]::new()",
        "  $StartInfo.FileName = $Executable",
        "  $StartInfo.UseShellExecute = $false",
        "  $StartInfo.CreateNoWindow = $true",
        "  $StartInfo.Arguments = '-q -t ed25519 -N \"\" -C \"' + $Comment + '\" -f \"' + $Path + '\"'",
        "  $KeygenProcess = [Diagnostics.Process]::Start($StartInfo)",
        "  if (-not $KeygenProcess) { throw 'hyper-v-linux-ssh-keygen-start-failed' }",
        "  try { $KeygenProcess.WaitForExit(); return [int]$KeygenProcess.ExitCode } finally { $KeygenProcess.Dispose() }",
        "}",
        "if (-not (Test-Path -LiteralPath $PrivateKey -PathType Leaf) -or -not (Test-Path -LiteralPath $PublicKey -PathType Leaf)) {",
        "  Set-CccProvisionStage 'user-keygen'",
        "  Remove-Item -LiteralPath $PrivateKey,$PublicKey -Force -ErrorAction SilentlyContinue",
        "  $SshKeygen = Get-Command ssh-keygen.exe -ErrorAction SilentlyContinue",
        "  if (-not $SshKeygen) { $SshKeygen = Get-Command ssh-keygen -ErrorAction SilentlyContinue }",
        "  if (-not $SshKeygen) { throw 'hyper-v-linux-ssh-keygen-unavailable' }",
        "  if ((New-CccSshKey $SshKeygen.Source ('ccc-device-lab-' + $ExpectedId) $PrivateKey) -ne 0) { throw 'hyper-v-linux-ssh-keygen-failed' }",
        "}",
        "if (-not (Test-Path -LiteralPath $HostPrivateKey -PathType Leaf) -or -not (Test-Path -LiteralPath $HostPublicKey -PathType Leaf)) {",
        "  Set-CccProvisionStage 'host-keygen'",
        "  Remove-Item -LiteralPath $HostPrivateKey,$HostPublicKey -Force -ErrorAction SilentlyContinue",
        "  $SshKeygen = Get-Command ssh-keygen.exe -ErrorAction SilentlyContinue",
        "  if (-not $SshKeygen) { $SshKeygen = Get-Command ssh-keygen -ErrorAction SilentlyContinue }",
        "  if (-not $SshKeygen) { throw 'hyper-v-linux-ssh-keygen-unavailable' }",
        "  if ((New-CccSshKey $SshKeygen.Source ('ccc-device-lab-host-' + $ExpectedId) $HostPrivateKey) -ne 0) { throw 'hyper-v-linux-ssh-host-keygen-failed' }",
        "}",
        "Set-CccProvisionStage 'known-hosts'",
        "$PublicKeyText = (Get-Content -LiteralPath $PublicKey -Raw -ErrorAction Stop).Trim()",
        "if ($PublicKeyText -notmatch '^ssh-ed25519 [A-Za-z0-9+/=]+(?: .*)?$') { throw 'hyper-v-linux-ssh-public-key-invalid' }",
        "$HostPrivateKeyText = ((Get-Content -LiteralPath $HostPrivateKey -Raw -ErrorAction Stop).TrimEnd() -replace '\\r\\n?', \"`n\")",
        "$HostPublicKeyText = (Get-Content -LiteralPath $HostPublicKey -Raw -ErrorAction Stop).Trim()",
        "if ($HostPublicKeyText -notmatch '^ssh-ed25519 ([A-Za-z0-9+/=]+)(?: .*)?$') { throw 'hyper-v-linux-ssh-host-public-key-invalid' }",
        "$HostFingerprint = 'SHA256:' + [Convert]::ToBase64String(([Security.Cryptography.SHA256]::Create()).ComputeHash([Convert]::FromBase64String($Matches[1]))).TrimEnd('=')",
        "$HostPrivateKeyBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($HostPrivateKeyText + [char]10))",
        "$HostPublicKeyBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($HostPublicKeyText + [char]10))",
        "Set-Content -LiteralPath $KnownHosts -Value (" + psQuote(address) + " + ' ' + $HostPublicKeyText) -Encoding ASCII -Force",
        "Set-CccProvisionStage 'bootstrap-network'",
        "$NetworkConfig = @('version: 2', 'ethernets:', '  bootstrap0:', '    match:', (\"      macaddress: '\" + $BootstrapMac + \"'\"), '    set-name: bootstrap0', '    dhcp4: true', '    dhcp6: false', '') -join [Environment]::NewLine",
        "$NetworkBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($NetworkConfig))",
        "$UserConfig = [ordered]@{",
        `  hostname = ${psQuote(hostname)}`,
        "  manage_etc_hosts = $true",
        "  ssh_pwauth = $false",
        "  disable_root = $true",
        "  ssh_deletekeys = $false",
        "  ssh_genkeytypes = @()",
        "  write_files = @(",
        "    [ordered]@{ path = '/etc/ssh/ssh_host_ed25519_key'; owner = 'root:root'; permissions = '0600'; encoding = 'b64'; content = $HostPrivateKeyBase64 },",
        "    [ordered]@{ path = '/etc/ssh/ssh_host_ed25519_key.pub'; owner = 'root:root'; permissions = '0644'; encoding = 'b64'; content = $HostPublicKeyBase64 }",
        "  )",
        "  package_update = $false",
        "  users = @('default', [ordered]@{ name = $GuestUsername; groups = @('adm', 'sudo'); sudo = 'ALL=(ALL) NOPASSWD:ALL'; shell = '/bin/bash'; lock_passwd = $true; ssh_authorized_keys = @($PublicKeyText) })",
        "  runcmd = @('systemctl enable ssh', '/usr/sbin/sshd -t && systemctl restart ssh')",
        "}",
        "$UserData = '#cloud-config' + [Environment]::NewLine + ($UserConfig | ConvertTo-Json -Compress -Depth 8)",
        "$UserDataBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($UserData))",
        "  Set-CccProvisionStage 'media-build'",
        "  $IsoFiles = [ordered]@{",
        "    'meta-data' = [Convert]::FromBase64String($MetadataBase64)",
        "    'network-config' = [Convert]::FromBase64String($NetworkBase64)",
        "    'user-data' = [Convert]::FromBase64String($UserDataBase64)",
        "  }",
        // NoCloud scans labeled ISO9660/vfat media. Exclude UDF so Linux
        // identifies this hybrid image as the required ISO9660 datasource.
        ...isoWriterLines(3),
        "  Write-CccIso $IsoFiles $SeedDisk 'cidata' $MediaSourceRoot",
        "  $IsoFiles = $null",
        "$Result = [ordered]@{ ok = $true; vmId = [string]$ExpectedId; vmName = $ExpectedName; seedDiskPath = $SeedDisk; sshPrivateKeyPath = $PrivateKey; sshPublicKeyPath = $PublicKey; sshHostPublicKeyPath = $HostPublicKey; sshHostKeyFingerprint = $HostFingerprint; knownHostsPath = $KnownHosts; guestUsername = $GuestUsername; networkAddress = " + psQuote(address) + " }",
        "$Result | ConvertTo-Json -Compress -Depth 5",
        "} catch {",
        "  $CccFailure = [string]$_.Exception.Message",
        "  if ($CccFailure -match '^hyper-v-[a-z0-9-]{3,128}$') { throw $CccFailure }",
        "  throw ('hyper-v-linux-seed-' + $CccProvisionStage + '-command-failed')",
        "}",
    ]));
}

export function hyperVLinuxSshReadyCommand(options: HyperVLinuxSshOptions): HyperVProviderCommand {
    return {
        mode: "exec",
        provider: "hyper-v-ssh",
        executable: options.executable,
        args: [...sshBaseArgs(options), "printf 'ccc-hyper-v-linux-ready\\n'"],
    };
}

// Ubuntu's cloud image has no graphical session. The first verified device_start
// provisions it automatically; subsequent starts and reboots use the ready probe.
export function hyperVLinuxGuiPrepareCommand(options: HyperVLinuxSshOptions): HyperVProviderCommand {
    assertLinuxUsername(options.guestUsername);
    const guiUsername = "ccc-desktop";
    const guestCommand = [
        "set -euo pipefail",
        `if systemctl is-active --quiet lightdm && pgrep -x Xorg >/dev/null && pgrep -u ${guiUsername} -x xfce4-session >/dev/null && command -v xdotool >/dev/null; then printf 'CCC_HYPER_V_GUI_READY\\n'; exit 0; fi`,
        "stage=privilege",
        "trap 'printf \"hyper-v-linux-gui-%s-failed\\n\" \"$stage\" >&2' ERR",
        "sudo -n true",
        "stage=apt-update",
        "sudo -n timeout --signal=TERM --kill-after=10s 120s env DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=25 -o Acquire::https::Timeout=25 update -qq >/dev/null",
        "stage=apt-install",
        "sudo -n timeout --signal=TERM --kill-after=10s 720s env DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=60 -o Acquire::Retries=2 -o Acquire::http::Timeout=25 -o Acquire::https::Timeout=25 install -y -qq --no-install-recommends xorg xserver-xorg-video-fbdev lightdm lightdm-gtk-greeter xfce4 xfce4-terminal dbus-x11 xdotool >/dev/null",
        "stage=configure",
        `getent passwd ${guiUsername} >/dev/null || sudo -n useradd -m -s /bin/bash -U ${guiUsername}`,
        `if id -nG ${guiUsername} | tr ' ' '\\n' | grep -Eq '^(sudo|admin|wheel)$'; then false; fi`,
        "getent group autologin >/dev/null || sudo -n groupadd -r autologin",
        `sudo -n usermod -aG autologin ${guiUsername}`,
        "sudo -n install -d -m 755 /etc/lightdm/lightdm.conf.d",
        `printf '[Seat:*]\\nautologin-user=${guiUsername}\\nautologin-user-timeout=0\\nuser-session=xfce\\n' | sudo -n tee /etc/lightdm/lightdm.conf.d/90-ccc-device-lab.conf >/dev/null`,
        "sudo -n systemctl set-default graphical.target",
        "sudo -n systemctl enable lightdm",
        "stage=start",
        "sudo -n timeout --signal=TERM --kill-after=10s 30s systemctl restart lightdm",
        "stage=ready",
        `for attempt in $(seq 1 60); do if systemctl is-active --quiet lightdm && pgrep -x Xorg >/dev/null && pgrep -u ${guiUsername} -x xfce4-session >/dev/null && command -v xdotool >/dev/null; then printf 'CCC_HYPER_V_GUI_READY\\n'; exit 0; fi; sleep 1; done`,
        "printf 'hyper-v-linux-gui-ready-failed\\n' >&2",
        "exit 1",
    ].join("\n");
    return hyperVLinuxSshExecCommand({ ...options, guestCommand });
}

export function hyperVLinuxGuiReadyCommand(options: HyperVLinuxSshOptions): HyperVProviderCommand {
    assertLinuxUsername(options.guestUsername);
    const guiUsername = "ccc-desktop";
    const guestCommand = [
        `if systemctl is-active --quiet lightdm && pgrep -x Xorg >/dev/null && pgrep -u ${guiUsername} -x xfce4-session >/dev/null && command -v xdotool >/dev/null; then`,
        "  printf 'CCC_HYPER_V_GUI_READY\\n'",
        "else",
        "  printf 'hyper-v-linux-gui-ready-failed\\n' >&2",
        "  exit 1",
        "fi",
    ].join("\n");
    return hyperVLinuxSshExecCommand({ ...options, guestCommand });
}

export function hyperVBootstrapNetworkCommand(options: HyperVBootstrapNetworkOptions): HyperVProviderCommand {
    return hyperVPowerShellFileCommand(
        options.executable,
        "linux-bootstrap-network",
        hyperVOwnedVmContractV1(options),
    );
}

export function hyperVLinuxNetworkFinalizeCommand(options: HyperVLinuxNetworkFinalizeOptions): HyperVProviderCommand {
    const macAddress = String(options.managedMacAddress || "").toLowerCase();
    if (!/^02(?::[0-9a-f]{2}){5}$/.test(macAddress)) throw new Error("hyper-v-mac-address-invalid");
    const address = assertIpv4(options.managedNetworkAddress, "linux-managed-network-address");
    const gateway = assertIpv4(options.networkGateway, "linux-network-gateway");
    const prefixLength = boundedInteger(options.networkPrefixLength, 8, 30, "linux-network-prefix");
    const dnsServers = (options.dnsServers || hyperVGuestDnsServers()).map((candidate) => assertIpv4(candidate, "linux-dns-address"));
    const network = [
        "network:",
        "  version: 2",
        "  ethernets:",
        "    ccc0:",
        "      match:",
        `        macaddress: '${macAddress}'`,
        "      set-name: ccc0",
        `      addresses: [${address}/${prefixLength}]`,
        `      routes: [{ to: default, via: ${gateway} }]`,
        `      nameservers: { addresses: [${dnsServers.join(", ")}] }`,
        "",
    ].join("\n");
    const encoded = Buffer.from(network, "utf8").toString("base64");
    const guestCommand = [
        `printf %s ${encoded} | base64 -d | sudo tee /etc/netplan/99-ccc-static.yaml >/dev/null`,
        "sudo chmod 600 /etc/netplan/99-ccc-static.yaml",
        "sudo netplan generate",
        "sudo sync",
        "nohup sudo sh -c 'sleep 1; netplan apply; systemctl restart ssh' >/tmp/ccc-netplan.log 2>&1 &",
    ].join(" && ");
    return hyperVLinuxSshExecCommand({ ...options, guestCommand });
}

export function hyperVBootstrapNetworkCleanupCommand(options: HyperVBootstrapNetworkCleanupOptions): HyperVProviderCommand {
    const managedMacAddress = String(options.managedMacAddress || "").toUpperCase();
    if (!/^02(?::[0-9A-F]{2}){5}$/.test(managedMacAddress)) throw new Error("hyper-v-mac-address-invalid");
    const bootstrapMacHex = `06${managedMacAddress.slice(2)}`.replaceAll(":", "");
    return command(options.executable, jsonScript([
        ...ownedVmPrelude(options),
        `$ExpectedBootstrapMac = ${psQuote(bootstrapMacHex)}`,
        "$BootstrapAdapters = @(Get-VMNetworkAdapter -VM $Vm -ErrorAction Stop | Where-Object { ([string]$_.MacAddress).ToUpperInvariant() -eq $ExpectedBootstrapMac })",
        "if ($BootstrapAdapters.Count -gt 1) { throw 'hyper-v-bootstrap-network-adapter-ambiguous' }",
        "$Removed = $false",
        "if ($BootstrapAdapters.Count -eq 1) {",
        "  if ([string]$BootstrapAdapters[0].SwitchName -ne 'Default Switch' -or [string]$BootstrapAdapters[0].Name -cne 'CCC Bootstrap DHCP') { throw 'hyper-v-bootstrap-network-adapter-identity-mismatch' }",
        "  Remove-VMNetworkAdapter -VMNetworkAdapter $BootstrapAdapters[0] -Confirm:$false -ErrorAction Stop",
        "  $Removed = $true",
        "}",
        "$RemainingBootstrapAdapters = @(Get-VMNetworkAdapter -All -ErrorAction Stop | Where-Object { ([string]$_.MacAddress).ToUpperInvariant() -eq $ExpectedBootstrapMac })",
        "if ($RemainingBootstrapAdapters.Count -ne 0) { throw 'hyper-v-bootstrap-network-containment-failed' }",
        "$Result = [ordered]@{ ok = $true; removed = $Removed; alreadyMissing = (-not $Removed) }",
        "$Result | ConvertTo-Json -Compress -Depth 4",
    ]));
}

export function hyperVLinuxSshExecCommand(options: HyperVLinuxSshOptions & { guestCommand: string }): HyperVProviderCommand {
    if (!options.guestCommand || options.guestCommand.length > 16384 || options.guestCommand.includes("\0")) throw new Error("hyper-v-linux-guest-command-invalid");
    const encoded = Buffer.from(options.guestCommand, "utf8").toString("base64");
    // As an argument, not as the input of bash: a command that reads its input would eat the rest.
    return {
        mode: "exec",
        provider: "hyper-v-ssh",
        executable: options.executable,
        args: [...sshBaseArgs(options), `bash -c "$(printf %s ${encoded} | base64 -d)" </dev/null`],
    };
}

export function hyperVLinuxGuiTypeGuestCommand(text: string): string {
    if (!text || text.length > 2048 || text.includes("\0")) throw new Error("hyper-v-console-text-invalid");
    const encoded = Buffer.from(text, "utf8").toString("base64");
    return [
        "set -euo pipefail",
        "command -v xdotool >/dev/null || { printf 'hyper-v-linux-gui-input-unavailable\\n' >&2; exit 1; }",
        `printf %s ${encoded} | base64 -d | sudo -n -u ccc-desktop env DISPLAY=:0 XAUTHORITY=/home/ccc-desktop/.Xauthority xdotool type --clearmodifiers --delay 10 --file -`,
    ].join("\n");
}

// Hyper-V's synthetic mouse wheel (SetScrollPosition) reports success but does not reach an
// X11 session in the Linux guest. The broker positions the pointer through the console first,
// so this only presses the X11 wheel buttons (4 = up, 5 = down) where the pointer already is.
export function hyperVLinuxGuiScrollGuestCommand(direction: "up" | "down", amount: number): string {
    if (direction !== "up" && direction !== "down") throw new Error("hyper-v-console-scroll-direction-invalid");
    if (!Number.isInteger(amount) || amount < 1 || amount > 10) throw new Error("hyper-v-console-scroll-amount-invalid");
    return [
        "set -euo pipefail",
        "command -v xdotool >/dev/null || { printf 'hyper-v-linux-gui-input-unavailable\\n' >&2; exit 1; }",
        `sudo -n -u ccc-desktop env DISPLAY=:0 XAUTHORITY=/home/ccc-desktop/.Xauthority xdotool click --repeat ${amount} --delay 40 ${direction === "up" ? 4 : 5}`,
    ].join("\n");
}

export function hyperVLinuxScpUploadCommand(options: HyperVLinuxSshOptions & { localPath: string; remotePath: string }): HyperVProviderCommand {
    const localPath = assertPlainPath(options.localPath, "linux-upload-source");
    const remotePath = assertLinuxGuestPath(options.remotePath);
    const sshArgs = sshBaseArgs(options);
    const target = sshArgs.pop();
    return { mode: "exec", provider: "hyper-v-scp", executable: options.executable, args: [...sshArgs, localPath, `${target}:${remotePath}`] };
}

export function hyperVLinuxScpDownloadCommand(options: HyperVLinuxSshOptions & { remotePath: string; localPath: string }): HyperVProviderCommand {
    const remotePath = assertLinuxGuestPath(options.remotePath);
    const localPath = assertPlainPath(options.localPath, "linux-download-target");
    const sshArgs = sshBaseArgs(options);
    const target = sshArgs.pop();
    return { mode: "exec", provider: "hyper-v-scp", executable: options.executable, args: [...sshArgs, `${target}:${remotePath}`, localPath] };
}
