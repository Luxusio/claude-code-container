# Holds, frees and ends programs, cuts connections and moves the clock, one order per line of the input. Stays open, so that an order takes milliseconds.
$env:PSModulePath = "$PSHOME\Modules"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Hands {
  [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr h);
  [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool i, int id);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h, uint c);
  [DllImport("iphlpapi.dll")] static extern int GetTcpTable(byte[] t, ref int size, bool order);
  [DllImport("iphlpapi.dll")] static extern int SetTcpEntry(int[] row);
  public static int Each(string what, int[] ids) {
    int n = 0; var open = new List<IntPtr>();
    foreach (int id in ids) { var h = OpenProcess(0x0801, false, id); if (h != IntPtr.Zero) open.Add(h); }
    if (what == "end") foreach (var h in open) NtSuspendProcess(h);
    foreach (var h in open) { bool ok = what == "end" ? TerminateProcess(h, 1) : (what == "hold" ? NtSuspendProcess(h) : NtResumeProcess(h)) == 0; if (ok) n++; }
    foreach (var h in open) CloseHandle(h);
    return n;
  }
  static int Port(int v) { return ((v & 255) << 8) | ((v >> 8) & 255); }
  public static string Cut(int port) {
    int size = 0; GetTcpTable(null, ref size, false); size += 4000; var t = new byte[size]; if (GetTcpTable(t, ref size, false) != 0) return "no table";
    int n = BitConverter.ToInt32(t, 0), cut = 0, bad = 0;
    for (int i = 0; i < n; i++) { var r = new int[5]; Buffer.BlockCopy(t, 4 + i * 20, r, 0, 20);
      if (r[0] != 5 || (Port(r[2]) != port && Port(r[4]) != port)) continue;
      r[0] = 12; if (SetTcpEntry(r) == 0) cut++; else bad++; }
    return cut + " cut, " + bad + " not";
  }
}
'@
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $w = $line.Split(" "); $answer = ""
    switch ($w[0]) {
      "table" { $answer = (@(Get-CimInstance Win32_Process | ForEach-Object { @{pid=$_.ProcessId;parent=$_.ParentProcessId;name=$_.Name;command="$($_.CommandLine)";memory=[math]::Round($_.PrivatePageCount/1MB);handles=$_.HandleCount} }) | ConvertTo-Json -Compress) }
      "cut" { $answer = [Hands]::Cut([int]$w[1]) }
      "clock" { $to = [DateTimeOffset]::FromUnixTimeMilliseconds([long]$w[1]).UtcDateTime; $by = $to - [DateTime]::UtcNow; Set-Date -Adjust $by | Out-Null; $answer = "moved by {0:n3} h, now {1:n1} s off" -f $by.TotalHours, ([DateTime]::UtcNow - $to).TotalSeconds }
      default { $answer = [Hands]::Each($w[0], [int[]]($w[1].Split(","))) }
    }
    [Console]::Out.WriteLine("OK " + $answer)
  } catch { [Console]::Out.WriteLine("NO " + ($_ | Out-String).Replace("`r","").Replace("`n"," ")) }
}
