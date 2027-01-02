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
  Get-ChildItem ([Environment]::GetFolderPath('MyDocuments')) -Recurse -ErrorAction SilentlyContinue | Select-Object -First 30 | ForEach-Object { Write-Host "documents: $($_.FullName) $($_.Length)" }
  Get-Content "$urbackup\debug.log" -Tail 40 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "client log: $_" }
  Get-Content "$env:RUNNER_TEMP\history\*.log" -Tail 20 -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "history: $_" }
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
# Large enough to see the backup's progress. Random, so that it cannot be compressed away.
$random = New-Object byte[] (64MB); $f = [IO.File]::Create('C:\ci-data\large.bin')
foreach ($i in 1..24) { [Security.Cryptography.RandomNumberGenerator]::Fill($random); $f.Write($random, 0, $random.Length) }; $f.Dispose()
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
Start-Sleep -Seconds 1; Click 100 166
# The bar on the Overview page fills from its left end.
$script:seen = @()
Wait-For { $s = Status; if ($s.running_processes.Count) { $script:seen += ($s.running_processes[0] | ConvertTo-Json -Compress) }
  $b = Shot '4-progress'; $c = Pixel $b 271 483; $b.Dispose(); $c -eq '2563eb' -or $c -eq '225ad6' } 'the app shows the progress of the backup' 200
$script:seen | Select-Object -Last 3 | ForEach-Object { Write-Host "client reported: $_" }
Wait-For { (Backups).Count -gt 0 -and (Status).running_processes.Count -eq 0 } 'the backup started in the app finished on the server' 300
Wait-For { Lists-Backup '5-restore-listed' } 'the app lists the backup' 90

# UrBackup gives Windows groups their access tokens during the first backup, which is therefore not open to members of
# "Users" yet. The app says so. The second backup has them.
Click 500 160; Start-Sleep -Seconds 4; (Shot '5-first-opened').Dispose()
Check ((Ask 'START BACKUP INCR') -eq 'OK') 'a second backup starts'
Wait-For { (Backups).Count -eq 2 -and (Status).running_processes.Count -eq 0 } 'the second backup finished' 200
Click 100 262; Click 893 89; Start-Sleep -Seconds 5; (Shot '5-two-listed').Dispose()

# Open that one, go into its folder, choose the file, and restore it: first as a copy, then over the changed original.
function Answer([string]$title) {
  Wait-For { [Win]::FindWindowW('#32770', $title) -ne [IntPtr]::Zero } "the app asks: $title" 15
  (Shot ("question-" + $title.Replace(' ', '-'))).Dispose()
  [void][Win]::PostMessageW([Win]::FindWindowW('#32770', $title), 0x111, [IntPtr]6, [IntPtr]0)
}
function Open-File([string]$shot) {
  Click 100 262; Start-Sleep -Seconds 2
  Click 500 160; Start-Sleep -Seconds 4; (Shot "$shot-opened").Dispose()
  Click 500 206; Start-Sleep -Seconds 4; (Shot "$shot-folder").Dispose()
  Click 500 206; Start-Sleep -Seconds 1; (Shot "$shot-file").Dispose()
}
$documents = [Environment]::GetFolderPath('MyDocuments'); New-Item -ItemType Directory -Force $documents | Out-Null
Set-Content C:\ci-data\hello.txt 'changed since'
Open-File '5a'
Click 413 567; Answer 'Restore a copy'
function Copies { @(Get-ChildItem $documents -Directory -Filter 'St0r restore *' | Get-ChildItem -Recurse -File) }
Wait-For { (Copies).Count -gt 0 -and (Get-Content (Copies)[0].FullName) -eq 'hello' } 'the copy is restored to Documents' 120
Write-Host "copy: $((Copies).FullName)"
Check ((Copies).Count -eq 1 -and (Copies)[0].FullName.EndsWith('\C\ci-data\hello.txt')) 'it is that file alone, in its original folders'
Check ((Get-Content C:\ci-data\hello.txt) -eq 'changed since') 'the original file is untouched by the copy'
Wait-For { (Status).running_processes.Count -eq 0 } 'the first restore is done' 180
Start-Sleep -Seconds 5; (Shot '5b-restored').Dispose()
# The folder as a whole: "All backups", the backup, its folder. UrBackup makes the folders for this one itself.
Start-Sleep -Seconds 2; Click 315 156; Start-Sleep -Seconds 2; Click 500 160; Start-Sleep -Seconds 4; Click 500 206; Start-Sleep -Seconds 4; (Shot '5c-whole-folder').Dispose()
Click 413 567; Answer 'Restore a copy'
Wait-For { (Copies).Count -eq 3 -and (Status).running_processes.Count -eq 0 } 'a copy of the whole folder is restored' 200
Check (@(Copies | Where-Object { $_.Name -eq 'large.bin' -and $_.Length -eq 1536MB }).Count -eq 1) 'with the large file in full'
Start-Sleep -Seconds 4; (Shot '5d-folder-restored').Dispose()
Click 500 206
Click 773 567; Answer 'Restore to the original place'
Wait-For { (Get-Content C:\ci-data\hello.txt) -eq 'hello' } 'the file is back as it was in the backup' 120
Check ((Get-Item C:\ci-data\large.bin).Length -eq 1536MB) 'the file next to it is still there'
Wait-For { (Status).running_processes.Count -eq 0 } 'the second restore is done' 180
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

# The full history comes from St0r: the real route, over HTTPS, with the token the installer left.
$work = Join-Path $env:RUNNER_TEMP 'history'; New-Item -ItemType Directory -Force $work | Out-Null
$log = "$work\requests.log"; Set-Content $log ''
$cert = New-SelfSignedCertificate -DnsName localhost -CertStoreLocation Cert:\LocalMachine\My
Export-PfxCertificate -Cert $cert -FilePath "$work\ci.pfx" -Password (ConvertTo-SecureString ci -AsPlainText -Force) | Out-Null
$env:URBACKUP_DB_PATH = "$env:ProgramFiles\UrBackupServer\urbackup\backup_server.db"
Check (Test-Path $env:URBACKUP_DB_PATH) "the UrBackup server's database is there"
Start-Process node -ArgumentList "`"$PSScriptRoot\history-server.mjs`"", "`"$work\ci.pfx`"", 8443, "`"$log`"" -RedirectStandardError "$work\node.log" -RedirectStandardOutput "$work\node.out"
Wait-For { Select-String -Quiet listening $log } 'the history server runs' 30
function Requests([int]$status) { @(Select-String "GET / $status|GET /api/endpoint-history $status" $log).Count }
Start-Sleep -Seconds 70; Click 100 262; Start-Sleep -Seconds 3; (Shot '9-untrusted-certificate').Dispose()
Check ((Requests 200) -eq 0) 'the app sends nothing to a server whose certificate Windows does not trust'
Export-Certificate -Cert $cert -FilePath "$work\ci.cer" | Out-Null
Import-Certificate -FilePath "$work\ci.cer" -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
Wait-For { Click 100 262; (Requests 200) -gt 0 } 'the app reads the history from St0r' 120
Check ((Requests 401) -eq 0) 'its token is accepted'
Check (Lists-Backup '10-history') 'the history lists the backup'
$answer = Invoke-RestMethod 'https://localhost:8443/api/endpoint-history' -Headers @{ Authorization = "Bearer $((Get-Content "$dir\server.ini" | Where-Object { $_ -match '^Token=' }) -replace '^Token=')" }
$answer.jobs | ForEach-Object { Write-Host "history: $($_ | ConvertTo-Json -Compress)" }
$made = @($answer.jobs | Where-Object { $_.kind -eq 'file' })
Check ($answer.name -eq $name -and $made.Count -eq 2 -and @($made | Where-Object { $_.id -gt 0 -and $_.state -eq 'ok' }).Count -eq 2 -and @($made | Where-Object full).Count -eq 1) 'the history has the two backups that were made'
Check (@($answer.jobs | Where-Object { $_.kind -ne 'file' -and $_.state -eq 'ok' }).Count -eq 3) 'and the three restores'

# Another endpoint's settings are never kept, and neither is a client the user wants reinstalled.
Run-Setup @('/REINSTALL=1')
Check ((Service-Id) -ne $before) 'the client is replaced when asked to'
Start-App
Wait-For { (Window) -ne [IntPtr]::Zero } 'the app opens with the new client' 20
Wait-For { Lists-Backup '11-new-client-history' } 'the history is complete although the client is new' 60
Check ((Status).servers.Count -eq 0) 'and not connected yet'
Click 100 166; Start-Sleep -Seconds 2; (Shot '12-new-client-overview').Dispose()
$t = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
@{ version = 1; total = 7; jobs = @(
    @{ time = $t - 600; kind = 'file'; full = $false; state = 'failed'; size = -1; volume = '' },
    @{ time = $t - 9000; kind = 'image'; full = $false; state = 'ok'; size = 12144283648; volume = 'C:' },
    @{ time = $t - 20000; kind = 'file'; full = $true; state = 'errors'; size = 1276790276; volume = '' },
    @{ time = $t - 90000; kind = 'restore'; full = $true; state = 'ok'; size = -1; volume = '' },
    @{ time = $t - 99000; kind = 'file'; full = $false; state = 'removed'; size = -1; volume = '' },
    @{ time = $t - 200000; kind = 'image'; full = $true; state = 'removed'; size = -1; volume = '' },
    @{ time = $t - 300000; kind = 'file'; full = $true; state = 'ok'; size = 1; volume = '' }) } | ConvertTo-Json -Depth 4 | Set-Content "$work\sample.json"
Get-Process St0r-Desktop | Stop-Process; Start-Sleep -Seconds 2; Start-App # asks St0r again
Wait-For { (Window) -ne [IntPtr]::Zero } 'the app opens again' 20
Start-Sleep -Seconds 4; Click 100 262; Start-Sleep -Seconds 3; (Shot '13-all-states').Dispose()
Click 100 166; Start-Sleep -Seconds 2; (Shot '14-overview-image').Dispose()
Remove-Item "$work\sample.json"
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
