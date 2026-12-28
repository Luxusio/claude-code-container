/** PowerShell that ends the process in `$Root` with all it started, as listed in `$Rows` of Win32_Process.
 *
 * Windows keeps the number of the parent in a process also after that parent ended and another program got the
 * number. So a process counts as a child only if it began after the one that has the number of its parent. */
export const endWindowsProcessTree = Object.freeze([
    "$Started = @{ [int]$Root.Id = $Root.StartTime.ToUniversalTime() }",
    "$Pending = [Collections.Generic.Queue[int]]::new()",
    "$Pending.Enqueue([int]$Root.Id)",
    "$DescendantRows = [Collections.Generic.List[object]]::new()",
    "while ($Pending.Count -gt 0) {",
    "  $ParentPid = $Pending.Dequeue()",
    "  foreach ($Row in $Rows) {",
    "    $ChildPid = [int]$Row.ProcessId",
    "    if ([int]$Row.ParentProcessId -eq $ParentPid -and $Row.CreationDate -and -not $Started.ContainsKey($ChildPid) -and $Row.CreationDate.ToUniversalTime() -ge $Started[$ParentPid]) { $Started[$ChildPid] = $Row.CreationDate.ToUniversalTime(); $DescendantRows.Add($Row); $Pending.Enqueue($ChildPid) }",
    "  }",
    "}",
    "$Descendants = [Collections.Generic.List[Diagnostics.Process]]::new()",
    "foreach ($Row in $DescendantRows) {",
    "  try {",
    "    $Child = [Diagnostics.Process]::GetProcessById([int]$Row.ProcessId)",
    // CIM CreationDate has microsecond precision; process handles retain 100ns ticks.
    "    $SnapshotTicks = $Row.CreationDate.ToUniversalTime().Ticks",
    "    $ObservedTicks = $Child.StartTime.ToUniversalTime().Ticks",
    "    if (($ObservedTicks - ($ObservedTicks % 10)) -eq $SnapshotTicks) { $Descendants.Add($Child) }",
    "  } catch { }",
    "}",
    "for ($Index = $Descendants.Count - 1; $Index -ge 0; $Index--) {",
    "  try { $Descendants[$Index].Kill() } catch { }",
    "}",
    "$Root.Kill()",
    "if (-not $Root.WaitForExit([int]$env:CCC_WINDOWS_TERMINATE_TIMEOUT_MS)) { exit 4 }",
]);
