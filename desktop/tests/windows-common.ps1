# Shared by the tests that run St0r's Windows installer and the app on a CI runner. Expects $Setup and $Shots.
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
function Report-Failure($problem) {
  Write-Host "Failure: $problem"
  Get-Process St0r-Desktop -ErrorAction SilentlyContinue | Format-List Id, MainWindowTitle, Responding | Out-String | Write-Host
  Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Id = 1000 } -MaxEvents 5 -ErrorAction SilentlyContinue |
    ForEach-Object { Write-Host $_.Message }
  try {
    $bmp = New-Object System.Drawing.Bitmap 1920, 1080
    $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen(0, 0, 0, 0, $bmp.Size); $g.Dispose()
    $bmp.Save((Join-Path (Resolve-Path $Shots).Path 'failure.png'))
  } catch { Write-Host "No screenshot: $_" }
}

# The runner's account is a full administrator; people start the app without those rights, and UrBackup keeps some files
# from them. "Basic user" drops the rights as Windows does for a normal start.
function Start-App { runas.exe /trustlevel:0x20000 "`"$exe`"" | Out-Null }
