# St0r Desktop UI (preview)

A native Windows companion for the installed UrBackup client, in St0r's look, with light and dark mode. It shows
the local client's status, starts and pauses backups, lists backup paths and logs, and opens UrBackup's own dialogs
for paths, settings, restore and Windows components. It talks only to the local UrBackup client service and leaves
the client, its service and its backup engine untouched. Actions the server has locked (UrBackup's capability bits,
St0r's managed mode) are shown as unavailable.

**Status: preview, not part of St0r releases.** This is version 0.4 of a prototype contributed in
[issue #112](https://github.com/agit8or1/St0r/issues/112). It is not built in CI, not included in release tarballs,
and not installed on endpoints. Roadmap item EP-10 tracks what is missing before it can ship.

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

The contributor has been asked to confirm that no UrBackup or other third-party source went into the prompts or was
added by hand. Their answer is recorded in issue #112.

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
the declarations in `desktop.cpp`. It has not yet been built from this repository: there is no Windows build in CI.

## Before it can ship

- A code review, including the local protocol, the `pw.txt` handling and the self-install into Program Files.
- A Windows build in CI from this source, and tests.
- Code signing: Windows warns before running unsigned programs, and St0r's release signature does not cover Windows
  executables.
- A way to deliver it to endpoints, for example through St0r's installer wrapper.
