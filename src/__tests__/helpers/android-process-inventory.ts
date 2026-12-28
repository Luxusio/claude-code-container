import { windowsSystemModulesOnly } from "@ccc/device-lab/providers/domain/process-identity.mjs";

const inventory = (each: string) => windowsSystemModulesOnly + String.raw`; Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.Name -match '^(emulator|qemu-system-.*)\.exe$' } | ForEach-Object { ${each}[string]$_.CommandLine }`;
/** The question to Windows PowerShell which emulators run, as the broker asks it. */
export const brokerEmulatorInventory = inventory("");
/** The same question of the Android backend, which refuses a process without a command line. */
export const backendEmulatorInventory = inventory("if ([string]::IsNullOrWhiteSpace([string]$_.CommandLine)) { throw 'android-emulator-process-command-unavailable' }; ");
