BeforeAll {
    # The functions come out of the script that production runs, so the test cannot pass on a copy.
    $OperationPath = Join-Path $PSScriptRoot '../../../hyper-v/powershell/Invoke-HyperVWindowsOperation.ps1'
    $Tokens = $null
    $ParseErrors = $null
    $Ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path -LiteralPath $OperationPath).ProviderPath, [ref]$Tokens, [ref]$ParseErrors)
    if ($ParseErrors.Count -ne 0) { throw 'operation-script-unparsable' }
    $Functions = @($Ast.FindAll({
        param($Node)
        $Node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
            $Node.Name -match '^(?:Get|ConvertTo)-HyperVWindows(?:Diagnostic|GuestBootDiagnostic)'
    }, $false) | ForEach-Object { $_.Extent.Text })
    if ($Functions.Count -ne 6) { throw 'diagnostic-functions-missing' }
    $Source = "Set-StrictMode -Version 3.0`n" + ($Functions -join "`n")
    New-Module -Name 'GuestBootDiagnostic' -ScriptBlock ([scriptblock]::Create($Source)) | Import-Module -Force
}

AfterAll {
    Remove-Module -Name 'GuestBootDiagnostic' -Force -ErrorAction SilentlyContinue
}

Describe 'Hyper-V guest boot diagnostic operation' {
    It 'returns Generation 1 heartbeat, disk, media, and boot-order evidence' {
        $Vm = [pscustomobject]@{
            Id = [Guid]'12345678-1234-1234-1234-123456789abc'
            Name = 'ccc-0123456789abcdef-linux-ci-01-11111111111111111111111111111111'
            State = 'Running'
            Uptime = [TimeSpan]::FromSeconds(30)
            Generation = 1
        }
        $Result = Get-HyperVWindowsGuestBootDiagnosticResult -Vm $Vm `
            -IntegrationServiceReader { param($TargetVm) @([pscustomobject]@{ Id = 'Microsoft:12345678-1234-1234-1234-123456789ABC\84EAAE65-2F2E-45F5-9BB5-0E857DC8EB47'; Name = 'Heartbeat'; Enabled = $true; PrimaryStatus = 2; SecondaryStatus = 0 }) } `
            -BiosReader { param($TargetVm) [pscustomobject]@{ StartupOrder = @('IDE', 'CD') } } `
            -HardDiskReader { param($TargetVm) @([pscustomobject]@{ ControllerType = 'IDE'; ControllerNumber = 0; ControllerLocation = 0; Path = 'C:\disk.vhdx' }) } `
            -DvdReader { param($TargetVm) @([pscustomobject]@{ ControllerType = 'IDE'; ControllerNumber = 1; ControllerLocation = 0; Path = 'C:\seed.iso' }, [pscustomobject]@{ ControllerType = 'IDE'; ControllerNumber = 1; ControllerLocation = 1; Path = $null }) } `
            -VhdReader { param($Path) [pscustomobject]@{ VhdFormat = 'VHDX'; VhdType = 'Dynamic'; Size = 32GB; FileSize = 4GB; MinimumSize = 3GB; LogicalSectorSize = 512; PhysicalSectorSize = 4096 } }
        $Result.ok | Should -BeTrue
        $Result.heartbeatEnabled | Should -BeTrue
        $Result.heartbeatPrimaryStatus | Should -Be 2
        $Result.hardDiskCount | Should -Be 1
        $Result.dvdCount | Should -Be 2
        $Result.hardDiskControllers[0] | Should -Be 'ide'
        @($Result.bootDeviceTypes).Count | Should -Be 2
        $Result.bootDeviceTypes[0] | Should -Be 'hard-disk'
        $Result.bootDeviceTypes[1] | Should -Be 'dvd'
        $Result.hardDisks[0].vhdFormat | Should -Be 'VHDX'
        $Result.hardDisks[0].sizeBytes | Should -Be 32GB
        $Result.dvdDrives[0].mediaAttached | Should -BeTrue
        $Result.dvdDrives[1].mediaAttached | Should -BeFalse
        $Result.diagnosticComplete | Should -BeTrue
        @($Result.diagnosticErrors).Count | Should -Be 0
    }

    It 'normalizes Hyper-V OnOffState firmware values without degrading diagnostics' {
        $Vm = [pscustomobject]@{
            Id = [Guid]'12345678-1234-1234-1234-123456789abc'
            Name = 'ccc-0123456789abcdef-linux-ci-01-11111111111111111111111111111111'
            State = 'Running'
            Uptime = [TimeSpan]::FromSeconds(30)
            Generation = 2
        }
        $Result = Get-HyperVWindowsGuestBootDiagnosticResult -Vm $Vm `
            -IntegrationServiceReader { @([pscustomobject]@{ Id = 'Microsoft:12345678-1234-1234-1234-123456789ABC\84EAAE65-2F2E-45F5-9BB5-0E857DC8EB47'; Name = 'Heartbeat'; Enabled = 'On'; PrimaryStatus = 2; SecondaryStatus = 0 }) } `
            -FirmwareReader { [pscustomobject]@{ SecureBoot = 'On'; BootOrder = @([pscustomobject]@{ BootType = 'Drive'; Device = [pscustomobject]@{ Type = 'Vhd' } }) } } `
            -HardDiskReader { @([pscustomobject]@{ ControllerType = 'SCSI'; ControllerNumber = 0; ControllerLocation = 0; Path = 'C:\disk.vhdx' }) } `
            -DvdReader { @() } `
            -VhdReader { [pscustomobject]@{ VhdFormat = 'VHDX'; VhdType = 'Dynamic'; Size = 32GB; FileSize = 4GB; MinimumSize = 3GB; LogicalSectorSize = 512; PhysicalSectorSize = 4096 } }

        $Result.secureBootEnabled | Should -BeTrue
        $Result.heartbeatEnabled | Should -BeTrue
        @($Result.diagnosticErrors) | Should -Not -Contain 'hyper-v-diagnostic-firmware-incomplete'
        @($Result.diagnosticErrors) | Should -Not -Contain 'hyper-v-diagnostic-integration-services-incomplete'
    }

    It 'returns bounded partial evidence when optional Hyper-V readers fail' {
        $Vm = [pscustomobject]@{
            Id = [Guid]'12345678-1234-1234-1234-123456789abc'
            Name = 'ccc-0123456789abcdef-linux-ci-01-11111111111111111111111111111111'
            State = 'Running'
            Uptime = [TimeSpan]::FromSeconds(30)
            Generation = 2
        }
        $Result = Get-HyperVWindowsGuestBootDiagnosticResult -Vm $Vm `
            -IntegrationServiceReader { throw 'private integration failure' } `
            -FirmwareReader { throw 'private firmware failure' } `
            -HardDiskReader { throw 'private disk failure' } `
            -DvdReader { throw 'private dvd failure' }

        $Result.ok | Should -BeTrue
        $Result.state | Should -Be 'Running'
        $Result.generation | Should -Be 2
        $Result.uptimeMs | Should -Be 30000
        $Result.diagnosticComplete | Should -BeFalse
        @($Result.diagnosticErrors) | Should -Be @(
            'hyper-v-diagnostic-integration-services-unavailable',
            'hyper-v-diagnostic-firmware-unavailable',
            'hyper-v-diagnostic-hard-disks-unavailable',
            'hyper-v-diagnostic-dvd-drives-unavailable'
        )
        ($Result | ConvertTo-Json -Depth 8) | Should -Not -Match 'private'
    }

    It 'returns bounded disk evidence when VHD inspection fails' {
        $Vm = [pscustomobject]@{
            Id = [Guid]'12345678-1234-1234-1234-123456789abc'
            Name = 'ccc-0123456789abcdef-linux-ci-01-11111111111111111111'
            State = 'Running'
            Uptime = [TimeSpan]::FromSeconds(30)
            Generation = 1
        }
        $Result = Get-HyperVWindowsGuestBootDiagnosticResult -Vm $Vm `
            -IntegrationServiceReader { @([pscustomobject]@{ Id = 'Microsoft:12345678-1234-1234-1234-123456789ABC\84EAAE65-2F2E-45F5-9BB5-0E857DC8EB47'; Name = 'Heartbeat'; Enabled = $true; PrimaryStatus = 2; SecondaryStatus = 0 }) } `
            -BiosReader { [pscustomobject]@{ StartupOrder = @('IDE') } } `
            -HardDiskReader { @([pscustomobject]@{ ControllerType = 'IDE'; ControllerNumber = 0; ControllerLocation = 0; Path = 'C:\secret-disk.vhdx' }) } `
            -DvdReader { @() } `
            -VhdReader { throw 'private VHD inspection failure' }

        $Result.ok | Should -BeTrue
        $Result.hardDiskCount | Should -Be 1
        $Result.hardDisks[0].controllerType | Should -Be 'ide'
        $Result.hardDisks[0].vhdFormat | Should -Be ''
        $Result.diagnosticComplete | Should -BeFalse
        @($Result.diagnosticErrors) | Should -Contain 'hyper-v-diagnostic-vhd-inspection-incomplete'
        ($Result | ConvertTo-Json -Depth 8) | Should -Not -Match 'private|secret-disk|C:\\'
    }

    It 'survives sparse VM and reader objects under strict mode' {
        $Vm = [pscustomobject]@{
            Id = [Guid]'12345678-1234-1234-1234-123456789abc'
            Name = 'ccc-0123456789abcdef-linux-ci-01-11111111111111111111111111111111'
        }
        $Result = Get-HyperVWindowsGuestBootDiagnosticResult -Vm $Vm `
            -IntegrationServiceReader { @([pscustomobject]@{}) } `
            -HardDiskReader { @([pscustomobject]@{}) } `
            -DvdReader { @() }

        $Result.ok | Should -BeTrue
        $Result.state | Should -Be 'Unknown'
        $Result.generation | Should -BeNullOrEmpty
        $Result.diagnosticComplete | Should -BeFalse
        @($Result.diagnosticErrors) | Should -Contain 'hyper-v-diagnostic-vm-observation-incomplete'
        @($Result.diagnosticErrors) | Should -Contain 'hyper-v-diagnostic-integration-services-incomplete'
        @($Result.diagnosticErrors) | Should -Contain 'hyper-v-diagnostic-hard-disks-incomplete'
    }

    It 'contains throwing CIM-style property getters without leaking their errors' {
        $Vm = [pscustomobject]@{
            Id = [Guid]'12345678-1234-1234-1234-123456789abc'
            Name = 'ccc-0123456789abcdef-linux-ci-01-11111111111111111111111111111111'
            State = 'Running'
            Generation = 2
        }
        $Vm | Add-Member -MemberType ScriptProperty -Name Uptime -Value { throw 'private uptime failure' }
        $Service = [pscustomobject]@{
            Id = 'Microsoft:12345678-1234-1234-1234-123456789ABC\84EAAE65-2F2E-45F5-9BB5-0E857DC8EB47'
            Name = 'Heartbeat'
            PrimaryStatus = 2
            SecondaryStatus = 0
        }
        $Service | Add-Member -MemberType ScriptProperty -Name Enabled -Value { throw 'private service failure' }
        $Firmware = [pscustomobject]@{ SecureBoot = $true }
        $Firmware | Add-Member -MemberType ScriptProperty -Name BootOrder -Value { throw 'private firmware failure' }
        $Disk = [pscustomobject]@{}
        $Disk | Add-Member -MemberType ScriptProperty -Name ControllerType -Value { throw 'private disk failure' }
        $IntegrationServiceReader = { param($TargetVm) @($Service) }.GetNewClosure()
        $FirmwareReader = { param($TargetVm) $Firmware }.GetNewClosure()
        $HardDiskReader = { param($TargetVm) @($Disk) }.GetNewClosure()

        $Result = Get-HyperVWindowsGuestBootDiagnosticResult -Vm $Vm `
            -IntegrationServiceReader $IntegrationServiceReader `
            -FirmwareReader $FirmwareReader `
            -HardDiskReader $HardDiskReader `
            -DvdReader { @() }

        $Result.ok | Should -BeTrue
        $Result.diagnosticComplete | Should -BeFalse
        @($Result.diagnosticErrors) | Should -Contain 'hyper-v-diagnostic-vm-observation-incomplete'
        @($Result.diagnosticErrors) | Should -Contain 'hyper-v-diagnostic-integration-services-incomplete'
        @($Result.diagnosticErrors) | Should -Contain 'hyper-v-diagnostic-firmware-incomplete'
        @($Result.diagnosticErrors) | Should -Contain 'hyper-v-diagnostic-hard-disks-incomplete'
        ($Result | ConvertTo-Json -Depth 8) | Should -Not -Match 'private'
    }

    It 'accepts only the heartbeat service of the machine' {
        $Vm = [pscustomobject]@{
            Id = [Guid]'12345678-1234-1234-1234-123456789abc'
            Name = 'vm'
            State = 'Running'
            Uptime = [TimeSpan]::FromSeconds(30)
            Generation = 1
        }
        $Result = Get-HyperVWindowsGuestBootDiagnosticResult -Vm $Vm `
            -IntegrationServiceReader { @([pscustomobject]@{ Id = 'Microsoft:12345678-1234-1234-1234-123456789ABC\9F8233AC-BE49-4C79-8EE3-E7E1985B2077'; Name = 'Shutdown'; Enabled = $true; PrimaryStatus = 2; SecondaryStatus = 0 }) } `
            -BiosReader { [pscustomobject]@{ StartupOrder = @('IDE') } } `
            -HardDiskReader { @() } `
            -DvdReader { @() }
        $Result.ok | Should -BeTrue
        $Result.heartbeatPrimaryStatus | Should -BeNullOrEmpty
    }
}
