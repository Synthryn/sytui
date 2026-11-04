# Runs on the Windows desktop inside the scratch directory. Starts one WezTerm GUI
# connected to the app host through WezTerm's own SSH client (no ConPTY in the
# graphics path), waits, then stops exactly the wezterm-gui processes this script
# started. Processes that were already running are never touched.
param(
  [Parameter(Mandatory = $true)][string]$RemoteCommand,
  [int]$WaitSeconds = 20
)
$ErrorActionPreference = "Stop"
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$gui = "C:\Program Files\WezTerm\wezterm-gui.exe"
$before = @(Get-CimInstance Win32_Process -Filter "Name='wezterm-gui.exe'" | ForEach-Object { [uint32]$_.ProcessId })
$env:WEZTERM_LOG = "wezterm_gui=info"
$arguments = @("--config-file", "$dir\wezterm.lua", "connect", "app") + ($RemoteCommand -split " ")
$launcher = Start-Process -FilePath $gui -ArgumentList $arguments -PassThru -WindowStyle Hidden `
  -RedirectStandardOutput "$dir\gui.out" -RedirectStandardError "$dir\gui.err"
$seen = @{}
$session = -1
function Get-Started {
  @(Get-CimInstance Win32_Process -Filter "Name='wezterm-gui.exe'" |
    Where-Object { $before -notcontains [uint32]$_.ProcessId } | ForEach-Object { [uint32]$_.ProcessId })
}
# The window closes by itself when the app exits; stop waiting then.
for ($i = 0; $i -lt $WaitSeconds; $i++) {
  Start-Sleep -Seconds 1
  $now = Get-Started
  foreach ($id in $now) {
    if (-not $seen.ContainsKey($id)) { $seen[$id] = $true; $session = (Get-Process -Id $id).SessionId }
  }
  if ($seen.Count -gt 0 -and $now.Count -eq 0) { break }
}
foreach ($id in (Get-Started)) { & taskkill /PID $id /T /F | Out-Null }
if (-not $launcher.HasExited) { & taskkill /PID $launcher.Id /T /F | Out-Null }
Start-Sleep -Milliseconds 300
foreach ($log in "gui.err", "gui.out") { Get-Content "$dir\$log" -ErrorAction SilentlyContinue | Select-Object -First 20 }
Write-Output "started=$($seen.Keys -join ',') session=$session"
