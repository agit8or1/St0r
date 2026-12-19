# St0r Desktop UI (preview)

A native Windows companion for the installed UrBackup client, in St0r's look, with light and dark mode. It shows
the local client's status, starts and pauses backups, lists backup paths and logs, and opens UrBackup's own dialogs
for paths, settings, restore and Windows components. It talks only to the local UrBackup client service and leaves
the client, its service and its backup engine untouched. Actions the server has locked (UrBackup's capability bits,
St0r's managed mode) are shown as unavailable.

**Status: preview, not part of St0r releases.** This is version 0.4 of a prototype contributed in
[issue #112](https://github.com/agit8or1/St0r/issues/112). CI compiles it on every change (see *Building*), but it
is not run or signed there, not included in release tarballs, and not installed on endpoints. Roadmap item EP-10 tracks what is missing before it can ship.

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
| `src/local.h` | The local UrBackup protocol: checks the TCP peer is the UrBackup service, sends commands, parses the replies |
| `src/shell.h` | Tray icon, status refresh worker, copying itself into the UrBackup folder |
| `src/pages.h` | The five pages: Overview, Backups, Restore, Logs, Settings |
| `src/St0rLogo.h`, `src/St0rLogo.svg` | St0r's logo, as an embedded PNG and as SVG |
| `src/make.sh` | Build script |

## Building

`src/make.sh` builds a freestanding 64-bit Windows program with no C runtime and no outside libraries. It needs GNU
`as` and `ld` with PE support (`ld -V` lists `i386pep`) and `g++`; it writes import stubs for the Windows DLLs from
the declarations in `desktop.cpp`. The *Desktop UI build* workflow (`.github/workflows/desktop.yml`) builds it on
every change to `desktop/`, fails on compiler warnings, and checks the result is a 64-bit Windows GUI program with the
expected imports. It does not run it, sign it or publish it.

## Before it can ship

- A full code review. A first review (in #112) found the local protocol handling sound: it connects only to the local
  service, checks that the connection's other end is the `UrBackupClientBackend` service before sending the
  client's `pw.txt` parameter, bounds every reply, confirms each action, and its permission masks match UrBackup's
  capability bits. Fixed since: text too long for its buffer is cut at a character boundary instead of vanishing,
  and the Restore page says "View backups" when the server has turned file restore off.
- "Install here", which copies the program into the UrBackup folder in Program Files, is hidden until the program is
  signed (the Settings page says "Install: needs a signed build"). The copy code is kept in `shell.h` for then.
- Tests that run it on Windows (CI only compiles it).
- Stack protection is on (`-fstack-protector-strong -mstack-protector-guard=global`). With no C runtime,
  `desktop.cpp` supplies the guard, which `start()` fills from `RtlGenRandom` before anything else runs, and the
  failure handler, which ends the process with `__fastfail` as MSVC's `/GS` does. CI checks it is compiled in; it has
  not yet been run on Windows. Building needs GCC 11 or later (for `no_stack_protector` on `start()`).
- Code signing: Windows warns before running unsigned programs, and St0r's release signature does not cover Windows
  executables.
- A way to deliver it to endpoints, for example through St0r's installer wrapper.
