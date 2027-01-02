<div align="center">

# St0r

**A modern management interface for UrBackup.**

[![Latest release](https://img.shields.io/github/v/release/agit8or1/St0r?label=release)](https://github.com/agit8or1/St0r/releases)
[![License](https://img.shields.io/github/license/agit8or1/St0r)](LICENSE)
[![UrBackup](https://img.shields.io/badge/UrBackup-2.5.x-4c6ef5)](https://www.urbackup.org/)
[![Platform](https://img.shields.io/badge/platform-Ubuntu%20%7C%20Debian-informational)](#requirements)
[![Build and tests](https://github.com/agit8or1/St0r/actions/workflows/ci.yml/badge.svg)](https://github.com/agit8or1/St0r/actions/workflows/ci.yml)
[![Security checks (CodeQL, Gitleaks, ShellCheck)](https://github.com/agit8or1/St0r/actions/workflows/security.yml/badge.svg)](https://github.com/agit8or1/St0r/actions/workflows/security.yml)
[![Dependency audit](https://github.com/agit8or1/St0r/actions/workflows/dependency-audit.yml/badge.svg)](https://github.com/agit8or1/St0r/actions/workflows/dependency-audit.yml)
[![Weekly review](https://github.com/agit8or1/St0r/actions/workflows/weekly.yml/badge.svg?event=schedule)](https://github.com/agit8or1/St0r/actions/workflows/weekly.yml)
[![Development status](https://github.com/agit8or1/St0r/actions/workflows/dev-status.yml/badge.svg)](ROADMAP.md)

[Quick start](#quick-start) · [Walkthrough](#watch-the-walkthrough) · [Screenshots](docs/screenshots.md) · [Documentation](#documentation) · [Roadmap](ROADMAP.md) · [Security & code quality](#security--code-quality) · [Releases](https://github.com/agit8or1/St0r/releases) · [MSP Reboot](https://mspreboot.com)
[Feature highlights](#feature-highlights) · [Security standards](#security-standards-and-controls) · [Readiness](#development-status)

</div>

---
St0r is a web interface for administrators who already run **UrBackup Server** and want a clearer way to
operate it day to day — seeing endpoint status, adjusting schedules and retention, recovering files, and
replicating the backup store offsite.

**It does not replace the backup engine.** UrBackup still performs every backup, owns the storage, and
decides what is recoverable. St0r reads UrBackup's own database and API and presents them; it changes
UrBackup's settings only where you ask it to. Stop St0r and backups carry on exactly as before.

[<img src="docs/images/github/endpoints-dark.png" alt="Endpoint list in dark theme with customer assignment, last file and image backup times, quota usage bars and online status badges" width="100%">](docs/images/github/endpoints-dark.png)

> Replication also copies deletions and corruption. St0r has no immutable copy. Offsite replication and recovery drills still need validation on a real installation.

## What sets St0r apart

- **Find missed backups.** Compare the last file and image backup for every endpoint, grouped by customer.
- **See what a successful job proves.** Track backup, offsite replication and recovery checks separately.
- **Keep UrBackup running independently.** Backups continue when the St0r interface is offline.

## Feature highlights

### Daily backup operations

- **Customer views** — Filter endpoints by customer and compare last file backup, last image backup and quota usage.
- **Live job tracking** — See bytes transferred, throughput and estimated time remaining for each running job.
- **Backup windows** — Set when backups can run and how often they repeat.
- **Retention and storage** — Adjust retention counts, excluded paths and endpoint quotas alongside UrBackup’s defaults.
- **File recovery** — Select a backup date on the calendar and download a single file or an entire folder.
- **St0r Desktop (unsigned preview)** — Start or pause backups and read logs from the Windows endpoint.

### Offsite copies and recovery drills · awaiting real-installation validation

- **Standby replication** — Copy the backup store over SSH/rsync and review transfer history and lag.
- **Failure alerts** — Get notified when an offsite replication run fails.
- **Scheduled restore tests** — Restore a known file from the offsite copy and compare it with a separately stored checksum.
- **Application recovery** — Optionally boot a disposable Windows clone in isolated Proxmox infrastructure and check a service.
- **Customer reports** — Show backup, replication and [recovery verification](docs/recovery-verification.md) as three separate results.

## Security standards and controls

- **Account access.** Optional TOTP two-factor authentication follows [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238). Only administrators can restore or delete backups.
- **Read-only access includes downloads.** Limit each account to the endpoints whose data it may retrieve.
- **Development standard.** The [MSPZero Secure Development Standard v1.0](SECURITY-ASSURANCE.md) calls for review, testing and scanning, including AI-assisted changes. See [security checks](#security--code-quality) and [workflow runs](https://github.com/agit8or1/St0r/actions) for evidence. Adoption alone does not establish compliance or certification.

## Security & Transparency

St0r can reach every backup on your server.

- **One protection:** only administrators can restore, delete or change anything, and the server enforces it.
- **Its limit:** an administrator, or anyone who controls the server, can delete all backups. St0r does not make backups
  immutable, and replication copies deletions.
- **What you need to do:** turn on two-factor sign-in, and keep a second copy that the backup server cannot delete.

[How it works and what an attacker could do](docs/security/architecture.md) · [What St0r connects to](docs/security/outbound.md) ·
[Hardening checklist](docs/security/hardening.md) · [Test evidence](docs/security/evidence.md) ·
[Verify a release](docs/security/release-verification.md) · [Supported versions](SECURITY.md#supported-versions) ·
[Advisories](https://github.com/agit8or1/St0r/security/advisories) · [Report privately](https://github.com/agit8or1/St0r/security/advisories/new) ·
[All pages](docs/security/README.md) · [MSP Zero security](https://mspzero.com/security)

---

<img src="docs/images/github/dashboard-light.png" alt="St0r dashboard: nine endpoints with eight online, fifty-six successful and three failed backup jobs over seven days, healthy replication, server resource gauges, backup storage capacity, three running backups with live progress, and one endpoint flagged as needing attention" width="100%">

---

## Why St0r

**One view of every endpoint.** Online state, last file and image backup, storage against an optional
quota, and what needs attention — in one table instead of several UrBackup screens.

**Schedules and retention without the settings maze.** Intervals, backup windows, retention counts,
excluded paths and per-endpoint quotas, grouped into labelled tabs with UrBackup's defaults beside each
field.

**Offsite replication you can actually see.** Push the backup store to a standby server over SSH/rsync,
with run history, bytes transferred, replication lag and alerting on failure.

**Restores that are actually tested.** Scheduled recovery drills restore a known canary file from the
offsite copy and check it against a checksum St0r keeps separately, and can optionally boot a Windows image
as an isolated, disposable Proxmox clone and check an application service. Backup, replication and
verified recovery are shown as three separate statuses, with a customer-facing report.
See [docs/recovery-verification.md](docs/recovery-verification.md).

**An optional Windows app for endpoints.** *St0r Desktop* shows backup status and progress, starts and pauses backups, restores files and opens
logs and settings on the PC itself, next to the unchanged UrBackup client. Contributed by
[@Dezperados](https://github.com/Dezperados). It is a preview and not code-signed yet; see
[desktop/README.md](desktop/README.md).

> Replication copies your backup store to another machine. It does not make backups immutable:
> deletions and corruption replicate too. Recovery drills show whether what reached the copy can
> actually be restored.
>
> **Verification status.** Replication and recovery drills are implemented and covered by CI tests, but
> neither has yet been verified on a real installation, and St0r has no immutable backup copy. The
> [development status](#development-status) tracks each of these separately.

---

## Watch the walkthrough

[<img src="docs/images/github/walkthrough-poster.png" alt="Download the St0r walkthrough — a three and a half minute tour of the dashboard, endpoint health, file recovery, schedules and offsite replication" width="100%">](https://github.com/agit8or1/St0r/releases/download/v3.2.116/st0r-walkthrough.mp4)

A short tour of the dashboard, endpoint health, recovering a file, schedules and retention, and offsite
replication — in both themes. GitHub will not play it inline, so the poster above **downloads the MP4**
(3:26, 6.6 MB).
[Highlight clip](https://github.com/agit8or1/St0r/releases/download/v3.2.116/st0r-highlight.mp4) —
also a download (0:45, 1.7 MB) ·
[Transcript](docs/media/st0r-walkthrough-transcript.md) — reads in the browser

---

## See it in action

A sample of the interface in both themes. The [full gallery](docs/screenshots.md) has 26 screens.

### Know what is running, right now

[<img src="docs/images/github/activity-progress-light.png" alt="Backup jobs screen showing three running backups with progress bars, data transferred, throughput and estimated time remaining" width="100%">](docs/images/github/activity-progress-light.png)

Live progress for every running job — data, throughput and time remaining — with filters by state, type,
endpoint and period. *Light theme.*

### Every endpoint, grouped by customer

[<img src="docs/images/github/endpoints-dark.png" alt="Endpoint list in dark theme with customer assignment, last file and image backup times, quota usage bars and online status badges" width="100%">](docs/images/github/endpoints-dark.png)

Last backup, quota usage and status per endpoint, filterable by state or customer. *Dark theme.*

### Recover a single file

[<img src="docs/images/github/file-browser-light.png" alt="File browser showing a calendar with backup days highlighted, a selected backup, and the files inside a folder with sizes and download buttons" width="100%">](docs/images/github/file-browser-light.png)

Pick a day, open that day's backup, browse in and download a file or a whole folder. *Light theme.*

### Replicate offsite, and prove it ran

[<img src="docs/images/github/replication-runs-dark.png" alt="Replication target detail in dark theme showing last status, lag, last sync and bytes sent, above a run history including one failed run" width="100%">](docs/images/github/replication-runs-dark.png)

Status, trigger, duration and volume for every run — including the ones that failed. *Dark theme.*

### Tune schedules and retention per endpoint

[<img src="docs/images/github/schedule-retention-light.png" alt="Endpoint settings on the schedule and retention tab showing backup intervals, backup windows and retention counts with UrBackup defaults noted" width="100%">](docs/images/github/schedule-retention-light.png)

Intervals, windows and how many snapshots to keep, with UrBackup's default beside each field.
*Light theme.*

### Watch capacity before it bites

[<img src="docs/images/github/disk-guard-dark.png" alt="Storage protection settings in dark theme showing a healthy disk guard with a usage bar against warning, critical and pause thresholds, and manual reclaim actions" width="100%">](docs/images/github/disk-guard-dark.png)

Free space against warning, critical and emergency thresholds — backups pause before the volume can
fill, and resume once cleanup reclaims space. *Dark theme.*

**[Browse all 26 screenshots →](docs/screenshots.md)**

---

## How it works

St0r runs alongside UrBackup on the same machine and talks to it three ways:

1. **Reads UrBackup's SQLite databases directly** — `/var/urbackup/backup_server.db` for clients, backups,
   images and job logs, and `backup_server_settings.db` for settings. Mostly read-only; opened read-write
   for specific actions such as deleting a backup or applying a per-endpoint setting.
2. **Calls UrBackup's HTTP API** on `localhost:55414` to start and stop backups, read live progress, save
   client settings and build pre-configured installers.
3. **Reads the backup storage folder from disk** to browse and download files. The location comes from
   UrBackup's settings database, so it follows the path UrBackup actually uses.

Its own data — accounts, customers, replication configuration and history — lives in a separate MariaDB
database and never mixes with UrBackup's.

**Installation on the same server as UrBackup is required.** The SQLite databases and the backup storage
are opened as local files, so a remote UrBackup server is not supported. St0r manages one UrBackup
instance: the one on the same host.

---

## Requirements

| Requirement | Detail |
|---|---|
| **UrBackup Server** | 2.5.x — developed and verified against **2.5.38** |
| **Operating system** | Ubuntu or Debian (the installer is `apt`-based) |
| **Runtime** | Node.js 22+, MariaDB, Nginx — installed for you by `install.sh` |
| **Location** | Same host as UrBackup Server |

Other distributions, and UrBackup releases outside 2.5.x, are untested rather than known-broken.

---

## Quick start

```bash
curl -fsSL https://raw.githubusercontent.com/agit8or1/St0r/main/install.sh | sudo bash
```

Then open `https://YOUR_SERVER_IP`. A new install uses a self-signed certificate, so your browser warns the first
time; the installer prints the certificate's fingerprint to compare. For a trusted certificate, pass
`--domain backup.example.com`.

### What the installer changes

Read this before running it on a server that already serves web content:

- **Installs packages:** Node.js 24, MariaDB, Nginx, `rsync`, `sqlite3`, `curl`, `gnupg2`, `openssh-client`. If UrBackup
  Server is absent, it installs that too.
- **Takes over Nginx's default site.** It enables its own site as the `default_server` on ports 80 and 443
  and **removes `/etc/nginx/sites-enabled/default`**. If something else already serves port 80, put St0r behind your
  existing proxy instead — the backend listens on `127.0.0.1:3000`.
- **Serves HTTPS by default.** A new install gets a self-signed certificate in `/etc/ssl/st0r`, and plain
  HTTP only redirects to HTTPS. With `curl … | sudo bash -s -- --domain backup.example.com` it gets a
  Let's Encrypt certificate with Certbot instead, falling back to the self-signed one if that fails.
  `--cert/--key/--ca` uses a certificate from your internal CA; `--behind-proxy --trusted-proxy ADDR` is for
  your own TLS-terminating proxy (only it may connect). HTTPS is required in production and plain HTTP never
  comes back by itself; installs that were plain HTTP before 3.2.152 keep working with a warning until migrated
  ([HTTPS and transport security](docs/installation.md#https-and-transport-security)).
- **Locks the API to St0r's own origin.** Other websites cannot call the St0r API from a signed-in browser
  (CORS). `CORS_ALLOWED_ORIGINS` adds trusted origins; `CORS_LOCK=false` turns the lock off.
- **Verifies what it installs.** It downloads the signed release asset and checks the signature against
  the release key inside `install.sh`, refusing anything that does not verify.
- **Creates a `st0r` system account** (no login shell, home `/var/lib/st0r`) that St0r runs as. An existing
  install that runs as the account that installed it is moved over.
- **Installs root-owned files** in `/usr/local/lib/st0r` (the updater, its launcher and a helper for the
  panel's few root actions) with the release key in `/etc/st0r`, and a sudo rule
  (`/etc/sudoers.d/st0r-update`) that lets `st0r` run the launcher and the helper and nothing else.
- **Adjusts UrBackup database permissions** — adds `st0r` to the `urbackup` group and makes
  `/var/urbackup/backup_server*.db` group-writable.
- **Creates a systemd service** `urbackup-gui` and a MariaDB database `urbackup_gui`.

### First login

The first run creates an `admin` account with **a password generated for your installation** — there is no
shared default. The installer prints it when it finishes, and it is also written to
`/opt/urbackup-gui/initial-admin-password.txt` (mode 0600) and logged once:

```bash
sudo journalctl -u urbackup-gui | grep -A3 "First run"
```

You must change it at first login. Delete the password file once you have signed in.

Manual, step-by-step installation is in [docs/installation.md](docs/installation.md).

---

## Documentation

| Topic | Where |
|---|---|
| Manual installation, configuration reference | [docs/installation.md](docs/installation.md) |
| Updating and uninstalling | [docs/installation.md](docs/installation.md#updating) |
| Recovery drills (scheduled restore tests) | [docs/recovery-verification.md](docs/recovery-verification.md) |
| Backing up St0r's own database | [docs/installation.md](docs/installation.md#backing-up-st0rs-own-database) |
| Backing up UrBackup's databases | [docs/URBACKUP_DATABASE_BACKUP.md](docs/URBACKUP_DATABASE_BACKUP.md) |
| Full screenshot gallery | [docs/screenshots.md](docs/screenshots.md) |
| Walkthrough transcript | [docs/media/st0r-walkthrough-transcript.md](docs/media/st0r-walkthrough-transcript.md) |
| Regenerating the screenshots and video | [scripts/demo/README.md](scripts/demo/README.md) |
| UrBackup API reference used by St0r | [docs/URBACKUP_API_COMPLETE_REFERENCE.md](docs/URBACKUP_API_COMPLETE_REFERENCE.md) |
| Roadmap and development status | [ROADMAP.md](ROADMAP.md) · [docs/dev-status.json](docs/dev-status.json) |
| Security policy and vulnerability reporting | [SECURITY.md](SECURITY.md) |
| Engineering, security and code quality standards | [docs/ENGINEERING_STANDARDS.md](docs/ENGINEERING_STANDARDS.md) |
| Testing, and the release checklist | [docs/TESTING.md](docs/TESTING.md) · [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Contributor and agent rules | [CLAUDE.md](CLAUDE.md) · [AGENTS.md](AGENTS.md) |
| Release history | [CHANGELOG.md](CHANGELOG.md) · [Releases](https://github.com/agit8or1/St0r/releases) |

---

## Development status

<!-- dev-status:start (generated by scripts/dev-status.mjs from docs/roadmap.json; do not edit) -->
[![Development completion](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fagit8or1%2FSt0r%2Fmain%2Fdocs%2Fbadges%2Fdevelopment.json)](ROADMAP.md#how-progress-is-measured)
[![Testing & validation](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fagit8or1%2FSt0r%2Fmain%2Fdocs%2Fbadges%2Ftesting.json)](ROADMAP.md#how-progress-is-measured)
[![Production readiness](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Fagit8or1%2FSt0r%2Fmain%2Fdocs%2Fbadges%2Freadiness.json)](ROADMAP.md#how-progress-is-measured)

<a href="ROADMAP.md"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/dev-status-dark.svg">
  <img alt="Development status: development completion 99.1%, testing and validation 96.7%, production readiness 68.4%; progress by area and the state of backups, replication, verified recovery and immutable backups" src="docs/dev-status.svg" width="880">
</picture></a>

**Development completion 99.1%** · **Testing & validation 96.7%** · **Production readiness 68.4%**. These measure different things and are never combined; they cover the 92 current-release items, and 23 future items are listed but not counted.

Validated **63** · Implemented, tested **26** · Implemented, untested **2** · In development **1** · Future **23**.

| Capability | State |
|---|---|
| Successful backups | **Verified in production** |
| Successful offsite replication | **Implemented, not yet verified on a real installation** |
| Verified recovery | **Implemented, not yet verified on a real installation** |
| Immutable backups | **Not available** |

<details><summary>Progress by area</summary>

| Area | Current items | Future items | Development | Testing & validation | Production readiness |
|---|---:|---:|---:|---:|---:|
| UrBackup integration | 7 | 1 | 100% | 85.7% | 57.1% |
| Backup management and scheduling | 4 | 1 | 100% | 100% | 100% |
| File and image backup management | 5 | 0 | 100% | 100% | 60% |
| Endpoint management | 10 | 0 | 100% | 90% | 60% |
| Backup restoration and recovery | 4 | 1 | 81.2% | 75% | 50% |
| Offsite replication | 4 | 1 | 100% | 100% | 0% |
| Recovery verification and automated restore testing | 5 | 2 | 100% | 100% | 60% |
| Storage and retention management | 5 | 0 | 100% | 100% | 80% |
| Backup integrity and ransomware resilience | 1 | 4 | 100% | 100% | 100% |
| Alerts and notifications | 3 | 1 | 100% | 100% | 33.3% |
| Customer reporting | 3 | 1 | 100% | 100% | 33.3% |
| Security and access control | 21 | 2 | 100% | 100% | 76.1% |
| Clientst0r and Rem0te integrations | 2 | 5 | 100% | 100% | 0% |
| Installation and upgrades | 4 | 2 | 100% | 100% | 100% |
| User interface and experience | 6 | 1 | 100% | 100% | 100% |
| Testing and production readiness | 8 | 1 | 100% | 100% | 100% |

</details>

[Roadmap](ROADMAP.md) · [How progress is measured](ROADMAP.md#how-progress-is-measured) · [Status data (JSON)](docs/dev-status.json) · roadmap as of 2026-12-30
<!-- dev-status:end -->

---

## Known limitations

- **The first-run password is written to disk.** Generated per installation, not shared, but it sits in
  `/opt/urbackup-gui/initial-admin-password.txt` at mode 0600 (readable by the St0r service user only) until
  you change the password and delete the file. It is never written to the service log.
- **The default certificate is self-signed.** Browsers warn until you trust it or run the installer with
  `--domain` for a Let's Encrypt certificate.
- **One UrBackup server per installation**, on the same host. There is no aggregated view across several
  UrBackup servers.
- **Ubuntu and Debian only.** The installer assumes `apt`.
- **The installer disables Nginx's default site**, which can disrupt an existing web server.
- **St0r writes to UrBackup's databases** for some operations. Keep your own backup of `/var/urbackup`.
- **No immutable backups.** Nothing in St0r makes a backup copy append-only or WORM; root on the backup server
  or on the standby can delete or encrypt backups.
- **Replication is push-only over SSH/rsync** to a standby server, and it is a copy, not an independent
  verified restore. File-restore drills check the copy; boot drills support one image/firmware
  combination (Windows, UEFI/GPT, on Proxmox VE 8.4+).

---

<a id="security-assurance"></a>

## Security & Code Quality

Security, reliability and code quality are ongoing priorities throughout St0r's development. We use several
layers of automated testing, code analysis and routine security review to find potential vulnerabilities,
improve performance and keep the software reliable.

Our development practices include:

- **Routine security reviews.** Regular reviews of the application code and its security controls, to find
  weaknesses and insecure coding practices.
- **Vulnerability and CVE monitoring.** Published security advisories are monitored against every dependency
  St0r uses, for known vulnerabilities and emerging risks.
- **Automated code analysis.** Automated checks for coding errors, insecure patterns, poor code construction,
  unnecessary complexity and duplication.
- **Dependency and supply-chain security.** Third-party libraries are reviewed for security, maintenance,
  licensing and compatibility. Locked dependencies are integrity-checked. CI makes a bill of materials for each
  commit on `main`, and releases include one since 3.2.172.
- **Credential and secret protection.** Automated checks help prevent the accidental exposure of passwords, API
  keys, tokens and other sensitive information.
- **Performance and efficiency.** Reviews of page load size, API request volume, startup time and resource use.
- **Automated and regression testing.** Tests of the application's functions and its existing security
  controls, so that development and updates are less likely to introduce problems.
- **AI-assisted code review.** AI-assisted development and review tools are used alongside conventional
  engineering and automated analysis, to help find defects and opportunities for improvement.
- **Ongoing security audits.** Routine incremental reviews, and periodic comprehensive audits of the source code,
  dependencies, application security and development practices.
- **Responsible vulnerability management.** Reported security concerns are investigated and prioritized by
  severity, exposure and potential impact. Fixes ship in signed releases, with published advisories.

We believe in transparency, continuous improvement and responsible vulnerability disclosure. No software can be
guaranteed free of vulnerabilities, but we are committed to continually improving the security, reliability and
quality of St0r.
<!-- ExploitHound: add the sentence from docs/ENGINEERING_STANDARDS.md section 2.9 here once repository scanning is
     verified as configured. -->

**If you discover a potential security concern, please report it privately as described in our
[Security Policy](SECURITY.md).** Do not report it in a public GitHub issue: use a
[private security advisory](https://github.com/agit8or1/St0r/security/advisories/new), or email the maintainer.

The live results of the checks are in [GitHub Actions](https://github.com/agit8or1/St0r/actions). How we work is
in the [engineering standards](docs/ENGINEERING_STANDARDS.md), the [testing guide](docs/TESTING.md) and the
[contributing guide](CONTRIBUTING.md). MSP Zero's common rules are in the
[secure development standard](SECURITY-ASSURANCE.md). Badges show the last run of a job, not a security rating.

Sign-ins, access to backup data and every change made through St0r are recorded in a searchable audit log
(**Audit Log**, administrators only).

## Support and contributions

Questions and bug reports: [GitHub Issues](https://github.com/agit8or1/St0r/issues).
Pull requests are welcome — please open an issue first for anything substantial, and see
[CONTRIBUTING.md](CONTRIBUTING.md).

**Credits.** [@Dezperados](https://github.com/Dezperados) came up with St0r Desktop, the optional Windows app, and
contributed its original design and source ([#112](https://github.com/agit8or1/St0r/issues/112)). They also asked for the
phone and tablet layout and supplied a working set of changes for it
([#107](https://github.com/agit8or1/St0r/issues/107)).

---

## MSP Reboot

St0r's author also runs **[MSP Reboot](https://mspreboot.com)** — MSP consulting on pricing, operations,
margins, service delivery and technology strategy, from a former 25-year MSP owner, offering a free
introductory hour.

**Hosting and support for St0r are available through MSP Reboot** if you would rather not run it yourself,
or want someone to call when it matters. [Get in touch](https://mspreboot.com) for what that covers.

None of it is required: St0r is MIT-licensed and self-hosted, the software is free to run with no paid
tier, and bug reports are handled in the open on [GitHub Issues](https://github.com/agit8or1/St0r/issues)
whether or not you are a customer.


## MSP Zero ecosystem

This project is part of [MSP Zero](https://mspzero.com/), an independent collection of six free, self-hosted tools built from 24 years of MSP operations. Each product stands on its own; connections between products are optional. See [all products, current status and installation guides](https://mspzero.com/).

| Project | What it does |
|---|---|
| [Clientst0r](https://github.com/agit8or1/clientst0r) | MSP operations, PSA, service desk and customer documentation |
| [Rem0te](https://github.com/agit8or1/rem0te) | Self-hosted RMM and remote support |
| [OPNMGR](https://github.com/agit8or1/OPNMGR) | OPNsense firewall fleet management |
| [Depl0y](https://github.com/agit8or1/Depl0y) | Proxmox infrastructure and hardware management |
| [St0r](https://github.com/agit8or1/St0r) | UrBackup administration and recovery verification |
| [m0nitor](https://github.com/agit8or1/m0nitor) | Network traffic visibility and security monitoring |

---

<div align="center">
<sub>Project managed by <b>Mia</b> the GSD 🐾 · <a href="https://mspreboot.com">mspreboot.com</a></sub>
</div>
