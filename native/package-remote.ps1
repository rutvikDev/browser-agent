param(
    [string]$OutputDirectory = (Split-Path -Parent $PSScriptRoot)
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
$manifest = Get-Content -LiteralPath (Join-Path $dist 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable
$name = 'Smart-Browser-Assistant-' + $manifest.version + '-Ready'
$folder = Join-Path $OutputDirectory $name
$archive = $folder + '.zip'
if ((Test-Path -LiteralPath $folder) -or (Test-Path -LiteralPath $archive)) {
    throw "Choose another output directory. $name already exists."
}
New-Item -ItemType Directory -Path $folder | Out-Null
Copy-Item -Path (Join-Path $dist '*') -Exclude 'local-schedule-token.txt' -Destination $folder -Recurse
Compress-Archive -LiteralPath $folder -DestinationPath $archive
Write-Output "Created $archive."
