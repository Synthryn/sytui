# Runs on the Windows desktop inside the scratch directory. Starts a headless WezTerm
# mux server on a socket in this directory, spawns the probe in a pane (a ConPTY
# program), waits for it, then stops exactly the processes this script started.
param([int]$WaitSeconds = 25)
$ErrorActionPreference = "Stop"
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$wezterm = "C:\Program Files\WezTerm\wezterm.exe"
$before = @(Get-CimInstance Win32_Process -Filter "Name='wezterm-mux-server.exe'" | ForEach-Object { [uint32]$_.ProcessId })
$server = Start-Process -FilePath "C:\Program Files\WezTerm\wezterm-mux-server.exe" `
  -ArgumentList @("--config-file", "$dir\wezterm.lua") -PassThru -WindowStyle Hidden `
  -RedirectStandardOutput "$dir\mux.out" -RedirectStandardError "$dir\mux.err"
Start-Sleep -Seconds 3
# Without this the client would look for the default socket and spawn its own server.
$env:WEZTERM_UNIX_SOCKET = "$dir\mux.sock"
$node = (Get-Command node).Source
$pane = & $wezterm --config-file "$dir\wezterm.lua" cli --prefer-mux spawn --new-window --cwd $dir -- $node "$dir\conpty-probe.js"
Start-Sleep -Seconds $WaitSeconds
& $wezterm --config-file "$dir\wezterm.lua" cli --prefer-mux send-text --pane-id $pane --no-paste q
Start-Sleep -Seconds 2
$started = @(Get-CimInstance Win32_Process -Filter "Name='wezterm-mux-server.exe'" |
  Where-Object { $before -notcontains [uint32]$_.ProcessId } | ForEach-Object { [uint32]$_.ProcessId })
foreach ($id in $started) { & taskkill /PID $id /T /F | Out-Null }
if (-not $server.HasExited) { & taskkill /PID $server.Id /T /F | Out-Null }
Write-Output "pane=$pane started=$($started -join ',')"
