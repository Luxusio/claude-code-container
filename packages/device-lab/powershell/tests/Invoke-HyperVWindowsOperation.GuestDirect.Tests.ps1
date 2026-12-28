BeforeAll {
    # The real program, cut out by its syntax tree, with this computer in the place of the guest.
    $Path = Join-Path $PSScriptRoot '../../../hyper-v/powershell/Invoke-HyperVWindowsOperation.ps1'
    $Program = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath $Path).ProviderPath, [ref]$null, [ref]$null)
    $Branches = @($Program.FindAll({
        param($Node)
        $Node -is [Management.Automation.Language.IfStatementAst] -and $Node.Clauses[0].Item1.Extent.Text -eq '$Action -eq "exec"'
    }, $true))
    if ($Branches.Count -ne 1) { throw 'guest-actions-missing' }
    $script:GuestActions = [ScriptBlock]::Create($Branches[0].Extent.Text)

    $Download = @($Branches[0].Clauses | Where-Object { $_.Item1.Extent.Text -eq '$Action -eq "download"' })
    if ($Download.Count -ne 1) { throw 'guest-download-missing' }
    $Remote = @($Download[0].Item2.FindAll({ param($Node) $Node -is [Management.Automation.Language.ScriptBlockExpressionAst] }, $true))
    if ($Remote.Count -ne 1) { throw 'guest-download-program-missing' }
    $script:DownloadProgram = [ScriptBlock]::Create($Remote[0].ScriptBlock.Extent.Text.Trim().TrimStart('{').TrimEnd('}'))

    function Invoke-Command {
        [CmdletBinding()]
        param($Session, $ArgumentList, $ScriptBlock)
        $Values = @($ArgumentList)
        & ([ScriptBlock]::Create($ScriptBlock.ToString())) @Values
    }
    function Write-HyperVWindowsSuccess($Operation, $Items) { $script:Answer = $Items[0] }
    function Invoke-GuestCommand([string]$Command) {
        $Action = 'exec'
        $Operation = 'Invoke-VMGuestDirect'
        $Session = 'this computer'
        $Request = [pscustomobject]@{ command = $Command }
        $script:Answer = $null
        . $script:GuestActions
        return $script:Answer
    }
}

Describe 'Commands in a Windows guest' {
    It 'returns text outside ASCII as it was written' {
        $Text = [string][char]0xD55C + [char]0xAE00
        $Answer = Invoke-GuestCommand "[Console]::Out.Write([string][char]0xD55C + [char]0xAE00); [Console]::Error.Write([string][char]0xAE00); exit 7"
        $Answer.status | Should -Be 7
        $Answer.stdout.TrimEnd() | Should -BeExactly $Text
        $Answer.stderr | Should -MatchExactly ([string][char]0xAE00)
    }

    It 'leaves a command alone whose first statement has to stay first: <Command>' -ForEach @(
        @{ Command = "param(`$Name = 'ready')`n[Console]::Out.Write(`$Name)" }
        @{ Command = "[CmdletBinding()]`nparam(`$Name = 'ready')`n[Console]::Out.Write(`$Name)" }
        @{ Command = "# A comment`nparam(`$Name = 'ready')`n[Console]::Out.Write(`$Name)" }
        @{ Command = "<# A comment #> using namespace System.Text`n[Console]::Out.Write([StringBuilder]::new('ready'))" }
    ) {
        $Answer = Invoke-GuestCommand $Command
        $Answer.stdout.TrimEnd() | Should -BeExactly 'ready'
        $Answer.status | Should -Be 0
    }

    It 'shortens long output and keeps the exit code' {
        $Answer = Invoke-GuestCommand "[Console]::Out.Write('a' * 8000 + 'b' * 5000 + 'c' * 8000); exit 3"
        $Answer.status | Should -Be 3
        $Answer.stdout | Should -MatchExactly '^a{8000}\n\[\.\.\. 500\d characters omitted \.\.\.\]\nc{7999}[c\n]$'
        (Invoke-GuestCommand "[Console]::Out.Write('a' * 16000)").stdout.TrimEnd().Length | Should -Be 16000
    }
}

Describe 'A download from a Windows guest' {
    It 'copies a log that its program still has open for writing' {
        $Log = Join-Path $TestDrive 'app.log'
        $Writer = [IO.File]::Open($Log, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::ReadWrite)
        try {
            $Writer.Write([byte[]](1, 2, 3), 0, 3)
            $Writer.Flush()
            & $script:DownloadProgram $Log 16 | Should -BeExactly 'AQID'
            { & $script:DownloadProgram $Log 2 } | Should -Throw 'guest-download-source-too-large'
        } finally { $Writer.Dispose() }
    }
}

Describe 'Typing into the console' {
    It 'refuses text that the keyboard of the machine cannot type, before it looks for the keyboard' {
        $Refusals = @($Program.FindAll({
            param($Node)
            $Node -is [Management.Automation.Language.IfStatementAst] -and $Node.Extent.Text -match "^if \(\`$Text -match .*'hyper-v-console-text-not-ascii'"
        }, $true))
        $Refusals.Count | Should -Be 1
        $Refusal = [ScriptBlock]::Create($Refusals[0].Extent.Text)
        $Text = [string][char]0xD55C
        { . $Refusal } | Should -Throw 'hyper-v-console-text-not-ascii'
        $Text = "Az09 ~`t`n"
        { . $Refusal } | Should -Not -Throw
        $Refusals[0].Parent.Extent.Text.IndexOf($Refusals[0].Extent.Text) |
            Should -BeLessThan $Refusals[0].Parent.Extent.Text.IndexOf('Get-HyperVConsoleKeyboard')
    }
}
