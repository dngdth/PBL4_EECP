[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateCount(2, 2)]
    [string[]]$ClientIPs,
    [string]$ServerIP = '',
    [switch]$Build,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $projectRoot

function Assert-IPv4([string]$Address) {
    $parsedAddress = $null
    if ($Address -notmatch '^\d{1,3}(\.\d{1,3}){3}$' -or
        -not [System.Net.IPAddress]::TryParse($Address, [ref]$parsedAddress) -or
        $parsedAddress.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or
        [System.Net.IPAddress]::IsLoopback($parsedAddress)) {
        throw "Invalid LAN IPv4 address: $Address"
    }
}

if (-not $ServerIP) {
    $addresses = @(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } |
        ForEach-Object { $_.IPv4Address.IPAddress } | Sort-Object -Unique)
    if ($addresses.Count -ne 1) {
        throw "Cannot select one Server IP. Run again with -ServerIP <LAN_IP>. Candidates: $($addresses -join ', ')"
    }
    $ServerIP = $addresses[0]
}
Assert-IPv4 $ServerIP
foreach ($address in $ClientIPs) { Assert-IPv4 $address }
if (@($ClientIPs | Sort-Object -Unique).Count -ne 2 -or $ClientIPs -contains $ServerIP) {
    throw 'Supply two different Client IPs, neither equal to the Server IP.'
}
if (-not (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -eq $ServerIP })) {
    throw "Server IP is not assigned to this computer: $ServerIP"
}
foreach ($command in @('docker', 'openssl', 'uv')) {
    if (-not (Get-Command $command -ErrorAction SilentlyContinue)) { throw "$command is not in PATH." }
}
foreach ($file in @('.env', 'local-secrets\ca.crt', 'local-secrets\ca.key')) {
    if (-not (Test-Path -LiteralPath $file)) { throw "Required existing file is missing: $file. Do not regenerate the Root CA." }
}
$composeArgs = @('compose', '-f', 'compose.yaml', '-f', 'compose.gateway-server.yaml', '--profile', 'gateway')
& docker @composeArgs config --quiet
if ($LASTEXITCODE -ne 0) { throw 'Invalid Compose configuration.' }

$needsCertificate = -not ((Test-Path 'local-secrets\gateway.crt') -and (Test-Path 'local-secrets\gateway.key'))
if (-not $needsCertificate) {
    $subjectAltNames = (& openssl x509 -in local-secrets/gateway.crt -noout -ext subjectAltName | Out-String)
    if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect existing Gateway certificate.' }
    $needsCertificate = $subjectAltNames -notmatch ('IP Address:' + [regex]::Escape($ServerIP) + '(?=,|\s|$)')
    & openssl x509 -in local-secrets/gateway.crt -noout -checkend 86400 | Out-Null
    if ($LASTEXITCODE -ne 0) { $needsCertificate = $true }
}
Write-Host "Server IP: $ServerIP"
Write-Host "Allowed Client IPs: $($ClientIPs -join ', ')"
Write-Host "Gateway certificate renewal needed: $needsCertificate"
if ($CheckOnly) {
    Write-Host 'Preflight complete. No certificates, Firewall rules or containers changed.'
    return
}
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this Server script in PowerShell as Administrator.'
}
& docker info --format '{{.ServerVersion}}' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Open Docker Desktop and wait for its engine, then run this script again.' }
if ($needsCertificate) {
    & (Join-Path $PSScriptRoot 'generate-gateway-certs.ps1') -OutputDir 'local-secrets' -ServerIPs @($ServerIP)
}

$envPath = Join-Path $projectRoot '.env'
$envText = [System.IO.File]::ReadAllText($envPath)
$gatewayPattern = '(?m)^EECP_GATEWAY_URL=[^\r\n]*'
if ([regex]::Matches($envText, $gatewayPattern).Count -ne 1) { throw 'Expected exactly one EECP_GATEWAY_URL in .env.' }
$envText = [regex]::Replace($envText, $gatewayPattern, "EECP_GATEWAY_URL=wss://${ServerIP}:8443/ws/agents")
[System.IO.File]::WriteAllText($envPath, $envText, [System.Text.UTF8Encoding]::new($false))

$ruleArgs = @{
    Name = 'EECP-LAN-Clients'; Direction = 'Inbound'; Action = 'Allow';
    Profile = 'Any'; Protocol = 'TCP'; LocalPort = @(3000, 8443); RemoteAddress = $ClientIPs
}
if (Get-NetFirewallRule -Name 'EECP-LAN-Clients' -ErrorAction SilentlyContinue) {
    Set-NetFirewallRule @ruleArgs -Enabled True | Out-Null
} else {
    New-NetFirewallRule @ruleArgs -DisplayName 'EECP Server - two LAN clients' | Out-Null
}
$upArgs = @('up', '-d')
if ($Build) { $upArgs += '--build' }
& docker @composeArgs @upArgs
if ($LASTEXITCODE -ne 0) { throw 'Could not start the Server stack.' }

$apiReady = $false
for ($attempt = 0; $attempt -lt 45; $attempt++) {
    try {
        $health = Invoke-RestMethod 'http://127.0.0.1:8000/health' -TimeoutSec 3
        if ($health.status -eq 'ok') { $apiReady = $true; break }
    } catch { }
    Start-Sleep -Seconds 1
}
if (-not $apiReady) { throw 'Backend is not ready. Inspect docker compose logs api.' }
# Reload mounted TLS files and nginx upstream addresses after API startup.
& docker @composeArgs up -d --no-deps --force-recreate gateway-backend-tls local-gateway web
if ($LASTEXITCODE -ne 0) { throw 'Could not refresh Gateway/Web containers.' }
$gatewayCheck = @'
import json, ssl, sys, time, urllib.request
context = ssl.create_default_context(cafile='local-secrets/ca.crt')
url = 'https://' + sys.argv[1] + ':8443/health'
for attempt in range(35):
    try:
        with urllib.request.urlopen(url, context=context, timeout=3) as response:
            health = json.load(response)
        if health['backend_uplink_status'] == 'ONLINE':
            print('Gateway uplink: ONLINE; connected clients:', health['connected_agent_count'])
            break
    except OSError:
        pass
    time.sleep(1)
else:
    raise SystemExit('Gateway not ready. Inspect local-gateway and gateway-backend-tls logs.')
'@
& uv run python -c $gatewayCheck $ServerIP
if ($LASTEXITCODE -ne 0) { throw 'Gateway verification failed.' }
Write-Host "Dashboard: http://${ServerIP}:3000/workstations"
Write-Host "Use ServerIP=$ServerIP on BOTH Client computers."
