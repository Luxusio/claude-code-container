# Carries out in a new Windows what an agent asks for. It reads one file for each request from a folder that this Windows cannot change, and answers in another one.
param([Parameter(Mandatory)][string]$Requests,[Parameter(Mandatory)][string]$Answers)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing,System.IO.Compression.FileSystem,WindowsBase,UIAutomationClient,UIAutomationTypes
Add-Type -ReferencedAssemblies UIAutomationClient,UIAutomationTypes,WindowsBase -TypeDefinition @'
using System; using System.Collections.Generic; using System.Windows.Automation; using System.Runtime.InteropServices; using System.Text;
public static class Guest {
    [StructLayout(LayoutKind.Sequential)] public struct Mouse { public int X, Y; public int Data; public uint Flags, Time; public IntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] public struct Key { public ushort Code, Scan; public uint Flags, Time; public IntPtr Extra; }
    [StructLayout(LayoutKind.Explicit)] public struct Any { [FieldOffset(0)] public Mouse Mouse; [FieldOffset(0)] public Key Key; }
    [StructLayout(LayoutKind.Sequential)] public struct Input { public uint Kind; public Any Any; }
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, Input[] all, int size);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int most);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    delegate bool Each(IntPtr window, IntPtr extra);
    [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr extra);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [StructLayout(LayoutKind.Sequential)] struct Spot { public int X, Y; }
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Spot at);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);
    static Guest() { SetProcessDPIAware(); }
    public static IntPtr At(int x, int y) { var at = new Spot(); at.X = x; at.Y = y; return GetAncestor(WindowFromPoint(at), 2); }
    // Opened menus and lists are windows of their own. They lie over the window in front and belong to the same program.
    public static IntPtr[] Above(IntPtr front) {
        var all = new List<IntPtr>(); uint own, other; GetWindowThreadProcessId(front, out own); bool found = false;
        EnumWindows(delegate(IntPtr one, IntPtr extra) { if (one == front) { found = true; return false; } GetWindowThreadProcessId(one, out other); if (other == own && IsWindowVisible(one)) all.Add(one); return true; }, IntPtr.Zero);
        return found ? all.ToArray() : new IntPtr[0];
    }
    // Windows lets only the program that had the last input change what is in front. The key means nothing to any program.
    public static bool Front(IntPtr window) {
        if (IsIconic(window)) ShowWindow(window, 9);
        for (int i = 0; i < 20 && GetForegroundWindow() != window; i++) { Keys(new ushort[] { 0xE8 }); SetForegroundWindow(window); System.Threading.Thread.Sleep(50); }
        return GetForegroundWindow() == window;
    }
    // Older programs do not say themselves what their parts are. What knows that instead is loaded at the first use, and only if that comes from a program and not from a script.
    // Therefore on a thread of its own, where nothing of the script lies below.
    static void Load() { ClientSettings.RegisterClientSideProviders(new ClientSideProviderDescription[0]); GC.KeepAlive(typeof(Guest)); }
    public static void Know() { var one = new System.Threading.Thread(Load); one.Start(); one.Join(); }
    static void Send(params Input[] all) { if (SendInput((uint)all.Length, all, Marshal.SizeOf(typeof(Input))) != all.Length) throw new Exception("Windows does not take input now."); }
    static Input Move(uint flags, int data) { var one = new Input(); one.Kind = 0; one.Any.Mouse.Flags = flags; one.Any.Mouse.Data = data; return one; }
    static Input Press(ushort code, ushort scan, uint flags) { var one = new Input(); one.Kind = 1; one.Any.Key.Code = code; one.Any.Key.Scan = scan; one.Any.Key.Flags = flags; return one; }
    public static void Tap(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(30); Send(Move(2, 0)); System.Threading.Thread.Sleep(30); Send(Move(4, 0)); }
    public static void Scroll(int x, int y, int amount) { SetCursorPos(x, y); Send(Move(0x800, amount)); }
    // These keys lie twice on a keyboard. Without the mark they would be those of the number block.
    static uint Mark(ushort code) { return (code >= 0x21 && code <= 0x2E) || code == 0x5B ? 1u : 0u; }
    public static void Keys(ushort[] codes) {
        foreach (var code in codes) Send(Press(code, 0, Mark(code)));
        for (int i = codes.Length - 1; i >= 0; i--) Send(Press(codes[i], 0, Mark(codes[i]) | 2));
    }
    // As signs and not as keys, so that every language can be written.
    public static void Write(string text) {
        // The shortest sleep of Windows can take 16 ms, so not after every sign.
        int sent = 0;
        foreach (var sign in text.Replace("\r\n", "\n")) {
            if (sign == '\n' || sign == '\t') Keys(new ushort[] { (ushort)(sign == '\n' ? 13 : 9) });
            else Send(Press(0, sign, 4), Press(0, sign, 6));
            if (++sent % 8 == 0) System.Threading.Thread.Sleep(2);
        }
    }
    public static string Title(IntPtr window) { var text = new StringBuilder(500); GetWindowText(window, text, 500); return text.ToString(); }
}
'@
$utf8 = [Text.UTF8Encoding]::new($false)
$codes = @{enter=13;escape=27;esc=27;tab=9;backspace=8;delete=46;insert=45;space=32;up=38;down=40;left=37;right=39;home=36;end=35;pageup=33;pagedown=34;control=17;ctrl=17;alt=18;shift=16;meta=91;win=91;plus=187;minus=189}
function Get-Code([string]$name) {
    $key = $name.ToLowerInvariant() -replace '^(arrow|key|digit)',''
    if ($codes.ContainsKey($key)) { return [uint16]$codes[$key] }
    if ($key -match '^f([1-9]|1[0-9]|2[0-4])$') { return [uint16](111 + [int]$Matches[1]) }
    if ($key -match '^[a-z0-9]$') { return [uint16][char]$key.ToUpperInvariant() }
    throw "There is no key $name."
}
[Guest]::Know()
$ui = [Windows.Automation.AutomationElement]
$wanted = [Windows.Automation.CacheRequest]::new()
foreach ($one in $ui::NameProperty,$ui::ControlTypeProperty,$ui::AutomationIdProperty,$ui::BoundingRectangleProperty,$ui::IsEnabledProperty,$ui::IsOffscreenProperty,$ui::HasKeyboardFocusProperty,$ui::IsPasswordProperty,[Windows.Automation.ValuePattern]::ValueProperty) { $wanted.Add($one) }
$wanted.TreeScope = [Windows.Automation.TreeScope]::Element -bor [Windows.Automation.TreeScope]::Children
function Get-Chosen($box) {
    $chosen = @($box.GetCurrentPattern([Windows.Automation.SelectionPattern]::Pattern).Current.GetSelection())
    if ($chosen.Count) { return [string]$chosen[0].Current.Name }
}
function Get-Windows { return @(Get-Process | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and $_.MainWindowTitle }) }
# Nothing says when a program is ready. Its first window does. One without a window is not waited for longer.
function Wait-Window($before) {
    $old = [Guest]::GetForegroundWindow()
    for ($time = [Diagnostics.Stopwatch]::StartNew(); $time.ElapsedMilliseconds -lt 10000; Start-Sleep -Milliseconds 200) {
        $new = @(Get-Windows | ForEach-Object { $_.MainWindowHandle } | Where-Object { $_ -notin $before })
        if ($new.Count) { [void][Guest]::Front($new[0]) } elseif ([Guest]::GetForegroundWindow() -in $old,[IntPtr]::Zero) { continue }
        # What only starts the program, such as a script, has a window that goes at once.
        Start-Sleep -Milliseconds 600
        $front = [Guest]::GetForegroundWindow()
        if ($front -in $new -or (-not $new.Count -and $front -notin $old,[IntPtr]::Zero)) { return }
    }
}
function Select-One($ask) {
    $type = [Windows.Automation.ControlType]; $walk = [Windows.Automation.TreeWalker]::ControlViewWalker
    $box = $ui::FromPoint([Windows.Point]::new($ask.x,$ask.y))
    while ($box -and $box.Current.ControlType -notin $type::ComboBox,$type::List) { $box = $walk.GetParent($box) }
    if (-not $box) { throw 'There is no list to choose from. Tap it instead.' }
    $open = $null
    if ($box.TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern,[ref]$open)) { $open.Expand(); Start-Sleep -Milliseconds 300 }
    $all = @($box.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.PropertyCondition]::new($ui::ControlTypeProperty,$type::ListItem)))
    $one = $all | Where-Object { $_.Current.Name.Trim() -eq $ask.text.Trim() } | Select-Object -First 1
    if ($one) { $one.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select(); Start-Sleep -Milliseconds 100 }
    if ($open) { try { $open.Collapse() } catch { } }
    if (-not $one) { throw "There is no option $($ask.text). There are: $(($all | Select-Object -First 50 | ForEach-Object { $_.Current.Name }) -join ', ')" }
}
# Everything of one window as flat lines with their depth. The host decides what an agent reads.
# A long list has thousands that nobody sees. Each has to be asked, and that takes time, so the time ends it too.
function Read-Window($element,[int]$depth,$lines,$time) {
    if ($lines.Count -ge 1500 -or $depth -gt 40 -or $time.ElapsedMilliseconds -gt 8000) { $script:isCut = $true; return }
    try { $own = $element.GetUpdatedCache($wanted) } catch { return }
    $at = $own.Cached; $box = $at.BoundingRectangle
    if (-not $box.IsEmpty -and -not $at.IsOffscreen) {
        # A password has none, and Windows refuses to tell it.
        $value = if ($at.IsPassword) { $null } else { try { $own.GetCachedPropertyValue([Windows.Automation.ValuePattern]::ValueProperty,$true) } catch { $null } }
        if ($value -isnot [string]) { $value = $null }
        # Larger texts and lists to choose from tell it in ways of their own.
        if (-not $value -and -not $at.IsPassword) {
            try {
                if ($at.ControlType -eq [Windows.Automation.ControlType]::ComboBox) { $value = [string](Get-Chosen $element) }
                elseif ($at.ControlType -in [Windows.Automation.ControlType]::Document,[Windows.Automation.ControlType]::Edit) { $value = $element.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(5000) }
            } catch { }
        }
        $line = [ordered]@{depth=$depth;kind=($at.ControlType.ProgrammaticName -replace '^ControlType\.','');name=[string]$at.Name;id=[string]$at.AutomationId;value=$value
            left=[int]$box.Left;top=[int]$box.Top;right=[int]$box.Right;bottom=[int]$box.Bottom;isFocused=[bool]$at.HasKeyboardFocus;isOff=(-not $at.IsEnabled);isPassword=[bool]$at.IsPassword}
        $lines.Add($line)
    }
    foreach ($child in $own.CachedChildren) { Read-Window $child ($depth + 1) $lines $time }
}
function Get-Picture {
    $width = [Guest]::GetSystemMetrics(0); $height = [Guest]::GetSystemMetrics(1)
    $map = [Drawing.Bitmap]::new($width,$height); $draw = [Drawing.Graphics]::FromImage($map); $out = [IO.MemoryStream]::new()
    try { $draw.CopyFromScreen(0,0,0,0,$map.Size); $map.Save($out,[Drawing.Imaging.ImageFormat]::Png) } finally { $draw.Dispose(); $map.Dispose() }
    return [ordered]@{width=$width;height=$height;data=[Convert]::ToBase64String($out.ToArray())}
}
function Invoke-One($ask) {
    # A place belongs to the window it was seen in. In another one something else lies there.
    if ($ask.window -and $ask.do -ne 'front' -and [string][Guest]::GetForegroundWindow() -notin ($ask.window -split ',')) { throw 'Another window is in front now, so nothing was done here. Look again with borrowed_see.' }
    switch ($ask.do) {
        'see' {
            $front = [Guest]::GetForegroundWindow(); $lines = [Collections.Generic.List[object]]::new(); $process = [uint32]0; $script:isCut = $false
            [void][Guest]::GetWindowThreadProcessId($front,[ref]$process)
            $time = [Diagnostics.Stopwatch]::StartNew()
            if ($front -ne [IntPtr]::Zero) { foreach ($one in @($front) + [Guest]::Above($front)) { try { Read-Window ($ui::FromHandle($one)) 0 $lines $time } catch { } } }
            $others = @(Get-Windows | Where-Object { $_.MainWindowHandle -ne $front } | ForEach-Object { [ordered]@{title=$_.MainWindowTitle;window=[string]$_.MainWindowHandle} })
            $name = if ($process) { (Get-Process -Id $process -ErrorAction SilentlyContinue).ProcessName } else { '' }
            return [ordered]@{app=[string]$name;window=[string]$front;title=[Guest]::Title($front);lines=$lines.ToArray();others=$others;isCut=$script:isCut;picture=(Get-Picture)}
        }
        'front' { if (-not [Guest]::Front([IntPtr][long]$ask.window)) { throw 'That window did not come to the front. It may be closed.' } }
        'choose' { Select-One $ask }
        'tap' {
            # One that lay behind comes to the front with it.
            $own = "$([Guest]::GetForegroundWindow()),$([Guest]::At($ask.x,$ask.y))"
            [Guest]::Tap($ask.x,$ask.y); Start-Sleep -Milliseconds 100
            return @{window=$own}
        }
        'write' { [Guest]::Write($ask.text) }
        'keys' { [Guest]::Keys([uint16[]]@($ask.keys | ForEach-Object { Get-Code $_ })) }
        'scroll' { [Guest]::Scroll($ask.x,$ask.y,$ask.amount) }
        'open' {
            $file = Join-Path ([Environment]::GetFolderPath('Desktop')) $ask.name
            Copy-Item -LiteralPath $ask.from -Destination $file -Force
            if ($ask.name -match '\.zip$') {
                $folder = $file -replace '\.zip$',''
                if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
                [IO.Compression.ZipFile]::ExtractToDirectory($file,$folder)
                return @{at=$folder;started=$false}
            }
            if ($ask.name -match '\.msi$') {
                $code = (Start-Process msiexec.exe -ArgumentList '/i',"`"$file`"",'/qn','/norestart' -Wait -PassThru).ExitCode
                if ($code -notin 0,3010) { throw "Windows did not install it. The code of msiexec is $code." }
                return @{at=$file;started=$false}
            }
            $before = @(Get-Windows | ForEach-Object { $_.MainWindowHandle })
            Start-Process -FilePath $file -WorkingDirectory (Split-Path $file)
            Wait-Window $before
            return @{at=$file;started=$true}
        }
        'run' {
            # In a program of its own, so that it can be ended and leaves this one as it was.
            $name = [IO.Path]::GetTempFileName(); $script = $name + '.ps1'; $said = $name + '.txt'
            # It would not even start, and say so where nobody reads it.
            $faults = $null; [void][Management.Automation.Language.Parser]::ParseInput($ask.command,[ref]$null,[ref]$faults)
            if ($faults) { return [ordered]@{text=(@($faults | ForEach-Object { "Line $($_.Extent.StartLineNumber): $($_.Message)" }) -join "`n");code=1} }
            [IO.File]::WriteAllText($script,"`$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new(`$false); `$global:LASTEXITCODE=0`n& {`n$($ask.command)`n} *>&1 | Out-String -Stream -Width 300 | ForEach-Object { [Console]::WriteLine(`$_) }`nexit `$LASTEXITCODE",[Text.UTF8Encoding]::new($true))
            $how = [Diagnostics.ProcessStartInfo]::new('powershell.exe',"-NoProfile -ExecutionPolicy Bypass -File `"$script`""); $how.UseShellExecute = $false; $how.CreateNoWindow = $true; $how.RedirectStandardOutput = $true
            # Windows takes milliseconds for each line that a program writes into a file. So it writes to us, and we write much at once.
            $child = [Diagnostics.Process]::Start($how); $to = [IO.FileStream]::new($said,'Create','Write','Read',65536); $copied = $child.StandardOutput.BaseStream.CopyToAsync($to)
            $ended = $child.WaitForExit($ask.limit)
            if (-not $ended) { & taskkill.exe /T /F /PID $child.Id *> $null }
            # Something that it started and that goes on can still hold the way open.
            try { [void]$copied.Wait(500) } catch { }
            $to.Flush()
            $file = [IO.FileStream]::new($said,'Open','Read','ReadWrite,Delete'); $reader = [IO.StreamReader]::new($file,$utf8)
            try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
            return [ordered]@{text=if ($text.Length -gt 100000) { $text.Substring($text.Length - 100000) } else { $text };code=if ($ended) { $child.ExitCode } else { $null }}
        }
        'log' {
            $since = (Get-Process -Id $PID).StartTime
            $all = @(Get-WinEvent -FilterHashtable @{LogName='Application','System';Level=1,2;StartTime=$since} -MaxEvents 30 -ErrorAction SilentlyContinue | Sort-Object TimeCreated | ForEach-Object { $_.TimeCreated.ToString('HH:mm:ss') + ' ' + $_.ProviderName + ': ' + $_.Message })
            return @{lines=$all}
        }
        default { throw "Unknown: $($ask.do)" }
    }
    return @{}
}
function Send-Answer([string]$name,$answer) {
    $at = Join-Path $Answers $name
    [IO.File]::WriteAllText($at + '.part',(ConvertTo-Json $answer -Depth 6 -Compress),$utf8)
    [IO.File]::Move($at + '.part',$at)
}
$done = [Collections.Generic.HashSet[string]]::new()
Send-Answer 'ready.json' @{ok=$true}
while ($true) {
    foreach ($file in [IO.Directory]::GetFiles($Requests,'*.json')) {
        $name = [IO.Path]::GetFileName($file)
        if (-not $done.Add($name)) { continue }
        try { $answer = @{ok=$true;got=(Invoke-One (ConvertFrom-Json ([IO.File]::ReadAllText($file,$utf8))))} }
        catch { $answer = @{ok=$false;why=$_.Exception.Message} }
        try { Send-Answer $name $answer } catch { Start-Sleep -Milliseconds 200 }
    }
    Start-Sleep -Milliseconds 40
}
