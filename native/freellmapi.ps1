# Chrome starts one process for each inference request. Stdout is reserved for its binary protocol.
$ErrorActionPreference = 'Stop'
$reader = [IO.BinaryReader]::new([Console]::OpenStandardInput())
$writer = [IO.BinaryWriter]::new([Console]::OpenStandardOutput())
$reply = $null
try {
    $length = $reader.ReadUInt32()
    if ($length -lt 2 -or $length -gt 4194304) { throw 'The chat request exceeds the local connector limit.' }
    $bytes = $reader.ReadBytes($length)
    if ($bytes.Length -ne $length) { throw 'The chat request was interrupted.' }
    $request = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    if ($request.messages.Count -ne 2 -or $request.messages[0].role -ne 'system' -or $request.messages[1].role -ne 'user') { throw 'Invalid chat request.' }
    $credentialFile = Join-Path $env:LOCALAPPDATA 'SmartBrowserAssistant/FreeLLMAPI/unified-key.xml'
    $credential = Import-Clixml -LiteralPath $credentialFile
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseProxy = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromMinutes(3)
    $client.DefaultRequestHeaders.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer', $credential.GetNetworkCredential().Password)
    # Some public models understand the JSON prompt but do not advertise response_format.
    $model = if ($request.model -eq 'auto:smart') { 'auto:smart' } else { 'auto:fast' }
    $payload = @{ model = $model; messages = $request.messages; stream = $false } | ConvertTo-Json -Depth 8 -Compress
    $body = [Net.Http.StringContent]::new($payload, [Text.Encoding]::UTF8, 'application/json')
    $response = $client.PostAsync('http://127.0.0.1:3001/v1/chat/completions', $body).GetAwaiter().GetResult()
    $result = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
    if (!$response.IsSuccessStatusCode -or $result.error) {
        $detail = switch ([int]$response.StatusCode) {
            401 { 'The gateway rejected the installed unified key.' }
            403 { 'The gateway denied access.' }
            429 { 'The available providers are rate limited. Try again later.' }
            404 { 'The upstream model is unavailable. Check the model list in the gateway dashboard.' }
            422 { 'The available models do not support this request.' }
            default { 'The gateway could not serve the request (HTTP ' + [int]$response.StatusCode + '). Check provider availability in its dashboard.' }
        }
        $reply = @{ status = [int]$response.StatusCode; error = $detail }
    } else {
        $reply = @{ status = 200; content = $result.choices[0].message.content }
    }
} catch {
    $cause = $_.Exception.GetBaseException()
    $detail = if ($cause -is [OperationCanceledException] -or $cause -is [TimeoutException]) { 'FreeLLMAPI did not finish within three minutes.' }
              elseif (!(Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'SmartBrowserAssistant/FreeLLMAPI/unified-key.xml'))) { 'The local gateway key has not been installed.' }
              else { 'Cannot read a reply from the local gateway. Check that FreeLLMAPI is running at 127.0.0.1:3001.' }
    $reply = @{ status = 0; error = $detail }
} finally {
    if ($client) { $client.Dispose() }
}
$bytes = [Text.Encoding]::UTF8.GetBytes(($reply | ConvertTo-Json -Depth 5 -Compress))
if ($bytes.Length -gt 1000000) { $bytes = [Text.Encoding]::UTF8.GetBytes('{"status":0,"error":"The AI reply exceeds the local connector limit."}') }
$writer.Write([uint32]$bytes.Length)
$writer.Write($bytes)
$writer.Flush()
