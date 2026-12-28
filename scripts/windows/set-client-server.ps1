[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateSet('AGT-001', 'AGT-002')][string]$AgentId,
    [Parameter(Mandatory = $true)][string]$ServerIP,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
$parsedAddress = $null
if ($ServerIP -notmatch '^\d{1,3}(\.\d{1,3}){3}$' -or
    -not [System.Net.IPAddress]::TryParse($ServerIP, [ref]$parsedAddress) -or
    $parsedAddress.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
    throw 'ServerIP must be an IPv4 address.'
}
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this Service configuration script in PowerShell as Administrator.'
}
$envPath = Join-Path $env:ProgramData 'EECP\service.env'
if (-not (Test-Path -LiteralPath $envPath)) { throw 'Service is not configured. Install it first; do not copy the Server .env.' }
$service = Get-Service -Name EECPAgentService -ErrorAction Stop
$text = [System.IO.File]::ReadAllText($envPath)
$ids = [regex]::Matches($text, '(?m)^[ \t]*EECP_AGENT_ID[ \t]*=[ \t]*([^\r\n]+)')
if ($ids.Count -ne 1 -or $ids[0].Groups[1].Value.Trim() -ne $AgentId) {
    throw "Installed Service Agent ID does not match $AgentId. Nothing changed."
}
$pattern = '(?m)^[ \t]*EECP_GATEWAY_URL[ \t]*=[^\r\n]*'
if ([regex]::Matches($text, $pattern).Count -ne 1) { throw 'Expected exactly one Gateway URL in service.env.' }
$newText = [regex]::Replace($text, $pattern, "EECP_GATEWAY_URL=wss://${ServerIP}:8443/ws/agents")
Write-Host "Agent: $AgentId; Gateway: wss://${ServerIP}:8443/ws/agents"
if ($CheckOnly) {
    Write-Host "Service: $($service.Status). No files or Service state changed."
    return
}
if ($newText -ne $text) {
    [System.IO.File]::WriteAllText($envPath, $newText, [System.Text.UTF8Encoding]::new($false))
    Restart-Service EECPAgentService
} elseif ($service.Status -ne 'Running') {
    Start-Service EECPAgentService
}
Get-Service EECPAgentService
