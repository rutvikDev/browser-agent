param(
    [Parameter(Mandatory)]
    [pscredential]$GatewayLogin
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
$manifest = Get-Content -LiteralPath (Join-Path $dist 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable
$name = 'Smart-Browser-Assistant-' + $manifest.version + '-Ready'
$folder = Join-Path $root $name
if (Test-Path -LiteralPath $folder) { throw "Choose another location for the existing $name folder first." }
$local = 'http://127.0.0.1:3001'
$public = 'https://hyperploid-serina-glamorously.ngrok-free.dev'
$login = Invoke-RestMethod -Uri ($local + '/api/auth/login') -Method Post -ContentType 'application/json' -Body (@{
    email = $GatewayLogin.UserName
    password = $GatewayLogin.GetNetworkCredential().Password
} | ConvertTo-Json)
$profile = Invoke-RestMethod -Uri ($local + '/api/client-profiles') -Method Post -ContentType 'application/json' -Headers @{
    Authorization = 'Bearer ' + $login.token
} -Body (@{ name = $name } | ConvertTo-Json)
if (!$profile.key -or !$profile.key.StartsWith('sk-cp-')) { throw 'FreeLLMAPI did not issue a client profile key.' }
$response = Invoke-RestMethod -Uri ($public + '/v1/chat/completions') -Method Post -ContentType 'application/json' -Headers @{
    Authorization = 'Bearer ' + $profile.key
    'ngrok-skip-browser-warning' = '1'
} -Body '{"model":"auto:fast","messages":[{"role":"user","content":"Reply with OK."}]}'
if (!$response.choices[0].message.content) { throw 'The remote gateway returned no model reply.' }
New-Item -ItemType Directory -Path $folder | Out-Null
Copy-Item -Path (Join-Path $dist '*') -Destination $folder -Recurse
@{ key = $profile.key } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $folder 'managed-gateway.json') -Encoding utf8NoBOM
$manifest.host_permissions = @($public + '/*')
$manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $folder 'manifest.json') -Encoding utf8NoBOM
Compress-Archive -LiteralPath $folder -DestinationPath ($folder + '.zip')
Write-Output "Created $folder.zip using FreeLLMAPI client profile $($profile.id)."
