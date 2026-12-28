# The hands and eyes of a person at the desktop of Windows, for A3-windows-app.mjs.
#   hands.ps1 look <picture>                     takes a picture of the screen, prints every window with what it says
#   hands.ps1 press <window> <button> [seconds]  waits for a window whose title or text matches and presses its button
param([string]$Do, [string]$A, [string]$B, [int]$Seconds = 60)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
$ui = [Windows.Automation.AutomationElement]
$all = [Windows.Automation.Condition]::TrueCondition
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
    foreach ($w in Windows) { if ($w.Current.Name) { "[" + $w.Current.Name + "] " + (((Texts $w) | Select-Object -First 40) -join " | ") } }
    exit 0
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
                $pattern = $null
                if ($e.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { "pressed " + $e.Current.Name; $pattern.Invoke(); exit 0 }
            }
        }
    }
    Start-Sleep -Milliseconds 200
}
"No button '$B' in a window with '$A' after $Seconds s"
foreach ($w in Windows) { if ($w.Current.Name) { "[" + $w.Current.Name + "] " + (((Texts $w) | Select-Object -First 40) -join " | ") } }
exit 1
