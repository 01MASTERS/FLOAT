param(
  [Parameter(Mandatory = $true)][string]$Id,
  [Parameter(Mandatory = $true)][string]$Title,
  [ValidateSet("running", "done", "failed", "cancelled")][string]$Status = "running",
  [double]$Progress = -1,
  [string]$Detail = ""
)

# The packaged (MSIX) FLOAT keeps its files in its own folder.
$cfgPath = @(
  (Join-Path $env:APPDATA "com.float.shell\bridge.json")
  (Join-Path $env:LOCALAPPDATA "Packages\FLOAT.Island_*\LocalCache\Roaming\com.float.shell\bridge.json")
) | Get-Item -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $cfgPath) {
  Write-Error "FLOAT hasn't been started on this PC yet."
  exit 1
}

$cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
$task = @{
  id = $Id
  title = $Title
  status = $Status
  detail = if ($Detail) { $Detail } else { $null }
  progress = if ($Progress -ge 0) { [Math]::Min(1.0, [Math]::Max(0.0, $Progress)) } else { $null }
}
$body = @{ task = $task } | ConvertTo-Json -Depth 4
Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:$($cfg.port)/api/tasks/sync" `
  -Headers @{ Authorization = "Bearer $($cfg.token)" } `
  -ContentType "application/json; charset=utf-8" `
  -Body ([Text.Encoding]::UTF8.GetBytes($body)) | Out-Null
