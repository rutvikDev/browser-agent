param(
    [ValidatePattern('^[a-p]{32}$')]
    [string]$ExtensionId
)

$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:LOCALAPPDATA 'SmartBrowserAssistant/OpenTabs'
$framework = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319'
$compiler = Join-Path $framework 'csc.exe'
if (!(Test-Path -LiteralPath $compiler)) {
    $framework = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319'
    $compiler = Join-Path $framework 'csc.exe'
}

New-Item -ItemType Directory -Path $folder -Force | Out-Null
$launcher = Join-Path $folder 'open-tabs.exe'
$source = Join-Path $PSScriptRoot 'open-tabs.cs'
$references = @(
    (Join-Path $framework 'System.Web.Extensions.dll')
    (Join-Path $framework 'WPF/UIAutomationClient.dll')
    (Join-Path $framework 'WPF/UIAutomationTypes.dll')
    (Join-Path $framework 'WPF/WindowsBase.dll')
)
& $compiler /nologo /target:winexe /optimize+ "/out:$launcher" ($references | ForEach-Object { "/reference:$_" }) $source
if ($LASTEXITCODE -ne 0) { throw 'Could not build the Windows tab connector.' }

if ($ExtensionId) {
    $manifest = Join-Path $folder 'native-host.json'
    $manifestJson = @{
        name = 'com.smartbrowser.open_tabs'
        description = 'Smart Browser Assistant Windows tab reader'
        path = $launcher
        type = 'stdio'
        allowed_origins = @("chrome-extension://$ExtensionId/")
    } | ConvertTo-Json
    [IO.File]::WriteAllText($manifest, $manifestJson, [Text.UTF8Encoding]::new($false))
    $registration = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.smartbrowser.open_tabs'
    New-Item -Path $registration -Force | Out-Null
    Set-Item -LiteralPath $registration -Value $manifest
    Write-Output 'Registered the Windows tab reader for Smart Browser Assistant.'
    return
}

$programs = [Environment]::GetFolderPath('Programs')
New-Item -ItemType Directory -Path $programs -Force | Out-Null
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut((Join-Path $programs 'Chrome Tab Titles.lnk'))
$shortcut.TargetPath = $launcher
$shortcut.WorkingDirectory = $folder
$shortcut.Description = 'Show tab titles from open browser windows on this desktop.'
$shortcut.Save()
Write-Output 'Installed Chrome Tab Titles in the Windows Start menu.'
