# Runs St0r's Windows installer (UrBackup client + St0r Desktop UI) and the app itself on a real Windows machine.
# CI only, on a throwaway runner: it installs and removes software. Screenshots go to -Shots.
#
#   pwsh desktop/tests/windows-smoke.ps1 -Setup setup.exe -Shots shots
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Shots)
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'This test installs and removes software; it only runs in CI.' }
New-Item -ItemType Directory -Force $Shots | Out-Null
$Setup = (Resolve-Path $Setup).Path
$dir = "$env:ProgramFiles\St0r Desktop UI"
$exe = "$dir\St0r-Desktop.exe"
$link = "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\St0r Desktop UI.lnk"
$desktopLink = "$env:PUBLIC\Desktop\St0r Desktop UI.lnk"
$reg = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\St0r Desktop UI'
$urbackup = "$env:ProgramFiles\UrBackup"

Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Win {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowW(string cls, string title);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern uint ExtractIconExW(string file, int index, IntPtr[] large, IntPtr[] small, uint n);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
}
'@
Add-Type -AssemblyName System.Drawing
[void][Win]::SetProcessDPIAware()

function Check([bool]$ok, [string]$what) {
  if (-not $ok) { throw "FAILED: $what" }
  Write-Host "ok - $what"
}
function Wait-For([scriptblock]$test, [string]$what, [int]$seconds = 60) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { if (& $test) { Write-Host "ok - $what"; return }; Start-Sleep -Milliseconds 500 }
  throw "FAILED: $what (waited $seconds s)"
}
# [NullString]: PowerShell passes `$null` to a string parameter as an empty string, which matches no window title.
function Window { [Win]::FindWindowW('St0rDesktopUI', [NullString]::Value) }
function Shot([string]$name) {
  $h = Window; $r = New-Object Win+RECT; $p = New-Object Win+POINT
  [void][Win]::SetForegroundWindow($h); Start-Sleep -Milliseconds 700
  [void][Win]::GetClientRect($h, [ref]$r); [void][Win]::ClientToScreen($h, [ref]$p)
  $bmp = New-Object System.Drawing.Bitmap $r.R, $r.B
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($p.X, $p.Y, 0, 0, $bmp.Size); $g.Dispose()
  $bmp.Save((Join-Path (Resolve-Path $Shots).Path "$name.png")); return $bmp
}
# The app draws a 980 x 640 layout, scaled and centred in the window.
function Point([int]$x, [int]$y) {
  $r = New-Object Win+RECT; [void][Win]::GetClientRect((Window), [ref]$r)
  $s = [Math]::Min($r.R / 980, $r.B / 640)
  return [int](($r.R - 980 * $s) / 2 + $x * $s), [int](($r.B - 640 * $s) / 2 + $y * $s)
}
function Click([int]$x, [int]$y) {
  $px, $py = Point $x $y
  [void][Win]::PostMessageW((Window), 0x202, [IntPtr]0, [IntPtr](($py -shl 16) -bor $px)); Start-Sleep -Seconds 2
}
function Pixel($bmp, [int]$x, [int]$y) { $px, $py = Point $x $y; '{0:x6}' -f ($bmp.GetPixel($px, $py).ToArgb() -band 0xffffff) }
function Alive([string]$when) { Check ($null -ne (Get-Process St0r-Desktop -ErrorAction SilentlyContinue)) "the app is running $when" }

# On any failure: is the app running, did Windows record a crash, and what is on the screen.
trap {
  Write-Host "Failure: $_"
  Get-Process St0r-Desktop -ErrorAction SilentlyContinue | Format-List Id, MainWindowTitle, Responding | Out-String | Write-Host
  Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000 } -MaxEvents 5 -ErrorAction SilentlyContinue |
    ForEach-Object { Write-Host $_.Message }
  try {
    $bmp = New-Object System.Drawing.Bitmap 1920, 1080
    $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen(0, 0, 0, 0, $bmp.Size); $g.Dispose()
    $bmp.Save((Join-Path (Resolve-Path $Shots).Path 'failure.png'))
  } catch { Write-Host "No screenshot: $_" }
  exit 1
}

# The runner's account is a full administrator; people start the app without those rights, and UrBackup keeps some files
# from them. "Basic user" drops the rights as Windows does for a normal start.
function Start-App { runas.exe /trustlevel:0x20000 "`"$exe`"" | Out-Null }

function Install([string]$when, [string[]]$options = @()) {
  $p = Start-Process $Setup -ArgumentList (@('/S') + $options) -PassThru
  if (-not $p.WaitForExit(300000)) { throw "FAILED: the installer did not finish in 5 minutes ($when)" }
  Check ($p.ExitCode -eq 0) "the installer succeeds ($when)"
  Check (Test-Path "$urbackup\UrBackupClientBackend.exe") 'the UrBackup client is installed'
  Wait-For { (Get-Service UrBackupClientBackend -ErrorAction SilentlyContinue).Status -eq 'Running' } 'the UrBackup service runs'
  Check (Test-Path $exe) 'the Desktop UI is installed'
  Check (Test-Path $link) 'the Start menu entry exists'
  Check (Test-Path $desktopLink) 'the desktop shortcut exists'
  Check ([Win]::ExtractIconExW($exe, -1, $null, $null, 0) -eq 1) 'the program has an icon for the Start menu'
  # UrBackup's own tray program asks the user before a restore overwrites files, so it must stay.
  Check ($null -ne (Get-ItemProperty 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run').UrBackupClient) "UrBackup's own tray program still starts with Windows"
  Check ((Get-ItemProperty $reg).UninstallString -eq "`"$dir\Uninstall.exe`"") 'it is listed in Installed apps'
}

Install 'clean machine'
Check ($null -eq (Get-Process St0r-Desktop -ErrorAction SilentlyContinue)) 'a silent install does not open the app'
Wait-For { Test-Path "$urbackup\pw.txt" } 'the UrBackup client wrote its access file'

Start-App
Wait-For { (Window) -ne [IntPtr]::Zero } 'the app opens its window' 20
Start-Sleep -Seconds 5
Alive 'after its first status checks'
# The status tile is green only after the UrBackup service answered; amber otherwise (see content() in pages.h).
Wait-For { $b = Shot '1-overview'; $c = Pixel $b 275 180; $b.Dispose(); Write-Host "status tile: $c"; $c -eq 'e3f8ef' } 'the UrBackup service answers the app' 60

$names = '2-backups', '3-restore', '4-logs', '5-settings'
for ($i = 1; $i -le 4; $i++) {
  Click 100 (166 + 48 * $i)
  Alive "on page $($names[$i - 1])"
  $b = Shot $names[$i - 1]
  Check ((Pixel $b 198 (152 + 48 * $i)) -eq 'eaf2ff') "page $($names[$i - 1]) is selected"
  if ($i -eq 3) { Check ((Pixel $b 275 260) -eq '2563eb') 'without administrator rights, logs open in UrBackup as administrator' }
  $b.Dispose()
}
Click 100 439
$b = Shot '6-dark'; Check ((Pixel $b 600 625) -eq '111827') 'dark mode applies'; $b.Dispose()
Click 100 439

# This client has no server, so UrBackup does not permit starting backups. The app must not offer it (its buttons are
# 2563eb blue) or act on a click there. Starting a backup needs a server and is not covered here.
Click 100 214
$b = Shot '7-no-server'
Check ((Pixel $b 290 237) -eq 'ffffff') 'backups are unavailable without a server'
$b.Dispose()
Click 400 237
Check ([Win]::FindWindowW('#32770', 'Full file backup') -eq [IntPtr]::Zero) 'clicking an unavailable backup does nothing'

# Closing ends the app by default, so that UrBackup's is the only tray icon; "Close to tray" keeps it running.
function Close-Window { [void][Win]::PostMessageW((Window), 0x10, [IntPtr]0, [IntPtr]0); Start-Sleep -Seconds 1 }
Close-Window
Wait-For { $null -eq (Get-Process St0r-Desktop -ErrorAction SilentlyContinue) } 'closing the window ends the app' 10
Start-Process $exe
Wait-For { (Window) -ne [IntPtr]::Zero } 'the app opens again' 20
Start-Sleep -Seconds 3
Click 100 358
Click 805 237
$b = Shot '8-close-to-tray'; $b.Dispose()
Close-Window
Alive 'in the tray after closing the window'
Check (-not [Win]::IsWindowVisible((Window))) 'closing hides the window'
Start-Process $exe; Start-Sleep -Seconds 2
Check ([Win]::IsWindowVisible((Window))) 'starting it again shows the running one'
Check (@(Get-Process St0r-Desktop).Count -eq 1) 'only one copy runs'

# Over an existing client, with the app running: the old client's settings go, the app is replaced.
New-Item -ItemType Directory -Force "$urbackup\urbackup\data" | Out-Null
Set-Content "$urbackup\urbackup\data\st0r-old-client.txt" 'old'
Install 'over an existing client'
Check (-not (Test-Path "$urbackup\urbackup\data\st0r-old-client.txt")) "the old client's settings are gone"

Start-Process $exe; Start-Sleep -Seconds 3; Alive 'after reinstalling'

# The tray option: started with Windows, only the tray icon shows, and closing the window keeps it there.
$run = 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run'
function Run-Entry { (Get-ItemProperty $run).'St0r Desktop UI' }
Check ($null -eq (Run-Entry)) 'the app does not start with Windows unless chosen'
Install 'with the tray option' @('/TRAY=1')
Check ((Run-Entry) -eq "`"$exe`" /tray") 'the app starts with Windows when chosen'
Remove-Item "$env:LOCALAPPDATA\St0r-Desktop.ini" -ErrorAction SilentlyContinue # the choices made above
Start-Process $exe -ArgumentList '/tray'; Start-Sleep -Seconds 4
Alive 'after starting with Windows'
Check (-not [Win]::IsWindowVisible((Window))) 'it starts without opening its window'
Start-Process $exe; Start-Sleep -Seconds 2
Check ([Win]::IsWindowVisible((Window))) 'opening it shows the window'
Close-Window
Alive 'in the tray after closing the window, by default with the tray option'
Install 'again, keeping the tray option'
Check ((Run-Entry) -eq "`"$exe`" /tray") 'a reinstall keeps the tray option'
Install 'without the tray option' @('/TRAY=0')
Check ($null -eq (Run-Entry)) 'the tray option can be turned off'
Start-Process $exe; Start-Sleep -Seconds 3

# As a person runs it: not silent, so it shows its options first and opens the app at the end. The running one is replaced.
$old = (Get-Process St0r-Desktop).Id
$p = Start-Process $Setup -PassThru
function Setup-Window { [Win]::FindWindowW('#32770', 'UrBackup Client setup for CI smoke test') }
Wait-For { (Setup-Window) -ne [IntPtr]::Zero } 'the installer shows its options' 60
Start-Sleep -Seconds 2
$bmp = New-Object System.Drawing.Bitmap 1920, 1080
$g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen(0, 0, 0, 0, $bmp.Size); $g.Dispose()
$bmp.Save((Join-Path (Resolve-Path $Shots).Path '8-installer-options.png')); $bmp.Dispose()
[void][Win]::PostMessageW((Setup-Window), 0x111, [IntPtr]1, [IntPtr]0) # Install
Wait-For { $new = Get-Process St0r-Desktop -ErrorAction SilentlyContinue; $new -and $new.Id -ne $old -and (Window) -ne [IntPtr]::Zero } 'the app opens after a normal install' 300
Start-Sleep -Seconds 3; Alive 'after a normal install'
$b = Shot '9-after-install'; $b.Dispose()
Stop-Process -Id $p.Id -ErrorAction SilentlyContinue # its finished window waits for a click
Start-Process "$dir\Uninstall.exe" -ArgumentList '/S' -Wait
Wait-For { -not (Test-Path $dir) -and -not (Test-Path $link) -and -not (Test-Path $desktopLink) -and -not (Test-Path $reg) } 'uninstalling removes the Desktop UI'
Check ((Get-Service UrBackupClientBackend).Status -eq 'Running') 'uninstalling it leaves the UrBackup client running'
Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000 } -ErrorAction SilentlyContinue |
  Where-Object { $_.Message -match 'St0r-Desktop' } | ForEach-Object { throw "FAILED: crash recorded: $($_.Message)" }
Write-Host 'All checks passed.'
