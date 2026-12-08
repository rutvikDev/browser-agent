param([Parameter(Mandatory)][ValidatePattern('^[a-p]{32}$')][string]$ExtensionId, [switch]$UpdateKey)
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:LOCALAPPDATA 'SmartBrowserAssistant/FreeLLMAPI'
[IO.Directory]::CreateDirectory($folder) | Out-Null
$keyFile = Join-Path $folder 'unified-key.xml'
if ($UpdateKey -or !(Test-Path -LiteralPath $keyFile)) {
    $secret = Read-Host 'FreeLLMAPI unified key' -AsSecureString
    if (!$secret.Length) { throw 'Enter the unified key from the local gateway dashboard.' }
    [pscredential]::new('FreeLLMAPI', $secret) | Export-Clixml -LiteralPath $keyFile
}
$launcher = Join-Path $folder 'connector.cmd'
$shellPath = (Get-Command pwsh.exe).Source
$scriptPath = (Resolve-Path (Join-Path $PSScriptRoot 'freellmapi.ps1')).Path
('@echo off', ('"' + $shellPath + '" -NoLogo -NoProfile -NonInteractive -File "' + $scriptPath + '"')) | Set-Content -LiteralPath $launcher -Encoding ascii
$manifest = Join-Path $folder 'native-host.json'
@{ name='com.smartbrowser.freellmapi'; description='Smart Browser local FreeLLMAPI connector'; path=$launcher; type='stdio'; allowed_origins=@("chrome-extension://$ExtensionId/") } |
    ConvertTo-Json | Set-Content -LiteralPath $manifest -Encoding utf8NoBOM
$registration = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.smartbrowser.freellmapi'
New-Item -Path $registration -Force | Out-Null
Set-Item -LiteralPath $registration -Value $manifest
