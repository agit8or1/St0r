# The app on a computer that has a backup server: connecting, starting a backup from the app, and the backups it lists.
# Also that installing the app again leaves a working client alone. UrBackup's own server runs on the same machine.
# CI only, on a throwaway runner: it installs software. Screenshots go to -Shots.
#
#   pwsh desktop/tests/windows-server.ps1 -Setup setup-known.exe -Server server.exe -Shots shots
# The installer must be built for this endpoint: the name, key and server below.
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Server, [Parameter(Mandatory)][string]$Shots)
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'This test installs software; it only runs in CI.' }
New-Item -ItemType Directory -Force $Shots | Out-Null
$Setup = (Resolve-Path $Setup).Path
$Server = (Resolve-Path $Server).Path
. "$PSScriptRoot/windows-common.ps1"
trap { Report-Failure $_; Report-Connection; exit 1 }
$name = 'CI PC'; $key = 'ciKey12345'
$settings = "$urbackup\urbackup\data\settings.cfg"

function Run-Setup([string[]]$options = @()) {
  $p = Start-Process $Setup -ArgumentList (@('/S') + $options) -PassThru
  if (-not $p.WaitForExit(300000)) { throw 'FAILED: the installer did not finish in 5 minutes' }
  Check ($p.ExitCode -eq 0) "the installer succeeds ($options)"
}
# Windows refuses to stop a service that is still starting.
function Stop-Client { Wait-For { try { Stop-Service UrBackupClientBackend; $true } catch { $false } } 'the UrBackup service stops' 90 }
function Service-Id { (Get-CimInstance Win32_Service -Filter "Name='UrBackupClientBackend'").ProcessId }
# What the client's service says, asked the way the app asks.
function Ask([string]$command) {
  $pw = (Get-Content -Raw "$urbackup\pw.txt").Trim()
  $c = New-Object Net.Sockets.TcpClient('127.0.0.1', 35623)
  try {
    $c.ReceiveTimeout = 15000; $s = $c.GetStream(); $b = [Text.Encoding]::UTF8.GetBytes("$command#pw=$pw")
    $s.Write([BitConverter]::GetBytes([int]$b.Length), 0, 4); $s.Write($b, 0, $b.Length)
    $r = New-Object IO.BinaryReader($s); $n = $r.ReadInt32(); return [Text.Encoding]::UTF8.GetString($r.ReadBytes($n))
  } finally { $c.Dispose() }
}
function Status { Ask 'STATUS DETAIL' | ConvertFrom-Json }
function Api([string]$action, [hashtable]$body = @{}) {
  if ($script:session) { $body.ses = $script:session }
  Invoke-RestMethod "http://127.0.0.1:55414/x?a=$action" -Method Post -Body $body -TimeoutSec 20
}
# For a failure: what the client and the server say about their connection.
function Report-Connection {
  try { Write-Host "client: $(Status | ConvertTo-Json -Compress -Depth 4)" } catch { Write-Host "client: $_" }
  try {
    $c = (Api 'status').status | Select-Object name, online, status, ip, client_version_string, lastseen
    Write-Host "server: $($c | ConvertTo-Json -Compress)"
    (Api 'livelog' @{ clientid = 0; lastid = 0 }).logdata | Select-Object -Last 60 | ForEach-Object { Write-Host "server log: $($_.msg)" }
  } catch { Write-Host "server: $_" }
  Get-Content "$urbackup\debug.log" -Tail 40 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "client log: $_" }
  Write-Host "ports: $((Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -in 35621, 35622, 35623, 55413, 55414, 55415).LocalPort -join ' ')"
}
# Blue (2563eb) marks a button that can be used, see pages.h.
function Can-Start { Click 100 214; $b = Shot 'now'; $c = Pixel $b 290 237; $b.Dispose(); $c -eq '2563eb' }
# The first row of the list on the Restore page ends in a blue arrow; a message in its place has none. Font smoothing
# changes the exact colour, so any clearly blue pixel counts.
function Lists-Backup([string]$shot) {
  Click 100 262; Start-Sleep -Seconds 2
  $b = Shot $shot; $found = $false
  for ($x = 900; $x -lt 924 -and -not $found; $x++) { for ($y = 151; $y -lt 175; $y++) { $px, $py = Point $x $y; $c = $b.GetPixel($px, $py); if ($c.B - $c.R -gt 60) { $found = $true; break } } }
  $b.Dispose(); return $found
}

# A client of this endpoint, just started, with no server answering yet.
Run-Setup
Wait-For { Test-Path "$urbackup\pw.txt" } 'the UrBackup client wrote its access file'
Stop-Client
New-Item -ItemType Directory -Force (Split-Path $settings) | Out-Null
Set-Content $settings "internet_mode_enabled=true`ninternet_server=127.0.0.1`ninternet_server_port=55415`ninternet_authkey=$key`ncomputername=$name`n" -NoNewline
Start-Service UrBackupClientBackend
Wait-For { try { (Status).internet_status -eq 'wait_local' } catch { $false } } 'the client waits before it connects, as after every start'
Start-App
Wait-For { (Window) -ne [IntPtr]::Zero } 'the app opens its window' 20
Start-Sleep -Seconds 4
(Shot '1-connecting').Dispose()
Check (-not (Can-Start)) 'backups cannot be started while connecting'
Check (-not (Lists-Backup '2-connecting-restore')) 'no backups are listed while connecting'

# The server, with this endpoint and a small folder to back up.
New-Item -ItemType Directory -Force C:\ci-data, C:\ci-backups | Out-Null
Set-Content C:\ci-data\hello.txt 'hello'
$p = Start-Process $Server -ArgumentList '/S' -PassThru
if (-not $p.WaitForExit(300000)) { throw 'FAILED: the server installer did not finish in 5 minutes' }
Wait-For { try { $script:session = (Api 'login').session; [bool]$script:session } catch { $false } } 'the UrBackup server answers' 120
# As on a St0r server: endpoints connect over the internet.
$general = Api 'settings' @{ sa = 'general_save'; backupfolder = 'C:\ci-backups'; internet_mode_enabled = 'true'; internet_server = '127.0.0.1'; internet_server_port = 55415
  # Negative intervals turn automatic backups off: the only one is the one started in the app.
  update_freq_incr = -18000; update_freq_full = -2592000; update_freq_image_incr = -604800; update_freq_image_full = -5184000 }
Check ($general.saved_ok) 'the server has a backup folder and internet mode is on'
$added = Api 'add_client' @{ clientname = $name }
Write-Host "add_client: id $($added.new_clientid)"
$id = $added.new_clientid
$saved = Api 'settings' @{ sa = 'clientsettings_save'; t_clientid = $id; internet_authkey = $key; 'internet_authkey.use' = 2
  default_dirs = 'C:\ci-data'; 'default_dirs.use' = 2 }
Check ($saved.saved_ok) 'the endpoint is set up on the server'

$script:said = ''
Wait-For { $s = Status; $now = "$($s.internet_connected) $($s.internet_status) channels: $($s.servers.Count)"
  if ($now -ne $script:said) { Write-Host "$(Get-Date -Format T) client: $now"; $script:said = $now }
  $s.servers.Count -gt 0 } 'the client has a command channel' 420
Wait-For { Can-Start } 'backups can be started in the app' 60
(Shot '3-ready').Dispose()

# Start one in the app: the button, then Yes in its question.
function Backups { @((Api 'backups' @{ sa = 'backups'; clientid = $id }).backups | Where-Object { $_ }) }
Start-Sleep -Seconds 15
Check ((Backups).Count -eq 0 -and (Status).running_processes.Count -eq 0) 'the server starts no backup by itself'
Click 420 237
Wait-For { [Win]::FindWindowW('#32770', 'Full file backup') -ne [IntPtr]::Zero } 'the app asks before it starts a backup' 10
[void][Win]::PostMessageW([Win]::FindWindowW('#32770', 'Full file backup'), 0x111, [IntPtr]6, [IntPtr]0)
Start-Sleep -Seconds 3; (Shot '4-started').Dispose()
Wait-For { (Backups).Count -gt 0 -and (Status).running_processes.Count -eq 0 } 'the backup started in the app finished on the server' 300
Wait-For { Lists-Backup '5-restore-listed' } 'the app lists the backup' 90
Click 100 166; Start-Sleep -Seconds 2; (Shot '6-overview').Dispose()
Click 100 358; Start-Sleep -Seconds 2; (Shot '7-settings').Dispose()

# Installing the app again, as an update: the client keeps running, keeps its settings, and still opens its backups.
Write-Host "settings.cfg: $((Get-Content $settings | Where-Object { $_ -match '^(computername|internet_server|internet_server_port)=' }) -join '; ')"
$before = Service-Id
Run-Setup
Check ((Service-Id) -eq $before -and $before) 'the client kept running while the app was updated'
Check ((Status).servers.Count -gt 0) 'it is still connected to the server'
Start-App
Wait-For { (Window) -ne [IntPtr]::Zero } 'the app opens again' 20
Wait-For { Lists-Backup '8-after-update' } 'the app still lists the earlier backup' 60

# Another endpoint's settings are never kept, and neither is a client the user wants reinstalled.
Run-Setup @('/REINSTALL=1')
Check ((Service-Id) -ne $before) 'the client is replaced when asked to'
Check (-not (Test-Path $settings) -or -not (Select-String -Quiet -SimpleMatch $key $settings)) 'its old settings are gone'
Wait-For { Test-Path "$urbackup\pw.txt" } 'the new client wrote its access file'
Stop-Client
New-Item -ItemType Directory -Force (Split-Path $settings) | Out-Null
Set-Content $settings "internet_server=127.0.0.1`ninternet_authkey=$($key.ToUpper())`ncomputername=$name`n" -NoNewline
Start-Service UrBackupClientBackend
$other = Service-Id
Run-Setup
Check ((Service-Id) -ne $other) 'a client with another key is replaced'
Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000 } -ErrorAction SilentlyContinue |
  Where-Object { $_.Message -match 'St0r-Desktop' } | ForEach-Object { throw "FAILED: crash recorded: $($_.Message)" }
Write-Host 'All checks passed.'
