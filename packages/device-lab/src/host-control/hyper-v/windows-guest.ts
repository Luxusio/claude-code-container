import { randomUUID } from "crypto";
import { resolve } from "path";

import {
    type HyperVProviderCommand,
    type HyperVGuestProvisionOptions,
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
    ownershipMarker,
    hyperVGuestDnsServers,
} from "./core.js";

// Fixed name of the first-logon program carried as its own file on the CCC_UNATTEND ISO.
export const HYPER_V_FIRST_LOGON_SCRIPT_NAME = "ccc-first-logon.ps1";

// `FirstLogonCommands/SynchronousCommand/CommandLine` is limited to 1024 characters by the unattend
// schema. Embedding the first-logon program as a UTF-16LE `-EncodedCommand` payload produced a
// multi-kilobyte value, so Windows Setup rejected the whole answer file in the oobeSystem pass.
// The bounded launcher below resolves the exact CCC_UNATTEND volume by label (never a drive letter),
// then runs the program stored beside the answer file. It carries no credential material and fails
// closed when the labeled media is missing or ambiguous.
export const HYPER_V_FIRST_LOGON_LAUNCHER = "powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "
    + "\"$ErrorActionPreference='Stop';"
    + "$m=@(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=5' | Where-Object { $_.VolumeName -eq 'CCC_UNATTEND' });"
    + "if ($m.Count -ne 1) { exit 3 };"
    + `$s=[string]$m[0].DeviceID + '\\${HYPER_V_FIRST_LOGON_SCRIPT_NAME}';`
    + "if (-not (Test-Path -LiteralPath $s -PathType Leaf)) { exit 4 };"
    + "& $s\"";

// Schema maximum for a single FirstLogonCommands CommandLine value, after XML decoding.
export const HYPER_V_FIRST_LOGON_COMMAND_LINE_LIMIT = 1024;

// Device Lab owns the secret-bearing credential and OOBE ISO. VM mutations are performed
// afterward by the typed Hyper-V library, which rechecks the exact owner identity.
export function hyperVGuestProvisionMediaCommand(options: HyperVGuestProvisionOptions): HyperVProviderCommand {
    assertIdentity(options);
    if (!options.vmId) throw new Error("hyper-v-vm-id-missing");
    if (!options.diskPath) throw new Error("hyper-v-disk-path-missing");
    if (!/^[A-Za-z][A-Za-z0-9._-]{2,19}$/.test(options.guestUsername)) throw new Error("hyper-v-guest-username-invalid");
    if (options.guestPassword.length < 20 || options.guestPassword.length > 128 || options.guestPassword.includes("\0")) throw new Error("hyper-v-guest-password-invalid");
    const diskPath = assertPathInside(options.deviceRoot, options.diskPath, "guest-disk-path");
    const privateRoot = assertPlainPath(options.privateRoot || options.deviceRoot, "guest-private-root");
    const credentialPath = assertPathInside(privateRoot, options.credentialPath, "guest-credential-path");
    const provisioningMediaPath = assertPathInside(options.deviceRoot, options.provisioningMediaPath, "guest-provisioning-media-path");
    const mediaSourceRoot = assertPathInside(
        privateRoot,
        resolve(privateRoot, "media-staging", `${randomUUID()}.source`),
        "guest-provisioning-source-root",
    );
    if (!/\.iso$/i.test(provisioningMediaPath)) throw new Error("hyper-v-guest-provisioning-media-format-invalid");
    const input = JSON.stringify({ username: options.guestUsername, password: options.guestPassword });
    const networkAddress = options.networkAddress ? String(options.networkAddress) : "";
    const networkGateway = options.networkGateway ? String(options.networkGateway) : "";
    if ((networkAddress && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(networkAddress)) || (networkGateway && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(networkGateway))) throw new Error("hyper-v-guest-network-address-invalid");
    if (Boolean(networkAddress) !== Boolean(networkGateway)) throw new Error("hyper-v-guest-network-incomplete");
    const networkPrefixLength = networkAddress ? boundedInteger(Number(options.networkPrefixLength), 16, 30, "guest-network-prefix-length") : 0;
    const firstLogonScript = [
        "$ErrorActionPreference = 'SilentlyContinue'",
        ...(networkAddress ? [
            `$NetworkAddress = ${psQuote(networkAddress)}`,
            `$NetworkGateway = ${psQuote(networkGateway)}`,
            `$NetworkPrefixLength = ${networkPrefixLength}`,
            "$NetworkAdapter = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' -and $_.HardwareInterface } | Sort-Object ifIndex | Select-Object -First 1",
            "if ($NetworkAdapter) {",
            "  Get-NetIPAddress -InterfaceIndex $NetworkAdapter.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Remove-NetIPAddress -Confirm:$false -ErrorAction SilentlyContinue",
            "  New-NetIPAddress -InterfaceIndex $NetworkAdapter.ifIndex -IPAddress $NetworkAddress -PrefixLength $NetworkPrefixLength -DefaultGateway $NetworkGateway -ErrorAction SilentlyContinue | Out-Null",
            `  Set-DnsClientServerAddress -InterfaceIndex $NetworkAdapter.ifIndex -ServerAddresses @(${hyperVGuestDnsServers().map((server) => psQuote(server)).join(",")}) -ErrorAction SilentlyContinue`,
            "}",
        ] : []),
        "Remove-Item -LiteralPath 'C:\\Windows\\Panther\\unattend.xml' -Force -ErrorAction SilentlyContinue",
        "Remove-Item -LiteralPath 'C:\\Windows\\Panther\\Unattend\\unattend.xml' -Force -ErrorAction SilentlyContinue",
        "$Winlogon = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon'",
        "foreach ($Name in @('DefaultPassword','DefaultUserName','AutoAdminLogon','AutoLogonCount')) { Remove-ItemProperty -LiteralPath $Winlogon -Name $Name -Force -ErrorAction SilentlyContinue }",
        // The completion marker, and it must stay the LAST statement. Readiness cannot infer that
        // this program ran from the absence of the secrets: with LogonCount 1, Windows itself
        // decrements AutoLogonCount to zero and drops DefaultPassword/AutoAdminLogon during the
        // autologon, possibly before FirstLogonCommands fires at all, and Setup redacts its own
        // cached answer file. All three absence signals are therefore reachable without us; Windows
        // cannot produce this key. Every statement above runs under SilentlyContinue and cannot
        // throw, so reaching this line means they were all ATTEMPTED — not that they succeeded. A
        // Remove-ItemProperty blocked by an ACL is silent and the marker is still written. What
        // covers that is the second gate in lifecycle.ts, which re-observes the credential material
        // independently. The marker's job is narrower and is the case this commit exists for: our
        // program never ran at all, and Windows cleared the secrets by itself.
        //
        // The value is this incarnation's ownership marker, not a constant 1. A constant is
        // satisfied by any stale copy of itself, and there is a supported way to produce one:
        // `device_create --source-image` accepts a user-supplied VHDX, and nothing in
        // the image preparation checks for generalization. A base image captured from an
        // already-provisioned guest would carry a constant marker into every device made from it,
        // and each one would pass this gate without running anything. Keying it to the incarnation
        // makes a stale value unsatisfiable rather than indistinguishable.
        //
        // No -Force on the New-Item: on the registry provider -Force deletes an existing key and
        // its subkeys rather than opening it, and `ccc` under HKLM\SOFTWARE is unnamespaced and
        // case-insensitive, so a third party's CCC key would be recursively destroyed. Without it
        // the existing-key case is a non-terminating error the preference already swallows, and
        // New-ItemProperty -Force below does the real work either way.
        //
        // Both sides are native 64-bit (OOBE powershell.exe from System32, and a 64-bit PowerShell
        // Direct host), so no WOW6432Node redirection splits the writer from the reader. If that
        // ever changed the two would read different views and the gate would never open — wrong,
        // but fail-closed.
        // CCC keeps using the first password, and Windows would let it expire after 42 days.
        "Set-LocalUser -Name $env:USERNAME -PasswordNeverExpires $true -ErrorAction SilentlyContinue",
        "New-Item -Path 'HKLM:\\SOFTWARE\\ccc' -ErrorAction SilentlyContinue | Out-Null",
        `New-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\ccc' -Name 'FirstLogonCompleted' -Value ${psQuote(ownershipMarker(options.ownerId, options.deviceId, options.incarnationId))} -PropertyType String -Force -ErrorAction SilentlyContinue | Out-Null`,
        // Deliberately no `Remove-Item $PSCommandPath`: this program lives on read-only ISO media,
        // so the self-delete could never succeed and only read as a cleanup that was not happening.
        // The host removes the media when the provisioning step detaches it, after the gate below passes.
    ].join("\r\n");
    if (HYPER_V_FIRST_LOGON_LAUNCHER.length > HYPER_V_FIRST_LOGON_COMMAND_LINE_LIMIT) throw new Error("hyper-v-guest-first-logon-launcher-too-long");
    // Delivered as its own ISO file instead of an inline encoded command line: the program is ASCII
    // only (validated IPv4 literals and fixed cmdlet text), so UTF-8 bytes are read identically by
    // Windows PowerShell 5.1 without a byte-order mark.
    const firstLogonScriptBase64 = Buffer.from(firstLogonScript, "utf8").toString("base64");
    const script = jsonScript([
        "function Set-CccProvisionStage([string]$Stage) {",
        "  $script:CccProvisionStage = $Stage",
        "  [Console]::Out.WriteLine(('CCC_HYPER_V_STAGE:hyper-v-guest-provision-' + $Stage + '-command-failed'))",
        "}",
        "Set-CccProvisionStage 'input-validation'",
        "try {",
        `$DiskPath = ${psQuote(diskPath)}`,
        `$CredentialPath = ${psQuote(credentialPath)}`,
        `$ProvisioningMedia = ${psQuote(provisioningMediaPath)}`,
        `$MediaSourceRoot = ${psQuote(mediaSourceRoot)}`,
        `$ExpectedUsername = ${psQuote(options.guestUsername)}`,
        `$FirstLogonLauncher = ${psQuote(HYPER_V_FIRST_LOGON_LAUNCHER)}`,
        `$FirstLogonScriptBase64 = ${psQuote(firstLogonScriptBase64)}`,
        "Set-CccProvisionStage 'input-validation'",
        "Assert-NoReparsePath $MediaSourceRoot",
        "$RawInput = $CccCommandInput",
        "$Provisioning = $RawInput | ConvertFrom-Json -ErrorAction Stop",
        "if ([string]$Provisioning.username -ne $ExpectedUsername) { throw 'hyper-v-guest-provision-username-mismatch' }",
        "$PlainPassword = [string]$Provisioning.password",
        "if ($PlainPassword.Length -lt 20 -or $PlainPassword.Length -gt 128) { throw 'hyper-v-guest-provision-password-invalid' }",
        "Set-CccProvisionStage 'credential'",
        "$CredentialDirectory = Split-Path -Parent $CredentialPath",
        "New-Item -ItemType Directory -Path $CredentialDirectory -Force | Out-Null",
        "$SecurePassword = ConvertTo-SecureString -String $PlainPassword -AsPlainText -Force",
        "$Credential = [System.Management.Automation.PSCredential]::new($ExpectedUsername, $SecurePassword)",
        "$Credential | Export-Clixml -LiteralPath $CredentialPath -Force",
        "try {",
        "  Set-CccProvisionStage 'media-content'",
        "  $PasswordXml = [Security.SecurityElement]::Escape($PlainPassword)",
        "  $UsernameXml = [Security.SecurityElement]::Escape($ExpectedUsername)",
        "  $LauncherXml = [Security.SecurityElement]::Escape($FirstLogonLauncher)",
        // The CCC account is created in the oobeSystem pass (NOT specialize): the Microsoft Windows
        // Server evaluation VHD is specialized (its specialize pass already ran during image build),
        // so a specialize-pass account creation never executes and the guest stalls at OOBE. Creating
        // the local account in oobeSystem works for BOTH the specialized evaluation VHD and generalized
        // source VHDX. Outer and nested elements follow the Shell-Setup schema order.
        "  $Unattend = @\"",
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>",
        "<unattend xmlns=\"urn:schemas-microsoft-com:unattend\">",
        "  <settings pass=\"oobeSystem\">",
        "    <component name=\"Microsoft-Windows-International-Core\" processorArchitecture=\"amd64\" publicKeyToken=\"31bf3856ad364e35\" language=\"neutral\" versionScope=\"nonSxS\"><InputLocale>0409:00000409</InputLocale><SystemLocale>en-US</SystemLocale><UILanguage>en-US</UILanguage><UserLocale>en-US</UserLocale></component>",
        "    <component name=\"Microsoft-Windows-Shell-Setup\" processorArchitecture=\"amd64\" publicKeyToken=\"31bf3856ad364e35\" language=\"neutral\" versionScope=\"nonSxS\" xmlns:wcm=\"http://schemas.microsoft.com/WMIConfig/2002/State\">",
        "      <AutoLogon><Password><Value>$PasswordXml</Value><PlainText>true</PlainText></Password><Enabled>true</Enabled><LogonCount>1</LogonCount><Username>$UsernameXml</Username></AutoLogon>",
        "      <FirstLogonCommands><SynchronousCommand wcm:action=\"add\"><CommandLine>$LauncherXml</CommandLine><Description>Remove CCC bootstrap secrets</Description><Order>1</Order></SynchronousCommand></FirstLogonCommands>",
        "      <OOBE><HideEULAPage>true</HideEULAPage><HideLocalAccountScreen>true</HideLocalAccountScreen><HideOnlineAccountScreens>true</HideOnlineAccountScreens><ProtectYourPC>3</ProtectYourPC></OOBE>",
        "      <UserAccounts><LocalAccounts><LocalAccount wcm:action=\"add\"><Password><Value>$PasswordXml</Value><PlainText>true</PlainText></Password><DisplayName>$UsernameXml</DisplayName><Group>Administrators</Group><Name>$UsernameXml</Name></LocalAccount></LocalAccounts></UserAccounts>",
        "    </component>",
        "  </settings>",
        "</unattend>",
        "\"@",
        "  $UnattendBytes = [Text.Encoding]::UTF8.GetBytes($Unattend)",
        "  $FirstLogonBytes = [Convert]::FromBase64String($FirstLogonScriptBase64)",
        `  $IsoFiles = [ordered]@{ 'Autounattend.xml' = $UnattendBytes; 'unattend.xml' = $UnattendBytes; '${HYPER_V_FIRST_LOGON_SCRIPT_NAME}' = $FirstLogonBytes }`,
        "  Set-CccProvisionStage 'media-build'",
        ...isoWriterLines(),
        "  Write-CccIso $IsoFiles $ProvisioningMedia 'CCC_UNATTEND' $MediaSourceRoot",
        "  $IsoFiles = $null",
        "  $UnattendBytes = $null",
        "  $FirstLogonBytes = $null",
        "} catch {",
        "  Remove-Item -LiteralPath $CredentialPath -Force -ErrorAction SilentlyContinue",
        "  Assert-NoReparsePath $ProvisioningMedia",
        "  Remove-Item -LiteralPath $ProvisioningMedia -Force -ErrorAction SilentlyContinue",
        "  throw",
        "} finally {",
        "  $PlainPassword = $null",
        "  $Provisioning = $null",
        "  $RawInput = $null",
        "}",
        `$Result = [ordered]@{ ok = $true; vmId = ${psQuote(options.vmId)}; vmName = ${psQuote(options.vmName)}; guestUsername = $ExpectedUsername; credentialPath = $CredentialPath; unattendPath = $ProvisioningMedia }`,
        "$Result | ConvertTo-Json -Compress -Depth 5",
        "} catch {",
        "  $CccFailure = [string]$_.Exception.Message",
        "  if ($CccFailure -match '^hyper-v-[a-z0-9-]{3,128}$') { throw $CccFailure }",
        "  throw ('hyper-v-guest-provision-' + $CccProvisionStage + '-command-failed')",
        "}",
    ]);
    return command(options.executable, script, input);
}
