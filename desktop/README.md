# St0r Desktop UI (preview)

Idea, original design and source by **[@Dezperados](https://github.com/Dezperados)**, contributed in
[#112](https://github.com/agit8or1/St0r/issues/112).

A native Windows companion for the installed UrBackup client, in St0r's look, with light and dark mode. It shows
the local client's status, starts and pauses backups, lists backup paths and logs, and opens UrBackup's own dialogs
for paths, settings, restore and Windows components. It shows the computer's full backup history from St0r, and restores files and folders from its file backups. Apart from
reading the history, it talks only to the local UrBackup client service, and it leaves the client, its service and its backup engine untouched. Actions the server has locked (UrBackup's capability bits,
St0r's managed mode) are shown as unavailable.

**Status: preview, optional.** This is version 0.10, developed from a prototype contributed in
[issue #112](https://github.com/agit8or1/St0r/issues/112). An endpoint's page in St0r offers it as an alternative
Windows download, *Windows + St0r Desktop*. The standard Windows client is unchanged. Roadmap item EP-10
tracks what is still missing.

## Installing it

That download is UrBackup's own client, configured for the endpoint, plus this program. It needs 64-bit Windows. The
backup client, its service and its tray icon are the same as with the standard download; this adds a window to them.
An UrBackup client that is already set up for this endpoint (same name, key and server) stays as it is, so updating the app does
not interrupt it. Any other UrBackup client is stopped and removed first, with its settings, as with the standard download. To
replace a client that does not work, tick *Reinstall the UrBackup client*, or add `/REINSTALL=1` to a silent install.
The program goes into `Program Files\St0r Desktop UI` with a desktop shortcut and a Start menu entry, and opens when the installer
is done (not after a silent install). It does not start with Windows, and closing its window ends it, so UrBackup's stays the only tray
icon; *Close to tray* on its Settings page keeps it running with an icon of its own. UrBackup's tray program has to stay:
it asks the user before a restore started from the server overwrites files, and offers client updates. The app
has its own entry in Windows' installed apps, so it can be removed without touching the UrBackup client.

The installer and the program are not code-signed, so Windows warns when the downloaded installer is run, as it does
for St0r's standard Windows installer.

## Restoring

**Files and folders.** On the History page, a file backup opens like a folder. The app shows and restores what the signed-in
Windows account may read, using the access tokens UrBackup keeps for it; UrBackup's server checks them, and its client
writes the files with that account's permissions. *Restore a copy to Documents* makes a new folder there and overwrites nothing. *Restore to where it was*
replaces files of the same name, and says so first. Both need the server to allow file restore and to be connected.

The first backup after an installation may show fewer files than later ones, or none: UrBackup creates the access tokens of Windows
groups such as *Users* during that backup.

Backups made before UrBackup was last installed on the computer belong to another set of access tokens. For those, for a first backup that shows nothing, and while
the server is not connected, the app opens that backup in St0r's web interface, which asks for a St0r account.

**A whole computer or disk** comes back from an image backup, started from UrBackup's boot medium, because Windows
cannot replace its own disk while it runs. *Restore guide* opens St0r's instructions. An image backup in the history leads to the
image in St0r, where it can be downloaded to copy single files out of it.

## Source and licence

The prototype was contributed by **Dezperados**, who generated it with ChatGPT and released it under the MIT License,
the same licence as the rest of St0r ([LICENSE](../LICENSE)), on 2026-12-19
([comment](https://github.com/agit8or1/St0r/issues/112#issuecomment-7869714455)):

> I'm happy to release my contribution under the MIT License. You have my permission to remove the GPL license and
> replace it with MIT, keeping the existing St0r attribution intact.
>
> Feel free to integrate the existing source directly into St0r without requiring a separate pull request from me.

The GPL-3.0 notice that came with the generated code is removed; it was added during generation, not chosen by the
contributor.

**Provenance check (2026-12-19).** Because UrBackup's client is AGPL v3, the source was compared with UrBackup's
client GUI (`uroni/urbackup_frontend_wx`) and the client in `uroni/urbackup_backend`:
- 0.43% of 10-token sequences (44 of 10,201) also occur there, all generic boilerplate: `for` loops, `#include`
  lines, `} else if (id == ...`;
- the only shared string literals are `Loading...` and `Settings`;
- it uses UrBackup's local protocol: the commands `STATUS DETAIL`, `START BACKUP ...`, `PAUSE`, `GET BACKUP DIRS`,
  `GET LOGPOINTS` and `GET LOGDATA`, the `#pw=` parameter, and port 35623. That is the interface any program talking
  to the service must use, not copied code.

Asked whether any UrBackup or other third-party source went into the prompts or was added by hand, the contributor
answered "No" on 2026-12-19 ([comment](https://github.com/agit8or1/St0r/issues/112#issuecomment-7870781177)).

Only this source is in the repository. The prebuilt `St0r-Desktop.exe` from the contributed zip is not
redistributed; a build for users must come from reviewed source.

## Files

| File | What it is |
|---|---|
| `src/desktop.cpp` | Window, drawing, input and the program's entry point; declares the Windows API functions it uses |
| `src/format.h` | Connection state, progress, and activity names and times in the web interface's words, tested by `tests/format_test.cpp` |
| `src/local.h` | The local UrBackup protocol: checks the TCP peer is the UrBackup service, sends commands, parses the replies, opens and restores backups |
| `src/shell.h` | Tray icon, status refresh worker, copying itself into the UrBackup folder |
| `src/pages.h` | The five pages: Overview, Backups, History, Logs, Settings |
| `src/St0rLogo.h`, `src/St0rLogo.svg` | St0r's logo, as an embedded PNG and as SVG |
| `src/St0r.ico` | The program's icon, drawn from the SVG (16 to 256 pixels); `make.sh` embeds it |
| `src/make.sh` | Build script |
| `tests/windows-smoke.ps1` | Installs, runs and removes it on Windows (CI only) |
| `tests/windows-server.ps1` | Connects it to a real UrBackup server, backs up, lists the backup, restores a file from it and updates the app (CI only) |
| `tests/history-server.mjs` | St0r's history route for that test |
| `tests/windows-common.ps1` | What both share |

## Building

`src/make.sh` builds a freestanding 64-bit Windows program with no C runtime and no outside libraries. It needs GNU
`as` and `ld` with PE support (`ld -V` lists `i386pep`) and `g++`; it writes import stubs for the Windows DLLs from
the declarations in `desktop.cpp`. The *Desktop UI build* workflow (`.github/workflows/desktop.yml`) builds it on
every change to `desktop/`, fails on compiler warnings, and checks the result is a 64-bit Windows GUI program with the
expected imports. The compiler is a container pinned by digest, so a given source always builds the same bytes.

St0r ships the program as `backend/assets/St0r-Desktop.exe`, built by that workflow, which fails if the file is not
byte for byte what `desktop/src` builds. After changing the source, commit the workflow's `st0r-desktop` artifact there.

The workflow then puts it in St0r's installer with UrBackup's real client and runs `tests/windows-smoke.ps1` on
Windows. That checks installing (clean, and over an existing client), the connection to the UrBackup service, every
page, dark mode, the tray, a single running copy, and uninstalling. Its screenshots are the
`desktop-screenshots` artifact.

## Starting with Windows

The installer has a checkbox, off by default: *Start St0r Desktop with Windows and keep it in the tray*. It applies to
everyone on the computer; a user who turns *Close to tray* off on the Settings page no longer gets it. A reinstall keeps
the choice. For a silent install, add `/TRAY=1` or `/TRAY=0`: `UrBackupClient-1-St0r-Desktop.exe /S /TRAY=1`.

## What needs an administrator

UrBackup lets only administrators read its logs and change paths, components and settings. The app runs as a normal
user, so it opens UrBackup's own windows for those, and Windows asks for permission first.

## What the status shows

The status comes from the UrBackup client on the same computer, the history and the time of the last backup also from St0r.

- **Connection.** After every start, UrBackup waits 3 minutes for a server on the local network before it connects over the
  internet. The app says "Connecting..." then, and "Getting ready" until the server accepts commands.
- **History.** The History page lists every job St0r knows for this computer, newest first: file and image backups, restores,
  failed ones, and backups that were cleaned up since. It comes from St0r over HTTPS, so it is complete right after an
  installation and while UrBackup is not connected. The newest 250 entries are shown.
- **Without St0r,** because it cannot be reached or Windows does not trust its certificate, the page lists the file backups the
  UrBackup client can see: those made since it was installed. A line above the list says so.

"Browse backups" opens UrBackup's own web interface. It is offered only when "Server URL" is set in UrBackup's settings.

### Access to the history

The installer writes St0r's address and a token to `server.ini` next to the program. The token reads this one endpoint's list of
times, kinds, sizes and results from `GET /api/endpoint-history`, and nothing else: no files, file names, logs or other
endpoints. Everyone who can sign in to the computer can read it. It stops working when the endpoint is removed, renamed or
gets a new key, and when St0r's `JWT_SECRET` changes. The address is the one the installer was downloaded from, so download it from the address that the computer can
reach too. An installer downloaded over plain HTTP contains no token, nor does one from a St0r whose
`JWT_SECRET` is shorter than 32 characters.

## Still open

- A full code review. A first review (in #112) found the local protocol handling sound: it connects only to the local
  service, checks that the connection's other end is the `UrBackupClientBackend` service before sending the
  client's `pw.txt` parameter, bounds every reply, confirms each action, and its permission masks match UrBackup's
  capability bits. Fixed since: text too long for its buffer is cut at a character boundary instead of vanishing,
  and the History page says "View backups" when the server has turned file restore off.
- "Install here", which copies the program into the UrBackup folder in Program Files, is hidden until the program is
  signed (the Settings page says "Install: needs a signed build"). The copy code is kept in `shell.h` for then.
- Use on real endpoints, with the server's restrictions on and with long backups. CI starts a small backup from the app
  with a real UrBackup server on the same machine (`tests/windows-server.ps1`); pausing and resuming are not tested.
- Stack protection is on (`-fstack-protector-strong -mstack-protector-guard=global`). With no C runtime,
  `desktop.cpp` supplies the guard, which `start()` fills from `RtlGenRandom` before anything else runs, and the
  failure handler, which ends the process with `__fastfail` as MSVC's `/GS` does. CI checks it is compiled in and
  runs the result on Windows. Building needs GCC 11 or later (for `no_stack_protector` on `start()`).
- Code signing: Windows warns before running unsigned programs, and St0r's release signature does not cover Windows
  executables.
