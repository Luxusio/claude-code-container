import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = process.env.SystemRoot, ps = join(root, "System32/WindowsPowerShell/v1.0/powershell.exe"), pid = process.pid;
const utf8 = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ";
const tail = "$S = try { $H.StartTime.ToUniversalTime().ToString('o') } catch { $null }; $R = @{ startToken = $S; commandLine = [string]$P.CommandLine }; [pscustomobject]$R | ConvertTo-Json -Compress";
const now = `$P = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction SilentlyContinue; $H = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; ` + tail;
const scripts = {
  current: utf8 + now,
  imported: utf8 + "Import-Module CimCmdlets,Microsoft.PowerShell.Management,Microsoft.PowerShell.Utility; " + now,
  systemModules: "$env:PSModulePath = [Environment]::SystemDirectory + '\\WindowsPowerShell\\v1.0\\Modules'; " + utf8 + now,
  dotnet: utf8 + `$H = try { [Diagnostics.Process]::GetProcessById(${pid}) } catch { $null }; $P = [wmi]"Win32_Process.Handle='${pid}'"; [Console]::Out.Write($H.StartTime.ToUniversalTime().ToString('o') + '|' + $P.CommandLine)`,
  startOnly: `$P = Get-Process -Id ${pid}; [Console]::Out.Write($P.StartTime.ToUniversalTime().ToString('o'))`,
  startDotnet: `[Console]::Out.Write([Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToUniversalTime().ToString('o'))`,
};
function fresh() {
  const home = mkdtempSync(join(tmpdir(), "probe-"));
  for (const part of ["AppData/Local", "AppData/Roaming"]) mkdirSync(join(home, part), { recursive: true });
  return { SystemRoot: root, WINDIR: root, PATH: process.env.PATH, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData/Roaming"), LOCALAPPDATA: join(home, "AppData/Local"), TEMP: home, TMP: home };
}
for (const [where, env] of [["runner", () => process.env], ["fresh", fresh]]) for (const [name, script] of Object.entries(scripts)) for (let round = 0; round < 2; round++) {
  const began = performance.now();
  const r = spawnSync(ps, ["-WindowStyle", "Hidden", "-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", timeout: 90_000, windowsHide: true, env: env() });
  console.log(where, name, Math.round(performance.now() - began) + "ms", "status", r.status, JSON.stringify((r.stdout || "").trim().slice(0, 110)), JSON.stringify((r.stderr || "").trim().slice(0, 200)));
}
