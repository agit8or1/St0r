import { execFile } from 'child_process';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import { logger } from '../utils/logger.js';

const execFileAsync = promisify(execFile);

/**
 * UrBackup's installers only apply the settings baked into them (name, server,
 * authkey) when the computer has no client settings yet: the client copies
 * initial_settings.cfg to urbackup/data/settings.cfg only if that file does not
 * exist (urbackupclient/dllmain.cpp), and the Linux installer only writes
 * server_idents.txt when there is none. Installing over an existing client
 * therefore keeps its old name and key, and the server rejects it as an
 * unknown client.
 *
 * St0r wraps both installers so the existing client is removed first.
 *
 * Removing it has a price: the client starts without its history and with new
 * access rights, so it cannot open earlier backups, and it is offline for some
 * minutes. The installer with the St0r Desktop UI therefore keeps a client that
 * is already this endpoint's (`ClientIdentity`), and only adds or updates the app.
 */

/** What makes an installed client this endpoint's: settings of UrBackup's installer, as UrBackup writes them. */
export interface ClientIdentity {
  name: string;
  authkey: string;
  server: string;
}

/** Where the St0r Desktop UI gets this endpoint's history from (services/endpointHistory.ts). */
export interface HistoryAccess {
  host: string;
  port: number;
  token: string;
}

/** St0r's address for the app, from the address the installer is downloaded from. HTTPS only, or the app goes without. */
export function historyAddress(secure: boolean, hostHeader: string | undefined): { host: string; port: number } | null {
  const m = /^([A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?)(?::([0-9]{1,5}))?$/.exec(hostHeader ?? '');
  const port = Number(m?.[2] ?? 443);
  return secure && m && port > 0 && port < 65536 ? { host: m[1], port } : null;
}

/** The lines settings.cfg must hold for the client to be kept, or none when they cannot be compared safely. */
export function identityLines(id?: ClientIdentity): string[] {
  if (!id) return [];
  const lines = [`computername=${id.name}`, `internet_authkey=${id.authkey}`, `internet_server=${id.server}`];
  // NSIS reads the file in Windows' own code page and cuts long lines; anything unusual gets a full installation.
  const plain = id.name && id.authkey && id.server && lines.every((l) => /^[\x20-\x7e]{1,500}$/.test(l) && !/["`$]/.test(l));
  return plain ? lines : [];
}

/** Text that is safe inside an NSIS double-quoted string. */
export function nsisString(s: string): string {
  return s.replace(/[\r\n"`]/g, ' ').replace(/\$/g, '$$$$');
}

/**
 * The St0r Desktop UI (desktop/), built from source by the Desktop UI workflow, which also checks that this file is
 * exactly what the source builds. It lives under backend/ because that is what existing updaters copy.
 */
export const DESKTOP_UI_EXE = fileURLToPath(new URL('../../assets/St0r-Desktop.exe', import.meta.url));
const DESKTOP_UI_VERSION = '0.10';
const DESKTOP_UI_DIR = '$PROGRAMFILES64\\St0r Desktop UI';
const RUN_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const DESKTOP_UI_REG = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\St0r Desktop UI';

/**
 * Adds the St0r Desktop UI after the UrBackup client is in place. It gets its own folder and uninstaller: UrBackup's
 * uninstaller wipes the UrBackup folder. If it cannot be installed, the backup client still is.
 */
function desktopUiInstall(desktopExe: string, history?: HistoryAccess): string {
  const ini = `"${DESKTOP_UI_DIR}\\server.ini"`;
  return `
  \${If} \${RunningX64}
    DetailPrint "Installing the St0r Desktop UI..."
    nsExec::Exec 'taskkill.exe /F /IM St0r-Desktop.exe'
    Pop $0
    Sleep 500
    ClearErrors
    SetOutPath "${DESKTOP_UI_DIR}"
    File "/oname=St0r-Desktop.exe" "${nsisString(desktopExe)}"
    \${If} \${Errors}
      DetailPrint "The St0r Desktop UI could not be installed. The UrBackup client is installed."
      MessageBox MB_ICONEXCLAMATION "The UrBackup client is installed, but the St0r Desktop UI could not be." /SD IDOK
    \${Else}
      ; Which St0r server has this endpoint's history, and the token that reads it. Everyone on the computer can read it.
      Delete ${ini}
${history ? ([['Host', history.host], ['Port', String(history.port)], ['Token', history.token]]
    .map(([k, v]) => `      WriteINIStr ${ini} "Server" "${k}" "${nsisString(v)}"\n`).join('')) : ''}      WriteUninstaller "${DESKTOP_UI_DIR}\\Uninstall.exe"
      SetShellVarContext all
      CreateShortcut "$SMPROGRAMS\\St0r Desktop UI.lnk" "${DESKTOP_UI_DIR}\\St0r-Desktop.exe"
      CreateShortcut "$DESKTOP\\St0r Desktop UI.lnk" "${DESKTOP_UI_DIR}\\St0r-Desktop.exe"
      WriteRegStr HKLM "${DESKTOP_UI_REG}" "DisplayName" "St0r Desktop UI"
      WriteRegStr HKLM "${DESKTOP_UI_REG}" "DisplayIcon" "${DESKTOP_UI_DIR}\\St0r-Desktop.exe"
      WriteRegStr HKLM "${DESKTOP_UI_REG}" "DisplayVersion" "${DESKTOP_UI_VERSION}"
      WriteRegStr HKLM "${DESKTOP_UI_REG}" "Publisher" "St0r"
      WriteRegStr HKLM "${DESKTOP_UI_REG}" "UninstallString" '"${DESKTOP_UI_DIR}\\Uninstall.exe"'
      WriteRegStr HKLM "${DESKTOP_UI_REG}" "QuietUninstallString" '"${DESKTOP_UI_DIR}\\Uninstall.exe" /S'
      WriteRegDWORD HKLM "${DESKTOP_UI_REG}" "NoModify" 1
      WriteRegDWORD HKLM "${DESKTOP_UI_REG}" "NoRepair" 1
      \${If} $TRAY == 1
        WriteRegStr HKLM "${RUN_KEY}" "St0r Desktop UI" '"${DESKTOP_UI_DIR}\\St0r-Desktop.exe" /tray'
      \${Else}
        DeleteRegValue HKLM "${RUN_KEY}" "St0r Desktop UI"
      \${EndIf}
      ; Version 0.4 had no icon, and Windows remembers that: tell it to look again.
      System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
      DetailPrint "The St0r Desktop UI is on the desktop and in the Start menu."
      ; Open it, so it is clear where it went. Through Explorer, because this installer runs as an administrator and
      ; the app should not. Not in a silent install, which may have nobody at the screen.
      \${IfNot} \${Silent}
        Exec '"$WINDIR\\explorer.exe" "$SMPROGRAMS\\St0r Desktop UI.lnk"'
      \${EndIf}
    \${EndIf}
    SetOutPath "$TEMP"
  \${Else}
    DetailPrint "The St0r Desktop UI needs 64-bit Windows; only the UrBackup client was installed."
  \${EndIf}`;
}

/**
 * The option to start the app with Windows, in the tray. Off unless chosen, because UrBackup's own tray icon has to stay;
 * a reinstall keeps the earlier choice. `/TRAY=1` or `/TRAY=0` sets it for silent installs.
 */
const DESKTOP_UI_OPTIONS = `
!include "nsDialogs.nsh"
!include "FileFunc.nsh"
Page custom OptionsPage OptionsLeave
Var TRAY
Var TRAYBOX
Var REINSTALL
Var REINSTALLBOX

Function .onInit
  StrCpy $TRAY 0
  StrCpy $REINSTALL 0
  \${If} \${RunningX64}
    SetRegView 64
  \${EndIf}
  ReadRegStr $0 HKLM "${RUN_KEY}" "St0r Desktop UI"
  \${If} $0 != ""
    StrCpy $TRAY 1
  \${EndIf}
  \${GetParameters} $1
  ClearErrors
  \${GetOptions} $1 "/TRAY=" $0
  \${IfNot} \${Errors}
    StrCpy $TRAY 0
    \${If} $0 == "1"
      StrCpy $TRAY 1
    \${EndIf}
  \${EndIf}
  ClearErrors
  \${GetOptions} $1 "/REINSTALL=" $0
  \${IfNot} \${Errors}
  \${AndIf} $0 == "1"
    StrCpy $REINSTALL 1
  \${EndIf}
FunctionEnd

Function OptionsPage
  nsDialogs::Create 1018
  Pop $0
  \${NSD_CreateLabel} 0 0 100% 44u "This adds the St0r Desktop UI. An UrBackup client that is already set up for this endpoint stays as it is; any other one is replaced, with its settings. UrBackup's own tray icon stays: it asks before a restore overwrites files."
  Pop $0
  \${NSD_CreateCheckbox} 0 52u 100% 12u "&Start St0r Desktop with Windows and keep it in the tray"
  Pop $TRAYBOX
  \${If} $TRAY == 1
    \${NSD_Check} $TRAYBOX
  \${EndIf}
  \${NSD_CreateCheckbox} 0 70u 100% 12u "&Reinstall the UrBackup client even if it is set up already"
  Pop $REINSTALLBOX
  \${If} $REINSTALL == 1
    \${NSD_Check} $REINSTALLBOX
  \${EndIf}
  \${NSD_CreateLabel} 12u 84u 95% 24u "For a client that does not work. It is offline for a few minutes, and afterwards earlier backups can only be opened in St0r, not on this computer."
  Pop $0
  nsDialogs::Show
FunctionEnd

Function OptionsLeave
  \${NSD_GetState} $TRAYBOX $TRAY
  \${NSD_GetState} $REINSTALLBOX $REINSTALL
FunctionEnd
`;

/**
 * Jumps to ClientReady when the installed client already has all of `lines` in its settings. The server rewrites that
 * file on the client, but keeps these. Case matters in keys, hence S==.
 */
function keepClient(lines: string[]): string {
  return `
  ; Is the UrBackup client on this computer already this endpoint's?
  \${If} $REINSTALL != 1
  \${AndIf} $OLD != ""
  \${AndIf} \${FileExists} "$OLD\\UrBackupClientBackend.exe"
  \${AndIf} \${FileExists} "$OLD\\UrBackupClient.exe"
    StrCpy $R2 0
    ClearErrors
    FileOpen $R3 "$OLD\\urbackup\\data\\settings.cfg" r
    \${IfNot} \${Errors}
      \${Do}
        FileRead $R3 $R4
        \${If} \${Errors}
          \${ExitDo}
        \${EndIf}
        \${Do}
          StrCpy $R5 $R4 1 -1
          \${If} $R5 != "$\\r"
          \${AndIf} $R5 != "$\\n"
            \${ExitDo}
          \${EndIf}
          StrCpy $R4 $R4 -1
        \${Loop}
${lines.map((line, i) => `        \${If} $R4 S== "${nsisString(line)}"
          IntOp $R2 $R2 | ${1 << i}
        \${EndIf}`).join('\n')}
      \${Loop}
      FileClose $R3
    \${EndIf}
    \${If} $R2 == ${(1 << lines.length) - 1}
      DetailPrint "The UrBackup client is already set up for this endpoint. It stays as it is."
      ; Does nothing when it runs already.
      nsExec::Exec 'sc.exe start UrBackupClientBackend'
      Pop $0
      \${If} $0 == 0
      \${OrIf} $0 == 1056
        Goto ClientReady
      \${EndIf}
      DetailPrint "Its service does not start (code $0), so it is installed again."
    \${EndIf}
  \${EndIf}
`;
}

const DESKTOP_UI_UNINSTALL = `
UninstPage uninstConfirm
UninstPage instfiles

; Removes only the St0r Desktop UI; the UrBackup client stays.
Section "Uninstall"
  SetRegView 64
  SetShellVarContext all
  nsExec::Exec 'taskkill.exe /F /IM St0r-Desktop.exe'
  Pop $0
  Sleep 500
  Delete "$SMPROGRAMS\\St0r Desktop UI.lnk"
  Delete "$DESKTOP\\St0r Desktop UI.lnk"
  Delete "$INSTDIR\\St0r-Desktop.exe"
  Delete "$INSTDIR\\server.ini"
  Delete "$INSTDIR\\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegValue HKLM "${RUN_KEY}" "St0r Desktop UI"
  DeleteRegKey HKLM "${DESKTOP_UI_REG}"
SectionEnd
`;

/** `desktopExe`: also install this St0r Desktop UI program. */
export function windowsWrapperScript(clientName: string, innerPath: string, outPath: string, desktopExe?: string, identity?: ClientIdentity, history?: HistoryAccess): string {
  const name = nsisString(clientName);
  const keep = desktopExe ? identityLines(identity) : [];
  return `Unicode true
ManifestDPIAware true
RequestExecutionLevel admin
SetCompress off
Name "UrBackup Client (${name})"
Caption "UrBackup Client setup for ${name}"
OutFile "${nsisString(outPath)}"
BrandingText "St0r"
ShowInstDetails show
!include "LogicLib.nsh"
!include "x64.nsh"${desktopExe ? DESKTOP_UI_OPTIONS : ''}
Page instfiles

Var OLD

; Removes a leftover UrBackup folder. Only a folder named UrBackup that holds
; UrBackup files is removed, whatever the registry said.
Function RemoveLeftovers
  \${If} $R0 == ""
    Return
  \${EndIf}
  StrCpy $R1 $R0 "" -9
  \${If} $R1 != "\\UrBackup"
    DetailPrint "Not removing $R0: it is not an UrBackup folder"
    Return
  \${EndIf}
  \${If} \${FileExists} "$R0\\urbackup\\*.*"
  \${OrIf} \${FileExists} "$R0\\UrBackupClientBackend.exe"
    DetailPrint "Removing the old settings in $R0"
    RMDir /r "$R0"
  \${EndIf}
FunctionEnd

Section
  \${If} \${RunningX64}
    SetRegView 64
  \${EndIf}

  ReadRegStr $OLD HKLM "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\UrBackup" "Path"
${keep.length ? keepClient(keep) : ''}
  DetailPrint "Stopping the UrBackup client..."
  nsExec::Exec 'sc.exe stop UrBackupClientBackend'
  Pop $0
  nsExec::Exec 'taskkill.exe /F /IM UrBackupClient.exe'
  Pop $0
  Sleep 3000
  nsExec::Exec 'taskkill.exe /F /IM UrBackupClientBackend.exe'
  Pop $0

  \${If} $OLD != ""
  \${AndIf} \${FileExists} "$OLD\\Uninstall.exe"
    DetailPrint "Uninstalling the existing UrBackup client..."
    ExecWait '"$OLD\\Uninstall.exe" /S _?=$OLD' $0
    DetailPrint "Uninstaller finished (exit code $0)"
  \${EndIf}

  ; An existing settings.cfg would keep the old name and key.
  StrCpy $R0 $OLD
  Call RemoveLeftovers
  StrCpy $R0 "$PROGRAMFILES64\\UrBackup"
  Call RemoveLeftovers
  StrCpy $R0 "$PROGRAMFILES32\\UrBackup"
  Call RemoveLeftovers

  DetailPrint "Installing the UrBackup client for ${name}..."
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "/oname=UrBackupClientSetup.exe" "${nsisString(innerPath)}"
  ExecWait '"$PLUGINSDIR\\UrBackupClientSetup.exe" /S' $0
  SetOutPath "$TEMP"
  \${If} $0 != 0
    DetailPrint "The UrBackup installer failed (exit code $0)."
    MessageBox MB_ICONSTOP "The UrBackup client could not be installed (exit code $0)."
    Abort
  \${EndIf}
  DetailPrint "The UrBackup client is installed. It connects to the server about 3 minutes from now."
${keep.length ? 'ClientReady:' : ''}${desktopExe ? desktopUiInstall(desktopExe, history) : ''}
SectionEnd
${desktopExe ? DESKTOP_UI_UNINSTALL : ''}`;
}

let makensisAvailable: boolean | null = null;

export async function hasMakensis(): Promise<boolean> {
  if (makensisAvailable !== null) return makensisAvailable;
  try {
    await execFileAsync('makensis', ['-VERSION'], { timeout: 10_000 });
    makensisAvailable = true;
  } catch {
    makensisAvailable = false;
    logger.warn('makensis not found (apt install nsis): Windows installers will not remove an existing client first');
  }
  return makensisAvailable;
}

/**
 * The largest installer St0r accepts from UrBackup. UrBackup 2.5's installers are
 * about 61 MB (Windows) and 27 MB (Linux); this leaves room for later versions
 * while keeping a misbehaving server from filling St0r's memory.
 */
export const MAX_INSTALLER_BYTES = 256 * 1024 * 1024;

/**
 * Reads a whole response body and checks it against Content-Length. UrBackup
 * closes the connection as it finishes sending, and a reader that falls behind
 * can lose the last part of the file, so anything short is an error. Anything
 * over `maxBytes`, announced or actually sent, is refused without reading the rest.
 */
export async function readInstaller(response: Response, maxBytes = MAX_INSTALLER_BYTES): Promise<Buffer> {
  if (!response.body) throw new Error('UrBackup sent no installer');
  const tooLarge = () => new Error(`UrBackup sent an installer larger than the ${Math.round(maxBytes / 1048576)} MiB limit`);
  const expected = Number(response.headers.get('content-length'));
  if (expected > maxBytes) {
    await response.body.cancel().catch(() => undefined);
    throw tooLarge();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  if (expected && size !== expected) throw new Error(`UrBackup sent ${size} of ${expected} bytes of the installer`);
  return Buffer.concat(chunks, size);
}

/**
 * Builds the Windows wrapper around UrBackup's preconfigured installer.
 * The caller streams `path` and then calls `cleanup`.
 */
export async function buildWindowsWrapper(inner: Buffer, clientName: string, desktopExe?: string, identity?: ClientIdentity, history?: HistoryAccess): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'st0r-installer-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    const innerPath = join(dir, 'inner.exe');
    const outPath = join(dir, 'setup.exe');
    const scriptPath = join(dir, 'setup.nsi');
    await writeFile(innerPath, inner);
    await writeFile(scriptPath, windowsWrapperScript(clientName, innerPath, outPath, desktopExe, identity, history), 'utf8');
    await execFileAsync('makensis', ['-V2', '-INPUTCHARSET', 'UTF8', scriptPath], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
    return { path: outPath, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

/**
 * A shell header that resets an existing UrBackup client, then runs UrBackup's
 * own installer (appended after the header) with the arguments given.
 * Mirrors what uninstall_urbackupclient removes, without its prompt.
 */
export function linuxWrapperHeader(clientName: string): string {
  const safeName = clientName.replace(/[^A-Za-z0-9 ._()-]/g, '?');
  const body = `#!/bin/sh
# UrBackup client installer for "${safeName}", from St0r.
# UrBackup only applies an installer's settings to a computer with no client
# settings yet, so an existing client's settings are removed first. UrBackup's
# own installer follows this header.
set -e
if [ "$(id -u)" != 0 ]; then
  echo "Run this installer as root, for example: sudo sh $0" >&2
  exit 1
fi
P=/usr/local/var/urbackup
if [ -e "$P" ]; then
  echo "Removing the existing UrBackup client's settings..."
  if command -v systemctl >/dev/null 2>&1; then systemctl stop urbackupclientbackend.service 2>/dev/null || true; fi
  if [ -x /etc/init.d/urbackupclientbackend ]; then /etc/init.d/urbackupclientbackend stop 2>/dev/null || true; fi
  for f in data tokens backup_client.db backup_client.db-wal backup_client.db-shm server_idents.txt session_idents.txt \\
           new_server_idents.txt access_keys.properties initial_settings.cfg pw.txt pw_change.txt; do
    rm -rf "$P/$f"
  done
fi
T=$(mktemp "\${TMPDIR:-/tmp}/urbackup-installer.XXXXXX")
trap 'rm -f "$T"' EXIT
tail -n +__SKIP__ "$0" > "$T"
sh "$T" "$@"
exit $?
`;
  const lines = body.split('\n').length; // the payload starts on the line after the header
  return body.replace('__SKIP__', String(lines));
}
