[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('AGT-001', 'AGT-002')][string]$AgentId,
    [Parameter(Mandatory = $true)][string]$ServerIP,
    [string]$TokenFile = '',
    [string]$CaFile = '',
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $projectRoot
$parsedAddress = $null
if ($ServerIP -notmatch '^\d{1,3}(\.\d{1,3}){3}$' -or
    -not [System.Net.IPAddress]::TryParse($ServerIP, [ref]$parsedAddress) -or
    $parsedAddress.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
    throw 'ServerIP must be an IPv4 address.'
}
if (-not $TokenFile) {
    $TokenFile = @("$AgentId.gateway-token", "local-secrets\$AgentId.gateway-token", "EECP-$AgentId\$AgentId.gateway-token") |
        Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $CaFile) {
    $CaFile = @('ca.crt', 'local-secrets\ca.crt', "EECP-$AgentId\ca.crt",
        "$env:ProgramData\EECP\certs\ca.crt", "$env:ProgramData\EECP\certs\gateway-ca.crt",
        "$env:ProgramData\EECP-Client\gateway-ca.crt") |
        Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $TokenFile -or -not $CaFile) { throw 'Missing Client token or CA. Supply -TokenFile and -CaFile, or restore the original files.' }
$tokenPath = (Resolve-Path -LiteralPath $TokenFile).Path
$caPath = (Resolve-Path -LiteralPath $CaFile).Path
$token = [System.IO.File]::ReadAllText($tokenPath).Trim()
if ($token.Length -lt 16) { throw 'Agent token is empty or invalid.' }
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) { throw 'uv is not in PATH.' }
if (-not $CheckOnly) {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Open a REGULAR PowerShell for Agent Client. Use Administrator only for the Service configuration step.'
    }
    $service = Get-Service EECPAgentService -ErrorAction Stop
    if ($service.Status -ne 'Running') { throw 'Start EECPAgentService using set-client-server.ps1 first.' }
    $running = @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq 'python.exe' -and $_.CommandLine -match '-m\s+agent\.client\.main'
    })
    if ($running.Count -gt 0) { throw "Agent Client is already running (PIDs: $($running.ProcessId -join ', ')). Use Ctrl+C in its terminal before starting another." }
}
$env:EECP_AGENT_ID = $AgentId
$env:EECP_GATEWAY_URL = "wss://${ServerIP}:8443/ws/agents"
$env:EECP_GATEWAY_CA_FILE = $caPath
$env:EECP_AGENT_GATEWAY_TOKEN = $token
$env:EECP_ENVIRONMENT = 'production-like'
$env:EECP_POLICY_MODE = 'enforce'
$env:EECP_GATEWAY_ALLOW_PLAINTEXT_WS = 'false'
Remove-Item Env:\EECP_LOCAL_SECURITY_EVENT_TOKEN -ErrorAction SilentlyContinue
Remove-Item Env:\EECP_LOCAL_SECURITY_EVENT_TOKEN_PATH -ErrorAction SilentlyContinue
Write-Host "Agent: $AgentId; Gateway: $env:EECP_GATEWAY_URL"
$tlsCheck = @'
import json, os, ssl, urllib.request
url = os.environ['EECP_GATEWAY_URL'].replace('wss://', 'https://').replace('/ws/agents', '/health')
context = ssl.create_default_context(cafile=os.environ['EECP_GATEWAY_CA_FILE'])
with urllib.request.urlopen(url, context=context, timeout=10) as response:
    health = json.load(response)
print('Gateway TLS verified; backend uplink:', health['backend_uplink_status'])
if health['backend_uplink_status'] != 'ONLINE':
    raise SystemExit('Gateway uplink is not ONLINE. Check the Server before starting Client.')
'@
& uv run python -c $tlsCheck
if ($LASTEXITCODE -ne 0) { throw 'Gateway TLS/connection check failed. Check Server IP, Firewall and CA.' }
if ($CheckOnly) {
    & uv run python -m agent.client.main --check
} else {
    & uv run python -u -m agent.client.main
}
if ($LASTEXITCODE -ne 0) { throw 'Agent Client exited with an error. Read the output above.' }
