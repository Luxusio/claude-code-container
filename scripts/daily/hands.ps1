# The hands and eyes of a person at the desktop of Windows, for A3-windows-app.mjs.
#   hands.ps1 look <picture>                     takes a picture of the screen, prints every window with what it says
#   hands.ps1 press <window> <button> [seconds]  waits for a window whose title or text matches and clicks its button
#   hands.ps1 close <program>                    closes the window of a program, as its X does
param([string]$Do, [string]$A, [string]$B, [int]$Seconds = 60)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
$ui = [Windows.Automation.AutomationElement]
$all = [Windows.Automation.Condition]::TrueCondition
Add-Type -Namespace Native -Name Mouse -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint what, uint x, uint y, uint data, UIntPtr extra);
"@
function Click($window, $element) {
    if ($window.Current.NativeWindowHandle) { [void][Native.Mouse]::SetForegroundWindow([IntPtr]$window.Current.NativeWindowHandle) }
    Start-Sleep -Milliseconds 300
    $r = $element.Current.BoundingRectangle
    [void][Native.Mouse]::SetCursorPos([int]($r.Left + $r.Width / 2), [int]($r.Top + $r.Height / 2))
    Start-Sleep -Milliseconds 100
    [Native.Mouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    [Native.Mouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
}
function Program($window) { try { (Get-Process -Id $window.Current.ProcessId).ProcessName } catch { "" } }
function Texts($window) { try { @($window.FindAll("Descendants", $all) | ForEach-Object { $_.Current.Name } | Where-Object { $_ }) } catch { @() } }
function Windows { try { @($ui::RootElement.FindAll("Children", $all)) } catch { @() } }
function Look($file) {
    $area = [Windows.Forms.SystemInformation]::VirtualScreen
    $picture = New-Object Drawing.Bitmap $area.Width, $area.Height
    $canvas = [Drawing.Graphics]::FromImage($picture)
    $canvas.CopyFromScreen($area.Left, $area.Top, 0, 0, $picture.Size)
    $picture.Save($file)
}
if ($Do -eq "look") {
    Look $A
    foreach ($w in Windows) { if ($w.Current.Name) { "[" + $w.Current.Name + "] {" + (Program $w) + "} " + (((Texts $w) | Select-Object -First 40) -join " | ") } }
    exit 0
}
if ($Do -eq "close") {
    foreach ($w in Windows) { if ((Program $w) -eq $A) { $w.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern).Close(); "closed " + $w.Current.Name; exit 0 } }
    "No window of $A"; exit 1
}
$end = (Get-Date).AddSeconds($Seconds)
while ((Get-Date) -lt $end) {
    foreach ($w in Windows) {
        # A dialog of a program can be a child of its window.
        $inner = @($w) + @(try { $w.FindAll("Children", (New-Object Windows.Automation.PropertyCondition $ui::ControlTypeProperty, ([Windows.Automation.ControlType]::Window))) } catch { })
        foreach ($d in $inner) {
            $said = (@($d.Current.Name) + (Texts $d)) -join "`n"
            if ($said -notmatch $A) { continue }
            foreach ($e in $d.FindAll("Descendants", $all)) {
                if (($e.Current.Name -replace "&", "") -notmatch "^\s*(?:$B)\s*(?:>)?$" -or -not $e.Current.IsEnabled) { continue }
                if ($e.Current.BoundingRectangle.IsEmpty) { continue }
                "pressed " + $e.Current.Name
                Click $w $e
                exit 0
            }
        }
    }
    Start-Sleep -Milliseconds 200
}
"No button '$B' in a window with '$A' after $Seconds s"
foreach ($w in Windows) { if ($w.Current.Name) { "[" + $w.Current.Name + "] " + (((Texts $w) | Select-Object -First 40) -join " | ") } }
exit 1
