# Changelog

All notable changes to St0r (UrBackup GUI) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- St0r Desktop 0.10 restores files and folders (EP-10): a file backup in the history opens like a folder, and what is chosen comes
  back as a copy in Documents or to where it was. It shows and restores only what the signed-in Windows account may read.
  Backups it cannot open itself, and image backups, open in St0r's web interface; *Restore guide* leads to the steps for a whole computer.
- St0r Desktop shows how far a running backup or restore is: progress, amount, speed and time left.
- A page of St0r that needs an account returns to that page after signing in.

### Changed
- A backup that is still looking for changed files is shown as *Preparing*, with the estimated time left, instead of "0%" and
  "0 B / Unknown", which looked as if it was stuck. That step can take longer than copying the files.
- `GET /api/endpoint-history` also gives the endpoint's own name and the ids of its stored backups.

### Fixed
- St0r Desktop did not show the size of backups over about 21 GB.

## [3.2.177] - 2027-01-01

St0r Desktop, the optional Windows app built on the one Dezperados contributed (#112), shows the computer's full backup history.
No database migrations and no new settings. Computers that already have the app need to download "Windows + St0r Desktop" again.

### Added
- St0r Desktop 0.9 shows the computer's full history from St0r (EP-10): file and image backups, restores, failed jobs and backups
  cleaned up since, also right after an installation and while UrBackup is not connected. The installer gives the app a
  token that reads this list for its own endpoint and nothing else (`GET /api/endpoint-history`). St0r needs HTTPS with
  a certificate Windows trusts; otherwise the app lists the file backups the UrBackup client knows, and says why.

## [3.2.176] - 2027-01-01

St0r Desktop lists the computer's backups, and updating it no longer interrupts them. No database migrations and no new settings.

### Fixed
- Installing "Windows + St0r Desktop" over the same endpoint's UrBackup client no longer removes that client (EP-10). Removing
  it cut the connection for some minutes, stopped a running backup, cleared the last backup time, and left the
  computer without access to its earlier backups. Now only the app is added or updated. The installer has an option to
  reinstall the client anyway (`/REINSTALL=1`); another endpoint's client is still replaced. The standard Windows download
  is unchanged.
- St0r Desktop 0.8 (EP-10): while UrBackup connects, which starts 3 minutes after every start, the app said "Not connected"
  without a reason. It now says that it is connecting, or why it cannot: the server does not answer, refuses the computer, or
  is not set.

### Added
- St0r Desktop 0.8 lists the computer's file backups on the server on its Restore page, and takes "Last file backup" from
  there too (EP-10).

## [3.2.175] - 2027-01-01

St0r Desktop shows the right connection state. No database migrations and no new settings.

### Fixed
- St0r Desktop 0.7 (EP-10): right after installing or restarting, the Backups page said "No server connected" while the
  computer was connected. It now says "Getting ready" until the server accepts commands, and checks every 5 seconds. A
  computer the server refuses is no longer shown as connected. To get it, download "Windows + St0r Desktop" again.

## [3.2.174] - 2026-12-31

UrBackup can update itself on Debian 12 and 13. No database migrations and no new settings.

### Added
- UrBackup updates on Debian 12 and 13 (URB-5). New installations get UrBackup from its maintainer's signed package
  source, so automatic updates work there as on Ubuntu. Existing servers are not changed: the About page offers to add the
  source. apt accepts only that source's own key for it, and takes only `urbackup-server` from it.

### Changed
- Dependency updates: nodemailer 11.2.1 and lucide-react 1.96.0. For the build and test tools only: vite 8.4.6,
  @vitejs/plugin-react 6.4.0, typescript-eslint 8.77.0, globals 17.15.1 and playwright-core 1.66.1, and newer versions of
  the GitHub Actions.

### Security
- The test tools use ws 8.23.4, which fixes GHSA-25qv-j4h4-x525 and GHSA-8862-65x6-997w. St0r itself does not use this
  package.

## [3.2.173] - 2026-12-30

Fewer false alerts in the Security Center, and honest UrBackup update messages. No database migrations, no new settings
and no dependency updates.

### Changed
- The Security Center raises fewer false alerts (SEC-19). "Needs attention" is now only for a problem St0r observed. What it
  cannot see, or what can be a deliberate choice, is shown as "Check yourself", without a severity and never as OK:
  replication that is off, storage protection, forwarding of the audit log, endpoints without a recovery drill or a
  customer, read-only accounts with several customers, automatic UrBackup updates that are off, and alert channels.
- UrBackup's own web interface is OK when it answers on this server only, with or without a password. Without a password
  it is still a finding when it listens on the network. A local address in the IPv6 table is now recognised as local.
- A failed or outdated recovery drill is a finding, also when that endpoint never passed one. Replication that is on
  without an active target is a finding.
- Automatic UrBackup updates are a finding when the last one failed or none ran for three days. Until now "on" was enough.

### Fixed
- St0r said "UrBackup server is up to date" on servers without a package source for UrBackup, whatever had been released.
  This affects Debian, where the installer uses UrBackup's own package file. St0r now compares with UrBackup's latest
  release there, and says when a newer version has to be installed by hand (URB-5).

## [3.2.172] - 2026-12-30

One database migration (017, a table for accepted findings). No new settings and no dependency updates.

### Added
- **Security Center** for administrators: 28 read-only checks of accounts, exposure, keys, backups, recovery, audit and
  versions, each with the reason, steps, how to verify and how to go back. What St0r cannot see is shown as unknown.
  Findings can be accepted for a limited time with a reason and an owner. The report can be printed or exported, without
  names unless you ask for them. It changes nothing and sends nothing (SEC-19).
- Security and transparency pages in `docs/security`: what an attacker could do, hardening, every outside connection,
  a safe recovery exercise, how to verify a release, and each security statement with its evidence (TST-9).
- Releases get bills of materials and a signed checksum file (SEC-22).

### Fixed
- The About and Documentation pages offered an install script and a package from St0r's own server, which it does not
  have. They now point to GitHub, where the script checks the release's signature.
- Several security statements said more than St0r does, for example that all stored credentials are encrypted (SEC-17).

## [3.2.171] - 2026-12-30

A security release; updating is recommended, above all if people other than administrators sign in to St0r. No database
migrations and no new settings. Dependency updates: tar 8.2.3 and, for the build tools
only, minimatch 11.0.31.

### Security
- The server and both agent installation paths now verify a pinned NodeSource setup script before running it as root. A failed download or checksum stops installation. Fresh installs that need Node.js require HTTPS access to raw.githubusercontent.com.
- The list of UrBackup client versions in St0r's API (`/api/system-update/client-versions`) returned every endpoint's
  name, client version and online state to any signed-in user. Like every other list, it now holds only the endpoints of
  the user's customers; administrators still see all of them (SEC-23).
- Backups of St0r's own database can now be read only by St0r's service account. They hold password hashes and
  two-factor secrets, and were readable by every account on the server. The update also restricts the ones already
  there; copies you moved elsewhere are not changed. The same applies to a backup file while it is uploaded for a
  restore, and the temporary file with the database password now has its own private folder (SEC-23).
- Updated tar to 8.2.3, which fixes three problems with paths and links that lead outside an archive's folder
  (GHSA-4fq2-59rh-c7cw, and on Windows GHSA-q375-c72j-q2hj and GHSA-h4px-73qx-fmc4). St0r does not unpack archives with
  it; only the installation of the sqlite3 module uses it. The build tools use minimatch 11.0.31 (GHSA-p9q2-3w37-w9wr)
  (SEC-10).

### Changed
- St0r Desktop, the optional Windows app, is credited to its contributor, Dezperados, on the About page and in the README
  (EP-10, #112).

## [3.2.170] - 2026-12-29

St0r Desktop 0.6, built on the app Dezperados contributed (#112): the optional Windows app is easier to find, can start with Windows in the tray, and says what is
missing instead of only "Unavailable". No database migrations, no new settings and no dependency updates.

### Changed
- The "Windows + St0r Desktop" installer puts a St0r Desktop UI shortcut on the desktop, next to the Start menu entry,
  and opens the app when it is done (EP-10, #178). A silent install (`/S`) does not open it.

### Added
- The same installer can start St0r Desktop with Windows and keep it in the tray: a checkbox, off by default
  (`/TRAY=1` for silent installs). A reinstall keeps the choice. UrBackup's own tray icon stays (EP-10, #178).

### Fixed
- St0r Desktop 0.6 (EP-10, #178). To get it, download "Windows + St0r Desktop" again and run it.
  - Logs could not be read without administrator rights. The Logs page now opens UrBackup's log window as
    administrator, and so do the buttons for paths, components and settings.
  - It says why a backup cannot be started ("No server connected" or "Turned off by the server") instead of only
    "Unavailable", and which step failed when it cannot reach the UrBackup service.

## [3.2.169] - 2026-12-28

Requests refused for lack of access are now in the Audit Log, and St0r's optional Windows desktop app gets its first
round of fixes. No database migrations and no new settings. One dependency update: Nodemailer 11.

### Added
- The Audit Log records requests refused because the signed-in user lacks access, as `access.refused`: who, from
  which address, what they requested, why it was refused and, where known, the endpoint and file. This covers writes by
  read-only accounts, administrator-only pages, endpoints and customers not assigned to the user, paths outside a
  backup, and accounts that must change their password first. An identical refusal is recorded at most once every
  10 minutes (SEC-9, #174).

### Changed
- **Check your alert email addresses.** An alert is no longer sent if its sender address is malformed, or if none of its
  recipients is valid. `st0r@example.com` and `St0r <st0r@example.com>` work as before; an address wholly in quotes, or
  followed by other text, does not. After updating, use a rule's test button on the Alerts page (ALR-2, #173).

### Fixed
- St0r Desktop 0.5, from Dezperados' feedback (EP-10, #112, #175). To get it, download "Windows + St0r Desktop" again
  and run it; like every St0r Windows installer, it replaces the client that is there.
  - The current activity and the time of the last file backup use the same words as the web interface, instead of
    UrBackup's codes such as `INCRI`. The last backup is labelled as a file backup, which is what it is, and an idle
    connection is shown as connected or not. A running backup is followed every 5 seconds instead of 15.
  - It has its icon in the Start menu and in Installed apps.
  - Closing its window now ends it, so there is one tray icon, UrBackup's. "Close to tray" on its Settings page keeps it
    running with an icon of its own, as before.
  - The "Preview 0.4" label is gone; the version is on its Settings page.

### Security
- Updated Nodemailer to 11.2.0, which stops a hostile mail server from blocking St0r during sign-in
  (GHSA-6jq5-7362-344c) and refuses malformed addresses instead of guessing what they mean (ALR-2, #173).
- Replication alerts keep recipient addresses, webhook URLs and raw transport errors out of the service log (REP-4, #173).

## [3.2.168] - 2026-12-28

A privacy release: St0r's service log keeps far less about endpoints, users and requests, and no longer quotes
UrBackup's replies. No database migrations, no dependency changes and no new settings.

### Changed
- **Check this if a script or log collector reads St0r's log.** `[audit]` lines in the service journal are now
  `[audit]` followed by one JSON object, instead of `action by user from address key=value`. The Audit Log page, its
  CSV export and the `audit_logs` table are unchanged (SEC-9, #162).
- Many other log lines are now fixed messages. Request lines show only the method (`HTTP GET request`), not the path,
  and requests refused for lack of access no longer name the user, endpoint or file. Some messages, such as those about
  removing or disabling endpoints and about storage use, still name the endpoint. Successful changes, sign-ins, failed sign-ins and
  downloads still record who did what in the Audit Log. Refused requests are not recorded there, so the log
  now shows that one was refused but not whose it was (SEC-6, #162).

### Security
- Installer downloads no longer copy UrBackup's error text into St0r's log or the Linux download's error message. That
  text could include the request address, which carries the endpoint's authentication key. Failures now show a fixed
  message, and the log names the endpoint only by its numeric ID, so look in UrBackup's own log for the cause. The
  download routes also refuse anything but a single numeric endpoint ID (#156).
- St0r's log no longer contains the requests it sends to UrBackup or the text of the replies, even with debug logging
  on; only the HTTP status and UrBackup's error codes are kept. This includes replies to a settings save that UrBackup
  does not confirm and replies that are not valid JSON, which were also quoted in error messages. Messages from the
  UrBackup service about starting backups, adding or renaming endpoints and authentication keys no longer include
  endpoint names, IDs or error details. The `[audit]` lines still name the endpoint, and errors shown in St0r still
  give the reason, or the HTTP status if the reply could not be read (SEC-6, #158, #160).
- When UrBackup has no stored authentication key for an endpoint, the key St0r generates now comes from a
  cryptographically secure random source. Existing keys are unchanged. Messages about adding endpoints, reading keys
  and deleting backups directly in UrBackup's database no longer include names, IDs, paths or error details
  (SEC-6, #161).
- The log no longer includes the first two digits of a two-factor code entered while turning 2FA on. That step now
  accepts only a six-digit code (SEC-6, #162).

### Development
- CI and the OSS Scanner image build the agent only from its committed lockfile. The scanner image pins its Node.js
  base by digest, and Dependabot checks it weekly (TST-6, #163, #164, #165).

## [3.2.167] - 2026-12-27

A second, optional Windows download that adds St0r's own desktop app. One small database migration (016), which the
updater applies automatically, and no dependency changes.

*Corrected after release: these notes first said there were no database migrations, and left out #150.*

### Added
- **Windows + St0r Desktop (preview)**, a second Windows download on an endpoint's page: UrBackup's client
  with the endpoint's settings, plus a native St0r app for status, backups, restore, logs and settings. The standard
  Windows download is unchanged. The app needs 64-bit Windows, has its own uninstaller, and is not code-signed, like
  St0r's other Windows installers. Contributed by Dezperados (EP-10, #112, #154).
  Starting, pausing and resuming backups from the app has not been tested against a server yet.

### Fixed
- The About page no longer scrolls sideways at phone widths when an update or a long version is shown (#152).
- Agit8or Connect: queued backup events are tied to the endpoint's customer assignment, so after an endpoint moves to
  another customer its waiting events are no longer sent under the old one (#150). Migration 016 adds an empty
  `assignment_id` column to three Connect tables. If Connect is on, backup events still waiting when you update are
  dropped, and the next collection sends each endpoint's current status. Connect is off by default.

### Security
- Demo setup uses direct database client calls and passes SQL on standard input. Only a separate
  demo database can be reset. The capture environment quotes values and is created with mode 0600.
- Privilege tests pass temporary paths and arguments as data to fixed shell scripts.

## [3.2.166] - 2026-12-26

Agit8or Connect hardening. Connect is off by default; installations that have not turned it on are unaffected.
No database migrations and no dependency changes.

### Changed
- **Action needed if Agit8or Connect is on:** `AGIT8OR_CONNECT_ALLOWED_SOURCES` is now required. Set it in
  `backend/.env` to the addresses or CIDR blocks the approved ClientSt0r hub connects from **before updating**. If it is
  empty, malformed or too broad (IPv4 wider than /16, IPv6 wider than /32), Connect stays off and its status says why.
  The list now also covers discovery and health, and other addresses are refused before the request body is read
  (`403 source_not_authorised`, previously `source_not_allowed`) (INTG-5, #142).
- Connect only runs the protocol routes and event types St0r implements, chosen explicitly (INTG-5, #143).

### Fixed
- Agit8or Connect re-checks the live connection, its grants and the kill switch, under a database lock, before it acts.
  A pause, revocation, grant change or kill switch that lands while a request is in progress is no longer missed or
  overwritten when issuing tokens, reading the customer directory, receiving events, pairing, rotating keys or
  collecting backup status (INTG-4, INTG-5, INTG-6, #144-#149).
- Backup incidents sent over Connect have unique IDs. Two connections reporting the same problem, or two incidents in
  the same second, could collide (INTG-4, #149).

### Documentation
- Added the security assurance standard (`SECURITY-ASSURANCE.md`), with source evidence and OpenSSF Scorecard
  workflows (#141).

## [3.2.165] - 2026-12-22

### Changed
- `desktop/` (preview source of the St0r desktop UI for the Windows UrBackup client; not built, shipped or installed):
  it is now compiled with stack protection, and the Desktop UI build checks that it is. The protection has not yet
  been run on Windows. "Install here" is hidden until the program is code-signed (EP-10, #127).
- The St0r server itself is unchanged from 3.2.164: no migrations, no configuration and no dependency changes.

## [3.2.164] - 2026-12-22

### Changed
- Dependency updates. **ssh2 1.17 → 2.0**, used for the SSH connection that installs the St0r agent on a server
  (Servers page). St0r's connection and host-key checks are unchanged. ssh2 2.0 offers the post-quantum
  `mlkem768x25519-sha256` key exchange first where Node.js supports it, no longer offers zlib compression by default,
  drops a workaround for Cisco SSH 1.25 servers and needs Node.js 16 or later (St0r needs 22). Also nodemailer 10.6.7,
  and in the web interface Vite 8.4.4, React Router 7.18.8, lucide-react 1.94 and typescript-eslint 8.76 (#128–#131,
  via #138).

### Fixed
- Demo tooling (maintainers only; an install never runs it): `scripts/demo/build-demo-data.mjs` and
  `capture-video.mjs` no longer write to the fixed paths `/tmp/st0r-demo` and `/tmp/st0r-media`. They use a new
  private directory unless `--out` is given, and refuse an `--out` that is a symbolic link or belongs to another user
  (#134, #136).

## [3.2.163] - 2026-12-22

### Added
- **Agit8or Connect with ClientSt0r** (INTG-4, INTG-5, INTG-6). **Off by default**; with
  `AGIT8OR_CONNECT_ENABLED` unset nothing changes and every Connect path answers 404. Turning it on creates no
  connection: an administrator approves each one. See `docs/agit8or-connect.md`. It has been tested against
  upstream's reference peer, not yet against ClientSt0r, which does not implement Connect yet.
  - **Connections** (Settings → Integrations → Connected Applications): pair with a ClientSt0r installation by
    invitation code or Quick Connect, in either direction. Both sides show a verification code and both
    administrators approve. Quick Connect shows the addresses the name resolves to, and St0r only ever contacts
    the ones you tick. Connections can be tested, synced, paused, resumed, have their keys rotated, be disconnected
    or revoked, and a kill switch stops all of them. Approvals, customer mapping, directory decisions, event types
    and releasing the kill switch ask for your password (and 2FA code) again.
  - **Customer directory** (customer-directory/1): offer selected St0r customers to ClientSt0r (none by default),
    and import its shared companies after reviewing a preview: create, link to an existing customer, rename, skip,
    or resolve a conflict, up to 500 at a time. Never links by name, grants access, deletes a customer or starts a
    backup.
  - **Backup status** (st0r-clientst0r/1): for customers mapped on a connection, and only the event types an
    administrator approves on it, St0r sends each backup client's health (current, overdue, failed, unknown) and its
    backup alerts (failed, out of date) as incidents that are raised, updated and resolved, judged by the rules on
    the Alerts page. ClientSt0r's ticket status is shown on the incident; a closed ticket never marks a backup
    healthy. Events are queued and retried with backoff; failed ones can be retried from the page. Only identifiers
    and states are sent: no names, paths, sizes or credentials.
  - **Security:** per-connection Ed25519 signing keys stored encrypted with a key derived from `APP_SECRET_KEY`;
    DPoP-bound access tokens; signed, de-duplicated events with replay protection; a tamper-evident audit log
    without secrets; optional `AGIT8OR_CONNECT_ALLOWED_SOURCES` to limit which addresses may call the Connect API;
    `node dist/connect/cli.js kill-switch status|on|off` on the server.
  - The upstream Agit8or Connect host kit (SDK 1.3.0-rc.1, catalog 0.4.0) is vendored unchanged in
    `backend/src/vendor/agit8or-connect` and verified against its checksums at startup.
  - New tables only (migrations `013_agit8or_connect.sql`, `014_connect_customer_directory.sql`,
    `015_connect_backup_status.sql`); UrBackup's databases are not touched.
  - **Existing installs that turn Connect on** add two nginx locations by hand (`docs/agit8or-connect.md`): the
    updater does not rewrite the nginx site. New installs get them automatically.
- `desktop/`: the source of a preview St0r desktop UI for the Windows UrBackup client, contributed in #112 under the
  MIT License. It is not built, shipped or installed yet; see `desktop/README.md`.

## [3.2.162] - 2026-12-18

### Fixed
- Endpoint installer downloads: St0r now refuses an installer from UrBackup larger than 256 MiB instead of reading
  it all into memory. UrBackup's own installers are well under this (about 61 MB for Windows).

### Documentation
- Configuration reference and `.env.example`: keep `URBACKUP_API_URL` on `localhost`. The UrBackup API is plain HTTP
  and carries UrBackup's admin login and the endpoint installers.

## [3.2.161] - 2026-12-18

### Fixed
- Regenerating an endpoint's authentication key with a malformed endpoint ID now gets a clear 400 error instead of
  being passed to UrBackup as an invalid ID. Disabling and enabling an endpoint no longer accept IDs such as `12abc`.

## [3.2.160] - 2026-12-17

### Added
- About page: a **Security & Code Quality** section. It lists how St0r is built and tested, with links to the
  security policy, private vulnerability reporting, the repository and the live automated checks. It shows
  practices, not scores or pass marks.
- README and SECURITY.md: the same statement, plus live badges for the security checks and the dependency audit.
  New guides: CONTRIBUTING.md, docs/TESTING.md and docs/RELEASE_CHECKLIST.md.
- A weekly review over the whole repository. It writes an audit report that gives every check one state: PASS,
  FAIL, WARNING, NOT RUN, NOT APPLICABLE or UNAVAILABLE. It also checks for deprecated, outdated and unmaintained
  dependencies, and for the end of the Node.js support window.

### Changed
- The build now fails on new code quality debt: more complex or longer functions, new oversized modules, more
  duplicated code or new polling timers, measured against a recorded baseline. It also fails when test coverage
  falls below the recorded floor.
- docs/engineering-standards.md is now docs/ENGINEERING_STANDARDS.md, the single authoritative standard, with how
  St0r meets it.
- About page: the Node.js requirement now reads 22+ (it said 20+, but the installer has required Node.js 22 since
  3.2.151).
- New installs get Node.js 24, the current long-term support release, instead of Node.js 22, which reaches end of
  life on 2027-04-30. St0r still runs on Node.js 22, and CI tests both. Updates move a Node.js 22 install that came
  from NodeSource (as `install.sh` sets up) to Node.js 24 through apt; any other Node.js is left alone with a note in
  the update log. See docs/installation.md, *Updating*.
- Remote agent installers install Node.js 24 instead of Node.js 20, which reached end of life on 2026-04-30.

### Security
- Two-factor authentication no longer uses the speakeasy library, which has had no release since 2016. Codes are
  now checked by St0r's own RFC 6238 implementation on Node.js's built-in crypto, compared in constant time. 2FA
  already set up keeps working with the same authenticator app; nothing needs to be enrolled again.

## [3.2.159] - 2026-12-17

### Fixed
- Replication: the run history could show far fewer bytes sent than were copied (for example 32 KB for a 3 MB file),
  because rsync's progress output was read in arbitrary chunks. The figure now comes from rsync's own summary.
- Installer: when nginx rejected a new site, the rollback could restore an older backup instead of the newest one.
- Installer: a `*` in the `--behind-proxy` list of trusted proxies could expand into file names; it now reaches nginx
  as typed.
- Installer and updater: two checks (the libc type, and the service user's `urbackup` group) could fail at random.

### Security
- Every shell script in the repository is now checked by ShellCheck in CI, and every dependency by OSV-Scanner as
  well as npm audit. Dependency licences are checked against a policy. Every security exception must name an owner
  as well as a reason and an expiry.

## [3.2.158] - 2026-12-15

### Fixed
- On the smallest phones (320 px wide), eight pages still scrolled sideways by a few pixels: Dashboard, Activities,
  Documentation, Servers, Settings, endpoint details, endpoint settings and the recovery report. Their headers and
  filter buttons now wrap, and the dashboard cards fit. The desktop layout is unchanged.

## [3.2.157] - 2026-12-14

### Added
- **Phones and tablets** (#107, thanks to @Dezperados for the request and a working set of changes). Below 1024 px
  wide the sidebar is a drawer behind a menu button that closes when you pick a page, press Escape or tap outside it.
  Pages no longer scroll sideways (before, every page did on a phone): tab bars scroll, header buttons wrap, tables
  scroll inside their own box, and dialogs taller than the screen scroll. Buttons are at least 44 px tall, and form
  fields use 16 px text so iPhones do not zoom in. The desktop layout and the look are unchanged.

## [3.2.156] - 2026-12-14

### Changed
- **Fresh installs get Node.js 22**, and the installer upgrades an older Node.js. It installed Node.js 20, which reached
  end of life in April 2026 and is older than `tar` 8 (since 3.2.151) and `helmet` 9 support; it also accepted Node.js 18,
  which cannot build the web interface. Existing installations on Node.js 20 keep working, but should move to
  Node.js 22: re-run `install.sh`, or install Node.js 22 and update. A test checks that the installer's Node.js
  version covers every dependency's declared minimum.
- `helmet` 9 (#104). St0r's security headers are unchanged.

## [3.2.155] - 2026-12-13

### Fixed
- **File restore works.** St0r asked UrBackup for `a=restore`, an action UrBackup does not have (it answered
  404), so restoring from the file browser never started anything. It now sends what UrBackup's own Restore button
  sends (`a=backups&sa=clientdl`), one request per selected file or folder, and audits what was started. UrBackup
  restores to the original location only and needs the endpoint online; an offline endpoint gets a clear `409`.
- **Replication** copied the database snapshot with `scp`, which standbys without SFTP refuse and which received the
  port as a file name. It now uses rsync over ssh, and a failed snapshot copy or btrfs send fails the run instead of
  reporting success. The snapshot no longer hangs until its timeout, the remote directory is created on a fresh
  standby, btrfs subvolumes are matched by path (two endpoints backed up in the same minute no longer collide), and
  replication lag is recorded.
- The **failed-paths report** kept showing an old failure after later clean backups (UrBackup lists only logs with
  errors unless asked otherwise). It now reads the latest file backup and lists errors that name no file separately.
- **Pushover alerts** now follow the *Enable Pushover Alerts* switch in Settings → Email & Alerts, which was saved
  but ignored. If you set Pushover up without turning that switch on, turn it on.
- The backend no longer logs a deprecation warning from `express-rate-limit` at startup: it uses the package's
  named export, and lint refuses the deprecated default import.

## [3.2.154] - 2026-12-13

Frontend performance, runtime efficiency, code quality, dependency and security-check release, following the
December 12, 2026 audit (UX-6, TST-6, SEC-12).

### Performance
- **The web interface loads a fraction of the JavaScript it did** (UX-6). The production build was one 1,322 KB
  chunk (330 KB gzip). Now every page except sign-in is loaded when it is first opened, and preloaded when its
  sidebar link is hovered or focused, so recovery, replication, reporting and administration code is not
  downloaded at startup. React and the router are a separate chunk that stays cached across St0r releases.
  Measured in headless Chromium on a throwaway installation (frontend/tests/performance.test.mjs):

  | Dashboard, cold cache | Before | After |
  |---|---:|---:|
  | JavaScript before the dashboard is usable (raw / gzip) | 1,288 KB / 318 KB | 389 KB / 118 KB |
  | Bytes on the wire (St0r now sends Brotli) | 1,288 KB | 103 KB |
  | Largest chunk | 1,319 KB | 258 KB (React, cached long-term) |
  | Dashboard ready, emulated 10 Mbit/s link | 2.8 s | 1.5–1.7 s |
  | Dashboard ready, loopback | 1.2–1.8 s | 1.0–1.4 s |
  | API requests while the dashboard loads and settles | 14 | 10 |
  | JavaScript heap after load | 5.8–6.3 MB | 3.9–5.0 MB |

  The first visit to a large page (Reports, Replication) without hovering its link first takes about 0.2 s
  longer than before while its chunk loads; with the usual pointer movement over the link it is as fast or faster.
- The dashboard's two pie charts are drawn as plain SVG; the charting library (`recharts` and its dependencies,
  about a quarter of the old bundle) is removed. `clsx`, which nothing used, is removed too.
- The build writes Brotli and gzip copies of every bundle, and the backend serves them to browsers that accept
  them; hashed assets are cached as immutable instead of being revalidated on every page load.
- A page that fails to load (for example a tab left open across an update) shows a reload prompt instead of a
  blank screen.
- One session check per page load instead of one per component (four on the dashboard), one version request
  instead of one per page, and the HTTPS status banner is no longer fetched again on every navigation.
- The Endpoints page loads customer assignments in one request (`GET /api/customers/by-client/:serverId`)
  instead of one per endpoint.
- Polling (dashboard, activities, logs, replication, recovery drills, servers, disk guard) pauses while the tab
  is hidden and catches up when it is shown. Activities refreshes the endpoint list every 30 s instead of every 3 s.
- Folders with thousands of entries and long logs render in steps as they are scrolled.
- Backend: one UrBackup login and one live-status request shared by the whole process instead of one per service
  instance (the replication trigger alone logged in every 30 s); concurrent requests share them. Debug-only
  serialisation of UrBackup responses is skipped when debug logging is off, and three info lines per endpoint-list
  poll moved to debug. Replication writes its progress at most every 2 s instead of on every rsync update, and
  keeps at most 8 KB of a child process's error output. Exclusion syncs no longer run concurrently with each other.

### Fixed
- St0r database backups could be stored truncated: the backup was considered complete when `mysqldump` exited,
  before the file was fully written. A failed dump no longer leaves a partial file, a restore from a damaged or
  truncated archive is reported as failed (it was reported as successful when `mysql` applied part of it), and
  uploaded restore files are removed on every path.
- Downloads of backup files, St0r database backups, image exports and installers now stop reading and close the
  file when the browser disconnects (an aborted download kept its file open, and a read error could stop the
  backend), and installers are streamed with backpressure. An image export abandoned while it was being
  decompressed no longer leaves the decompressed image in the temporary folder.
- Signing in could be undone at once: a request sent while signed out that answered "not signed in" after the
  sign-in had completed (common on slow links) deleted the new session and returned to the sign-in page. Answers
  to requests from before the latest sign-in or sign-out are now ignored for that purpose.
- First start: if the generated administrator password could not be saved to `initial-admin-password.txt`,
  the account was created anyway, and the password's only other copy, in the service log, was masked by the
  log redaction, so nobody could sign in. The account is now created only once the file is written (the error
  says what to fix, and the next start tries again), and the password is no longer logged.
- UrBackup settings database handles are closed after every read (one leaked per installer download and per
  `/server-info` call), and the backup-folder lookup opens that database read-only.
- A replication target stayed locked as "already running" until restart if creating its run record failed.
- Recovery-drill cleanup can no longer start a second pass while one is running; the disk guard's `df` call has a
  60 s timeout.
- **Agent 1.1.3**: OS update checks that arrive while one is running share it, and a hung `apt-get` is stopped
  after 10 minutes (St0r gave up after 30 s but apt kept running, and the next check failed on apt's lock).
  Remote agents are offered the update on the **Servers** page.

### Security
- Endpoint internet authentication keys created by "regenerate key" now come from the operating system's
  cryptographic random number generator.
- The printable report escapes endpoint names, addresses and ids; they were written into the print window as
  HTML.
- A new endpoint's auth key is no longer written to the log (the log redaction masked it, but it is no longer
  logged at all).
- **Agent 1.1.3** rate-limits requests: 600 a minute per source address, and 50 refused key or address attempts
  per 15 minutes (`STOR_AGENT_RATE_LIMIT`, `STOR_AGENT_AUTH_FAILURE_LIMIT`). St0r's polling stays far below
  both. Behind a reverse proxy on the agent host, all requests count against the proxy's address.
- Line breaks in logged values (endpoint names, request parameters, UrBackup replies) are written as `\n` /
  `\r`, so a crafted value cannot start a forged log line.
- Server settings saves ignore `__proto__`, `constructor` and `prototype` keys.
- St0r database backup files and uploaded restore files must resolve inside the backup directory and the
  temporary directory respectively, in addition to the existing file-name pattern.
- UrBackup login errors name the setting (`URBACKUP_USERNAME`) instead of the account.
- All CodeQL findings that predated the new gate were reviewed (SEC-12): the real ones are fixed in this
  release; the remaining reviewed false positives (certificate checks that pin a fingerprint, the hashing
  UrBackup's login protocol dictates, keyed comparisons, CSRF on a SameSite=Strict cookie, a test fixture) are
  listed one finding at a time in `.github/code-scanning-exceptions.json`, each with its reason and a review
  date.
- New **Security checks** workflow (TST-6): CodeQL for JavaScript/TypeScript (security-extended) and for the
  workflows, Gitleaks with redacted output, dependency review on pull requests, and actionlint with shellcheck.
  New high-confidence findings fail the job and are uploaded to the Security tab. CodeQL findings that predate
  the gate were all reviewed (SEC-12, below); reviewed Gitleaks findings are listed one per line in
  `.gitleaksignore`. The secret-pattern candidate in the log redaction test is
  a synthetic test value and is recorded there as such.
- The dependency audit now also verifies each lockfile (it must match `package.json`, and every package must come
  from the npm registry with a sha512 hash) and produces a CycloneDX SBOM per project. The four npm audits are
  unchanged.
- CI checks the frontend bundle against `frontend/bundle-budget.json` (and Vite's 500 kB chunk limit, which is not
  raised), lints the agent and the repository scripts, and reports test coverage for the backend and the scripts.
- TypeScript: `noImplicitAny` is on for the backend, `noImplicitReturns` for the frontend and the agent.

### Dependencies
- Compatible minor and patch updates in the backend, frontend, agent and demo tooling (among them `mysql2`
  3.26, `nodemailer` 10.6.6, `vite` 8.4.2, `lucide-react` 1.91, `playwright-core` 1.66). Major updates
  (TypeScript 7, `helmet` 9) are left for their own pull requests. Dependabot now also covers `scripts/demo`.

## [3.2.153] - 2026-12-12

### Fixed
- Creating or renaming a user to a username or email that is already taken now returns `409` with a message
  naming the field, instead of a `500`. This includes names kept by deleted accounts, which stay in the database
  (inactive) so the audit log still names them (#99).

## [3.2.152] - 2026-12-12

### Security
- **HTTPS is required in production** (SEC-11, follow-up to the December 12, 2026 security audit). Plain HTTP
  no longer remains available by default when no domain or certificate is configured:
  - The backend refuses API requests that did not arrive over HTTPS (`403 HTTPS_REQUIRED`, with the fix), listens
    on `127.0.0.1` by default, refuses direct connections from anyone but nginx and `ST0R_TRUSTED_PROXIES`, and
    refuses to start on an unsafe configuration (a public `BIND_HOST` without trusted proxies, `proxy` mode
    without proxies, `NODE_TLS_REJECT_UNAUTHORIZED=0`, development mode in production).
  - Forwarded headers are believed only from loopback and the configured trusted proxies.
  - Session cookies always carry `Secure` in production.
  - Certificate expiry (30 / 7 days), name mismatches, untrusted chains and plain-HTTP allowances are checked twice
    a day and shown to administrators as a banner and in the log (`/api/system-update/transport-security`).
  - Agent install commands no longer fall back to `http://localhost:3000`; with a self-signed or internal-CA
    certificate they pin St0r's public key.
- `install.sh`: `--cert/--key/--ca` for private DNS and internal CAs (expired, not-yet-valid, mismatched or
  unverifiable certificates are refused), `--self-signed` to migrate an existing install, `--behind-proxy
  --trusted-proxy ADDR [--public-url]` (the nginx site admits only the proxies), and `--dev-http` (loopback only).
  `--no-https` now requires `--trusted-proxy`.

### Changed
- Upgrading keeps plain-HTTP installations working: the first start records `ST0R_ALLOW_INSECURE_HTTP=legacy` in
  `.env` (or `ST0R_TRANSPORT=https` when nginx already serves HTTPS) and warns until the install is migrated with
  `install.sh` ([migration guide](docs/installation.md#migrating-an-http-installation-to-https)).
- `npm run dev` in `backend/` runs in explicit development mode (`ST0R_DEV_HTTP=true`).

## [3.2.151] - 2026-12-08

### Security
- **tar 8.1.5** in the backend's dependency tree (override; sqlite3 and node-gyp still request tar 7). Fixes
  GHSA-4pf9-5fpx-xmr6, GHSA-3wwj-8j6r-q339, GHSA-jmj2-9c5q-vw73, GHSA-rgjp-p5j7-w36x, GHSA-ph3c-p786-j4rp and
  GHSA-p96f-8xj2-g85p. tar is only used to build native modules during install (#95).
- minimatch 11.0.10 in backend and frontend tooling (#95).

### Changed
- Backend and frontend minor/patch dependency updates; actions/setup-node 7.2.0 (#95).

## [3.2.150] - 2026-12-01

### Fixed
- **Scheduled and manual UrBackup server updates never ran** (URB-5). Since 3.2.138 every update failed:
  `systemd-run` replaced `${...}` in the helper's inline script with its own empty environment, which turned
  the script into a syntax error, and St0r only reported "no result within 30 minutes". The update unit now runs
  a helper action instead of a script, and St0r reports a unit that stops without a result at once, with the
  log's last line. The fixed helper is installed with the next St0r update, so the first scheduled UrBackup
  update after that is the first to run.
- **Changing your password no longer signs you out of the browser you changed it in** (SEC-1, SEC-2). Since
  password changes started ending existing sessions, the change also cleared the session of the browser making it.
  The forced first-login password change therefore dropped the new administrator back on the sign-in page with no
  explanation. Every other session still ends; the browser that made the change gets a fresh session.

### Testing
- **Frontend component and end-to-end tests** (TST-4).
  - `frontend/tests/components.test.mjs` renders real pages with React in a happy-dom document against a fake API:
    two-factor setup and removal, the Users page's inline delete, the audit log page, and administrator-only
    navigation.
  - `frontend/tests/e2e.test.mjs` runs the real backend and frontend build on a throwaway MariaDB with the demo
    UrBackup mock, in headless Chromium. It covers the first-login password change, two-factor sign-in, a non-admin
    account refused administrator pages and APIs, inline deletion and the audit log. It found the sign-out above.
  - CI installs Chromium and requires both.

## [3.2.149] - 2026-12-01

Security advisory: [GHSA-6v99-3prp-g6wh](https://github.com/agit8or1/St0r/security/advisories/GHSA-6v99-3prp-g6wh). After updating,
rotate the UrBackup admin password, the Pushover keys and any endpoint auth keys the service log may have exposed
(see the advisory); logs written by earlier versions still contain them.

### Security
- **HTTPS and a locked API by default** (SEC-8). A new install now serves St0r over HTTPS with a self-signed
  certificate (fingerprint printed at the end of the install) and plain HTTP only redirects. `--domain` still gets
  a Let's Encrypt certificate and falls back to the self-signed one if Certbot fails; `--no-https` keeps plain
  HTTP for servers behind a TLS-terminating proxy. Existing installs keep their nginx site unchanged.
- **CORS is locked unless `CORS_LOCK=false`.** Previously every origin could make signed-in API requests unless
  the lock was turned on. St0r's own pages are unaffected; `CORS_ALLOWED_ORIGINS` lists extra trusted origins.
  The Settings text that warned the lock could lock you out (it cannot) is corrected. An install that never set
  `CORS_LOCK` is locked after updating; one that set `CORS_LOCK=false` stays unlocked.
- The self-signed certificate works on hosts whose FQDN is longer than 64 characters (the CN limit), where the
  installer would otherwise have stopped.
- Build tooling: `cross-spawn` 7.1.2 ([GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m),
  Windows only). Not shipped in releases.
- **The service log no longer contains UrBackup credentials** (SEC-6). St0r logged the UrBackup session id, the
  login salt and the password-derived hashes on every sign-in, and its request and response dumps carried
  session ids and client auth keys. The logger now masks these on every line, the sign-in no longer logs them,
  and the raw UrBackup dumps are logged only at debug level. Prefixed fields are masked too (`urbackup_password`,
  `pushover_api_token`), and saving server settings logs only the field names instead of the whole request,
  which included the UrBackup password and Pushover keys. Logs written by earlier versions still contain them.
- **Alert rules, St0r settings and server metrics are administrator-only** (SEC-7). Any signed-in account could
  read them before. Other accounts still see active alerts; the Dashboard shows server gauges to administrators
  only.

### Added
- **A searchable audit log** (SEC-9). St0r stores audit events in `audit_logs`, which existed but was never
  written, and adds an admin-only **Audit Log** page and API (`/api/audit`) with filters and CSV export.
  - Recorded: sign-ins and failed sign-ins, data downloads, restores and exports, backups started and stopped,
    settings saves (field names only), and every other successful change made through the API (method, path
    and status, never the request body).
  - Secrets in details are masked, and the username survives deletion of the account.
  - The `[audit]` journal lines remain.
  - Migration `012_audit_log.sql`, also applied at startup.
- A test for the retention guard (STO-1): a server settings save with a minimum above its maximum is refused
  before anything is written, including when only one side changes.
- **Roadmap and development status.** `docs/roadmap.json` is now the authoritative feature inventory: 91 items in 16
  areas. `scripts/dev-status.mjs` generates from it:
  - `ROADMAP.md` and `docs/dev-status.json`;
  - light and dark status images and shields.io badge data (`docs/badges/`);
  - a *Development status* section in the README.

  It reports three separate indicators for the current release, never combined:
  - **Development completion**: credit by implementation level, 100/75/50/25/0%. Untested but implemented work
    counts in full.
  - **Testing & validation**: items with a CI test or a production check.
  - **Production readiness**: implemented items verified the way their kind of work requires.

  Future and optional items are listed but excluded. Successful backups, replication, verified recovery and
  immutable backups are reported separately: replication and recovery drills are implemented but not yet
  verified on a real installation, and St0r has no immutable backups.
- **CI checks the roadmap on every push** (`.github/workflows/dev-status.yml`, also part of *Build and test*). It
  fails in these cases:
  - the roadmap is invalid or generated files are stale;
  - a product commit was not reconciled with the roadmap;
  - an item was removed;
  - an item's implementation level dropped, it moved to a future release, or it lost its validation, without a
    recorded reason. `AGENTS.md` and
  `CLAUDE.md` make this a permanent rule for every change.

### Changed
- **No more browser pop-up dialogs** (UX-4). Deleting a user and removing a server now confirm inline, and
  failures loading an endpoint's auth key or starting a replication run show on the page. Browsers can
  suppress pop-ups, which silently skipped confirmations and hid errors. A test keeps them out.
- `SECURITY.md` now gives the bcrypt cost actually used (10, not 12).
- The scripts README describes what `backup-urbackup-database.sh` actually does (it stops UrBackup while it copies).
- **The MariaDB-backed tests run in CI** (TST-3). CI swaps the runner's MySQL for MariaDB and requires it, so the
  SQL store and audit-log tests can no longer skip silently. nginx is installed too, to check the installer's
  HTTPS site.
- Dependabot commits that only change `package.json` and lockfiles no longer fail the roadmap trailer check.

### Removed
- `build-package.sh`, which built an unsigned `urbackup-gui.tar.gz` that nothing installs any more. Releases are
  built and signed with `scripts/sign-release.sh`.

## [3.2.148] - 2026-11-26

### Fixed
- Server exclusions now always apply to every endpoint. Windows clients report their own exclusion list and UrBackup used only that, ignoring exclusions set on the server or group; St0r now sends server exclusions plus the endpoint's own. On the endpoint page server exclusions are shown locked.

## [3.2.147] - 2026-11-23

### Fixed
- **Dashboard Endpoint Status chart** ([#70](https://github.com/agit8or1/St0r/pull/70)). After the recharts 3 update in 3.2.146, its label was clipped at the card edge ("line 100%") and an empty slice drew a stray line. The counts and percentages are now in a legend beside the pie.

## [3.2.146] - 2026-11-23

### Changed
- **Dependency updates** ([#69](https://github.com/agit8or1/St0r/pull/69)): ESLint 10 and `@eslint/js` 10, recharts 3, express-rate-limit 8, nodemailer 10.6.1, lucide-react 1.77.0 and react-router-dom 7.18.6. Errors rethrown by the backend now keep the original error as their `cause`.

## [3.2.145] - 2026-11-23

### Fixed
- **Two-factor authentication can be turned on from the Profile page** ([#60](https://github.com/agit8or1/St0r/issues/60)). The page called `/api/profile/2fa/*`, which does not exist (the API is at `/api/2fa/*`), skipped the setup step and sent the code in the wrong field.
- **Two-factor authentication can be turned off.** The API needs a current code to turn it off, and neither the Profile nor the Settings page sent one. Both pages now share one 2FA section, which asks for the code.
- The 2FA API answers a request without a body with a clear 400 error instead of a 500.

## [3.2.144] - 2026-11-21

### Added
- **Groups** ([#57](https://github.com/agit8or1/St0r/issues/57)). A new **Groups** page (admins) lists UrBackup's client groups and the endpoints in each, creates and deletes groups, and edits each group's settings in the same editor as endpoint settings. The Default group's settings are the server-wide defaults. Each endpoint's settings page shows its group and can move it to another one.

### Fixed
- **Endpoint settings now show the values inherited from the endpoint's group.** For an inherited setting UrBackup sends only the group's value, which St0r ignored, showing its own built-in defaults instead (for example 10 maximum full backups when the group said 3).
- **Saving endpoint settings no longer cuts the endpoint off from its group.** The endpoint settings page and the schedule card sent every field, so each inherited setting became an endpoint setting with the wrong value. They now send only the fields you changed. An endpoint saved this way before keeps those values until it is switched back to its group's settings in UrBackup's interface.

### Changed
- **The minimum number of backups kept may now equal the maximum**, so minimum 1 and maximum 1 keeps exactly one. A minimum above the maximum is still refused. UrBackup only uses the minimum in place of the maximum during an out-of-space cleanup.

## [3.2.143] - 2026-11-21

### Fixed
- **Installing over an existing UrBackup client now replaces its settings.** UrBackup's installers only apply the settings built into them (endpoint name, server, key) on a computer that has no client settings yet, so a computer that already had UrBackup kept its old name and key and was rejected as an unknown client. St0r's downloads now remove the existing client first:
  - **Windows:** the `.exe` wraps UrBackup's installer. It stops the client, runs the existing UrBackup uninstaller silently, removes any leftover `UrBackup` folder, then runs UrBackup's installer silently. Building it needs `makensis`, which updates and new installs now install (`nsis` package); without it UrBackup's installer is served as before.
  - **Linux:** the `.sh` stops the client and removes its settings and server identity (what `uninstall_urbackupclient` removes) before UrBackup's installer runs.
- **Installer downloads are checked for length.** UrBackup sometimes closes the connection before the last bytes of the installer arrive, which could hand out a truncated installer. St0r now reads the whole installer, checks its size and retries once.

## [3.2.142] - 2026-11-21

### Added
- **Progress while an installer is built.** UrBackup builds the Windows and Linux installers when you ask for them, which can take a while, and nothing showed until the file was ready. The endpoint page now shows "Building Windows installer…" with an animated bar, then the download progress, and disables the buttons so the installer isn't requested several times. After a Windows download it says how to install it.

## [3.2.141] - 2026-11-21

### Fixed
- **Endpoint names with an apostrophe or quote no longer break the client's connection.** UrBackup's `add_client` stores "PC at Jen's" as `PC at Jen''s`, so the installed client could be rejected as an unknown client. St0r now refuses names containing `' " \` \\ / : * ? < > |`, control characters or a trailing dot, both when adding and when renaming an endpoint, and says why. Spaces are tidied and names are limited to 64 characters. Adding a name that already exists now says so instead of "Failed to add client".

### Changed
- The **Add New Client** form explains which characters are allowed, and that a computer which already had UrBackup installed must have it uninstalled and `C:\Program Files\UrBackup` deleted first. The UrBackup installer keeps an existing client's name and key, so installing over the top changes nothing.

## [3.2.140] - 2026-11-20

### Added
- **Delete and Disable/Enable on the Endpoints list and on each endpoint's page** ([#53](https://github.com/agit8or1/St0r/pull/53)). Deleting was only reachable under **Endpoints → Manage**. Delete still removes all of the endpoint's backups, by default straight away.
- **Disabling an endpoint** pauses its backups and keeps the ones it has. St0r makes its UrBackup backup intervals negative (UrBackup skips them) and turns off the start-backup buttons in its tray icon. Enabling restores the previous settings exactly, including which ones were inherited. A disabled endpoint can't be backed up from St0r, raises no alerts and isn't counted as failed. The Endpoints page has a **Disabled** filter.
- **Disabling a customer** pauses all of its endpoints and hides them from the customer's accounts. Enabling it resumes only the endpoints it paused; endpoints disabled individually stay disabled. An endpoint assigned to a disabled customer is disabled with it.

### Changed
- The customer edit dialog no longer has an "Active" checkbox. Unticking it deleted the customer from the list; use **Disable** instead.

### Fixed
- The endpoint page showed a stray "0" next to its summary cards when the endpoint had no stored data.

## [3.2.139] - 2026-11-20

### Changed
- **Frontend: React 18 → 19 and `lucide-react` 0.303 → 1.x** ([#42](https://github.com/agit8or1/St0r/pull/42)). No visible changes.
- **Frontend: Tailwind CSS 3 → 4** ([#51](https://github.com/agit8or1/St0r/pull/51)). Every page was compared against 3.2.138 in light and dark mode. Pages look the same, except that dropdowns now have a white background instead of grey and reds are slightly brighter. Tailwind 3's font stacks are kept: Tailwind 4's defaults made text render with very wide spaces and digits in Chrome on Linux.

## [3.2.138] - 2026-11-20

### Fixed
- **Removing an endpoint now deletes its backup data** ([#52](https://github.com/agit8or1/St0r/pull/52)). St0r used to delete the endpoint's row from UrBackup's database directly; UrBackup's cleanup finds backups through that row, so the backup files stayed on disk forever. Endpoints are now flagged through UrBackup's own `remove_client` API, and UrBackup's cleanup deletes every file and image backup, their database rows and the endpoint's folders. Installs that removed endpoints with older versions can reclaim the leftovers with **Remove unknown** (`urbackupsrv remove-unknown`).
- The **Update UrBackup** action no longer restarts UrBackup when nothing was upgraded (a restart drops client connections).

### Added
- **"Delete the backup data now"** option when removing an endpoint (on by default). It runs UrBackup's cleanup immediately if the endpoint is offline and no backup is running; otherwise the data is deleted in the nightly cleanup. The cleanup also applies normal retention for all endpoints. St0r's own records for the endpoint (customer assignment, storage limit, managed mode, alert state) are removed and its recovery drills are disabled.
- **Automatic UrBackup server updates.** Once a day (04:00-07:00 by default) St0r installs a newer `urbackup-server` package if one is available, waiting while backups run. Turn it off, change the hour and see the last result on the **About** page.
- The St0r version is shown at the bottom of the sidebar (links to **About**).

## [3.2.137] - 2026-11-19

### Changed
- **Backend: `helmet` 7 → 8** ([#48](https://github.com/agit8or1/St0r/pull/48)). The `Strict-Transport-Security` max-age is now one year (was 180 days). The Content-Security-Policy is unchanged.
- **Backend: `dotenv` 16 → 18** ([#45](https://github.com/agit8or1/St0r/pull/45)). `.env` parsing is unchanged (verified against the real file and quoting/comment/multi-line edge cases); loading stays silent.
- **Agent 1.1.2: `dotenv` 16 → 18** ([#28](https://github.com/agit8or1/St0r/pull/28)). No API changes. Remote agents are offered the update on the **Servers** page.
- **Frontend: built with Vite 8** and `@vitejs/plugin-react` 6 ([#49](https://github.com/agit8or1/St0r/pull/49)). The CSS has the same selectors; breakpoints are written in media-query range syntax (`width>=640px`), supported by all current browsers.
- **Frontend: `date-fns` 3 → 4** ([#34](https://github.com/agit8or1/St0r/pull/34)). Date and "time ago" formatting is unchanged (verified in several time zones).
- Removed the unused `@types/sqlite3` stub; `sqlite3` ships its own types.

## [3.2.136] - 2026-11-19

### Changed
- **Backend upgraded to Express 5** ([#43](https://github.com/agit8or1/St0r/pull/43)). Routes were moved to Express 5's path syntax: the SPA fallback `*` is now `/{*splat}`, and the optional `/api/storage/server/:serverId?` is now `/api/storage/server{/:serverId}`. Request bodies sent with `Content-Encoding: br` (Brotli) are now decoded; a malformed one is rejected with 400, and an unknown encoding is still rejected with 415.
- **Agent 1.1.1: upgraded to Express 5** ([#30](https://github.com/agit8or1/St0r/pull/30)). No API changes. Remote agents are offered the update on the **Servers** page.
- Development dependencies: `@types/node` 26 (backend, agent), `@types/bcrypt` 6, `eslint` 10 (frontend). Not shipped.
- Dependabot no longer proposes TypeScript major versions until `typescript-eslint` supports TypeScript 7.

## [3.2.135] - 2026-11-19

### Changed
- Backend dependency updates (minor/patch): `nodemailer` 10.3.1 → 10.6.0, `jsonwebtoken` 9.0.2 → 9.0.3, `winston` 3.18.3 → 3.19.0, `cors` 2.8.5 → 2.8.6, `express-validator` 7.3.0 → 7.3.2, `@types/multer`, `@types/ssh2` and `tsx` ([#36](https://github.com/agit8or1/St0r/pull/36)).
- Frontend dependency updates (minor/patch): `react-router-dom` 7.18.3 → 7.18.5, `postcss` 8.5.33, `eslint-plugin-react-refresh` 0.5.8 ([#31](https://github.com/agit8or1/St0r/pull/31)).
- Development tooling: `typescript-eslint` 8.73.0 with a fixed `minimatch` ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)). Not shipped in releases.
- Dependabot alerts, security updates and weekly grouped version updates are enabled for the repository (`.github/dependabot.yml`).

## [3.2.134] - 2026-11-19

### Fixed
- **Alerts page changes were not saved** ([#27](https://github.com/agit8or1/St0r/issues/27)). The alert rules only ever lived in the browser, seeded from hard-coded defaults, so every edit was lost on reload — and no rule was ever evaluated or sent. Rules are now stored in the database (table `alert_rules`, created automatically at startup) and saved through `/api/alerts/rules`; errors are shown inline.

### Added
- Alert rules are checked on the server every 10 minutes (`ST0R_ALERT_INTERVAL_MIN`) against live UrBackup status: backup failure, client offline for N hours, storage above N %, last backup older than N days. Backup types disabled for a client are ignored.
- Notifications go out by e-mail, using the mail server from **Settings → Email & Alerts** (the admin address, or the rule's own address list), and/or **Pushover** using the keys configured there. Each condition notifies once and again only after it has cleared and recurred.
- A **test** button per rule sends a test notification and reports delivery errors.
- Active alerts are computed by the server from the saved rules; customer-scoped users see only their own clients. Acknowledge/Dismiss are remembered in the browser until the condition clears.

## [3.2.133] - 2026-11-10

### Added
- **Recovery drills** (**Recovery Drills** page) — scheduled tests that backups can actually be restored. UrBackup stays the backup engine; drills use St0r's schedules, replication targets, alert channels and customer permissions. See [docs/recovery-verification.md](docs/recovery-verification.md).
  - **File-restore drills** restore a canary file from the **offsite copy** (a replication target: the second UrBackup server St0r replicates to) into disposable scratch storage, and compare it with a SHA-256 St0r keeps in its own database. St0r can generate canaries, so their checksum is recorded before they are ever backed up.
  - **Isolated boot drills** (optional) for one documented combination: Windows x64 booting UEFI from a GPT disk, imaged by UrBackup as C: plus the EFI system partition, with the QEMU guest agent, on Proxmox VE 8.4 or later (for example a node managed with Depl0y). St0r rebuilds the disk from the image chain, has Proxmox import it, boots a clone with no network device or only a verified isolated bridge, checks one Windows service and measures recovery time.
  - Every run records the exact copy and restore point used, the recovery point's age, the elapsed time, the result and the stage and reason of a failure. Runs on the simulator hypervisor are recorded as **simulated** and never count as verified recovery.
  - **Backup**, **offsite replication** and **verified recovery** are shown as three separate statuses per endpoint.
  - A printable **customer report** per endpoint: what was actually restored, from which copy, how old the recovery point was, how long it took and which services passed, with simulations listed separately.
  - Retries with backoff for transient failures, an overall time limit, quota and free-space checks before anything is created, and cleanup that removes only what the run recorded and checks it is still the run's. Failed cleanup is retried by a sweeper. Runs cut short by a restart are marked interrupted and cleaned up.
  - Alerts through the replication alert channels: `drill_failed`, `drill_recovered`, `drill_rpo`, `drill_cleanup`.
- Database migration `009_recovery_drills.sql` (applied by updates).
- New setting `STOR_DRILL_SCRATCH` for the drills' scratch storage.

### Fixed
- Replication to a target on an SSH port other than 22 failed host-key checking when a host key was pinned.

### Tests
- Drill tests against disposable infrastructure: a throwaway `sshd` as the offsite standby, a fake Proxmox API over pinned TLS that downloads and verifies the disk, disk images made with `sgdisk` and cross-checked with `qemu-img`, and a throwaway MariaDB. They cover a corrupt copy, a missing standby, boot failure, service failure, interrupted and failed cleanup, timeouts, quotas, isolation and resources that are no longer the drill's.

## [3.2.132] - 2026-11-10

Security release. See advisory [GHSA-62wr-6r33-9863](https://github.com/agit8or1/St0r/security/advisories/GHSA-62wr-6r33-9863).

### Security
- Security hardening.

### Changed
- **St0r runs as its own system account, `st0r`** (no login shell, home `/var/lib/st0r`), instead of the account that ran the installer. Updates and re-running `install.sh` move existing installs over after checking that `st0r` can run St0r's Node.js and read the backup storage; otherwise the install keeps its account and the update log says why.
- The panel's root actions (UrBackup and OS updates, reboot, UrBackup cleanup, deleting a backup, image export, the log page) go through the root-owned `/usr/local/lib/st0r/st0r-helper`. On an install updated straight from 3.2.130 or earlier they ask for **Update Now** to be run once more.
- The `sqlite3` native binary is the official prebuilt, checked against a SHA-256 pinned in the release.
- The agent install command names St0r's address when St0r and the server are on the same private network.
- `deploy.sh` hands deployed files to the service's own account.

### Fixed
- Folder downloads include symlinked files whose target is inside the client's backup again (3.2.131 left them out).

### Tests
- New regression tests for the service account and helper, symlinked files in folder downloads, the agent install command and the `sqlite3` binary check.

## [3.2.131] - 2026-11-10

Security release. See advisory [GHSA-6f2v-5f8c-2jjj](https://github.com/agit8or1/St0r/security/advisories/GHSA-6f2v-5f8c-2jjj).

### Security
- Security hardening.

### Added
- **`install.sh --domain <name> [--email <address>]`** sets up HTTPS with a Let's Encrypt certificate (Certbot) and redirects HTTP to HTTPS. On an existing install it only enables HTTPS. Without it, the installer ends by saying how to enable HTTPS.
- **Agent updates.** The Servers page shows when a remote agent is older than the one St0r ships, with **Update agent via SSH** (or run the install command again; the agent keeps its API key, certificate and settings). Agent 1.1.0 reports its version in `/health`.

### Changed
- The updater is installed root-owned in `/usr/local/lib/st0r/` and started through `/usr/local/lib/st0r/start-update`; the release key lives in `/etc/st0r/release-signers`. Existing installs move over on their next update from the interface, or when `install.sh` is run again.
- Updates and installs install dependencies with `npm ci` from the release's lockfile, as the service user.
- Re-running `install.sh` keeps an existing St0r nginx site instead of replacing it.
- `install.sh` installs the signed release asset rather than GitHub's source archive, so only releases from 3.2.130 on can be installed without a checkout.
- Folder downloads are zipped by St0r itself; the `zip` command is no longer used.

### Tests
- New regression tests for the installer and updater scripts, backup file and folder downloads, and the agent.

## [3.2.130] - 2026-11-09

Security release. See advisory [GHSA-hmxr-c2q9-q929](https://github.com/agit8or1/St0r/security/advisories/GHSA-hmxr-c2q9-q929).

### Security
- **Folder downloads no longer follow symlinks out of the client's backup.** The ZIP is built from a vetted file list. A symlink or junction is followed only when its real target is inside that client's own storage folder (including its `.directory_pool`), and loops are cut. Before, `zip -r` followed every link.
- **The forced first-login password change is enforced by the server.** Until it is done, every API call except the change itself returns `403 PASSWORD_CHANGE_REQUIRED`.
- **The session token is no longer accepted in the URL** (`?token=` on `/download` paths).
- **File downloads open the exact path that was checked**, once, with `O_NOFOLLOW`, and stream from that handle.
- **Signed updates.** Releases carry `st0r-<tag>.tar.gz` plus an SSH signature from the St0r release key, which is not stored on GitHub. `auto-update.sh` verifies it against the installed `setup/release-signers`, refuses unsigned or mismatched releases, and checks that the tarball's VERSION matches the tag. This takes effect from the update *after* 3.2.130, because each update is run by the previously installed script. `scripts/sign-release.sh` builds, signs and uploads the assets.
- **Agent API key compared in constant time.**
- **Audit log.** File and folder downloads, image exports, file restores, and database backup downloads and restores are logged with user, IP and target, prefixed `[audit]`.
- **Login rate limit: 10 failed attempts per 15 minutes per IP** (was 50, and successful sign-ins counted). The stricter password-change limit is now on the real route.
- File restore checks customer scope like the other per-client endpoints.

### Changed
- `COOKIE_SECURE=auto` is the new default: the cookie's `Secure` flag is set whenever the request came in over HTTPS, so it turns on by itself after Certbot. `true`/`false` still force it.
- SECURITY.md now matches the code (24-hour sessions, rate limits, audit log). Private vulnerability reporting is enabled on the repository.

### Tests
- New regression tests for customer scoping, path traversal, folder-zip symlink handling, the forced password change, URL tokens and the cookie flag.

## [3.2.129] - 2026-11-07

Maintenance: lint is warning-free. No behaviour changes.

### Changed
- **Lint is warning-free; `react-refresh/only-export-components` is now an error.** `useTheme` and
  `useTooltips`, with their context objects, moved from `contexts/` to `hooks/` (next to `useAuth`), so the
  provider files export only components and hot reload in development keeps their state. No behaviour changes.

## [3.2.128] - 2026-11-07

Maintenance: React effect dependencies are complete. Pages load exactly when they did before.

### Changed
- **Effect dependencies are complete; `react-hooks/exhaustive-deps` is now an error.** The 15 warnings are
  fixed without changing when anything loads: each loader is a `useCallback` keyed on the values it reads
  (usually the client name or id), so its effect re-runs exactly when it did before. Pure helpers moved out
  of the components. The Logs filter is a `useMemo` instead of state copied by an effect. On the About page,
  the version fallback and the "modal already open" check read refs, so the mount checks still run once.
  This also means the About page's fallback for the installed version reads the current value rather than
  the one from the first render.

## [3.2.127] - 2026-11-07

Maintenance: linting works again and runs in CI. No behaviour changes beyond one extra log line.

### Changed
- **Linting works again: ESLint 9 with a config.** `npm run lint` in backend and frontend failed outright, since
  there was never a config. Each now has an `eslint.config.js` (ESLint 9.39, typescript-eslint 8, plus the
  React hooks and refresh plugins in the frontend), and CI runs lint; errors fail the build.
  - `no-explicit-any` is off, matching the tsconfig. Empty `catch`, `_`-prefixed names and rest-sibling omits
    are allowed. The frontend uses the classic hook rules, not the React Compiler ones.
  - Cleanup to pass: unused imports, variables and catch bindings removed; never-called functions removed
    (customer assignment on Clients, `downloadFile` on Documentation, three BackupSchedule helpers);
    `prefer-const`; ternaries used as statements made `if`/`else`; braces around `case` declarations.
    The stale-job cleanup now logs how many jobs it stopped through the progress API.
  - Left as warnings: 15 `exhaustive-deps` (changing effect dependencies changes when they re-run) and 2
    `react-refresh` (dev-only hot reload).

## [3.2.126] - 2026-11-07

Housekeeping: the web interface drops axios for the browser's own `fetch`. No behaviour changes.

### Removed
- **axios from the frontend.** The API client in `frontend/src/services/api.ts` now uses `fetch`, with
  the same 30-second timeout, sign-out on 401, and error shape (`err.response.status`,
  `err.response.data.error`), so pages are unchanged. Removes 23 packages and 58 kB from the bundle.
  `frontend/tests/api-client.test.mjs` covers the client and now runs in CI.

## [3.2.125] - 2026-11-07

Housekeeping: a smaller backend install. Nothing else changed.

### Removed
- **axios from the backend.** Nothing in the backend used it; removing it also drops
  follow-redirects and 10 other packages from the production install. The frontend still uses axios.

## [3.2.124] - 2026-11-07

One fix: rejected backup uploads say why.

### Fixed
- **Database backup uploads report the real error.** A file over 100 MB, a wrong form field or a
  malformed upload returned "Internal server error" (500). They now return 413 "File too large" or
  400 with multer's message, which the restore page shows. Disk errors while saving still return 500.

## [3.2.123] - 2026-11-07

Security release: dependency advisories fixed, most urgently a pre-authentication crash. **Re-run the
install command on each remote agent** after updating.

### Security
- **A single unauthenticated request could stop the backend or a remote agent** (body-parser
  GHSA-27r3-jxmh-p828). A gzip or deflate body followed by trailing bytes was answered normally, then
  crashed the process. Both parse request bodies before checking credentials. Fixed by body-parser
  1.20.9 (express 4.22.3). **Remote agents keep the old copy until their install command is re-run.**
- Dependency updates: multer 2.5.0, nodemailer 10.3.1 (recipient parsing, GHSA-8c8m/m943/85x2),
  follow-redirects 1.16.2, qs 6.16.2, axios 1.21.0, vite 7.3.7, and in-range refreshes of
  browserslist, source-map-js, postcss-selector-parser, brace-expansion, minimatch and sucrase (drops
  glob). typescript-eslint 6 → 8 (lint only). The blanket `minimatch >=9.0.5` override, which forced
  minimatch 10 onto eslint and glob 7 (both declare `^3`), is gone; they now get minimatch 3.1.5.
- **Dependency audit in CI** (`.github/workflows/dependency-audit.yml`): backend, agent, frontend and
  `scripts/demo` on every pull request, push to main and daily. A failed or empty scan fails the job.
  Accepted advisories are listed with a reason and an expiry in `.github/audit-exceptions.json`.
- Regression tests: compressed-body crash (backend and agent), malformed/oversized/over-nested
  bodies, upload limit/abort/temp-file cleanup, alert e-mail recipients, and credential stripping
  on redirects. The backend tests run the real server in a child process with the database mocked.

## [3.2.122] - 2026-10-21

Housekeeping: updates stop piling up old backups of the install. Nothing else changed.

### Changed
- **Updates prune their old backups.** Each update copies the whole install, `.env` included, to
  `/opt/urbackup-gui-backup-<timestamp>` and never removed one, so they piled up (38 on one server,
  2.3 GB). After a successful update the three newest are kept and older ones deleted. Pruning runs
  after the update is complete, so a failure there is logged and cannot trigger a rollback.
  An update runs the previously installed script, so pruning starts with the update after 3.2.122.

## [3.2.121] - 2026-10-21

Fixes the update script, which never refreshed the remote agent package: installs updated to 3.2.120
kept sending remote hosts an agent that could not build and had no certificate. **After updating to
3.2.121, click Update Now once more** (see the last item below).

### Fixed
- **Updates never refreshed the remote agent package.** `setup/auto-update.sh` copied the backend,
  frontend, migrations and scripts but not `agent/`, which "Install agent" and the install command
  package and send to remote hosts. An updated install kept shipping the agent it was first
  installed with; on 3.2.120 that meant an agent that failed with `tsc: not found` and set up no
  certificate, which the 3.2.120 backend requires. The update now syncs `agent/`.
- **Updates left `VERSION` behind.** The update copied `version.json` but not `VERSION`, so the
  installed file kept whichever version was first installed. It is now copied too.
- An update runs the *installed* copy of this script, so the update to 3.2.121 is still done by
  the 3.2.120 one and leaves the old agent package in place. Run **Update Now** a second time to
  pick it up, or copy `agent/` from the release into `/opt/urbackup-gui/agent/` by hand.

## [3.2.120] - 2026-10-20

Session revocation on password change, TLS with pinned certificates for remote agents, a working
agent installer, and a one-line installer that installs the latest release. **Upgrading signs every
user out once, and existing remote agents must be installed again** — see *Changed* below. 3.2.119
was tagged but never published as a release, so updating from 3.2.118 brings its fixes too.

### Fixed
- **The one-line installer installed 3.2.78.** `install.sh` carried a hard-coded
  `INSTALLER_VERSION="3.2.78"` that stopped being bumped in April, so
  `curl … install.sh | sudo bash` downloaded the March 2026 release however many had been published
  since. It now installs the latest published GitHub release (the one the in-app updater uses); run
  from a checkout it installs that checkout's `VERSION`; `ST0R_INSTALL_VERSION` pins one. A
  hard-coded version remains only as a fallback when GitHub cannot be reached, and says so.
- **Installs recorded the wrong version.** The installer overwrote `version.json` with
  `3.2.78` even when installing newer code from a checkout, so the About page showed the wrong
  version and an empty changelog. It now keeps the installed tree's own `version.json` when it
  matches the version installed.
- The upgrade prompt's "What's new" list described 3.2.78; it now links to this changelog.

### Changed — BREAKING for remote agents
- **Remote agents are reached over TLS, with a pinned certificate.** The agent installer now
  generates a self-signed certificate (kept on re-install) and prints its SHA-256 fingerprint.
  "Install agent" over SSH and the one-time install command send that fingerprint back, and St0r
  then accepts only that certificate, checking it before the API key is sent. "Enter API key" takes
  the fingerprint too. An agent with a certificate of its own (named in `/etc/stor-agent/tls.env`)
  is verified against CAs instead. Redirects are refused, an agent without TLS listens on loopback
  only, and `allowed_ips` is enforced against the connecting address.
- **Existing remote agents stop answering until they are installed again**, by "Install agent"
  over SSH or a new install command; they keep their API keys. The server card says so when an
  agent without a pinned certificate cannot be reached. `STOR_AGENT_ALLOW_INSECURE_HTTP=true` on
  the backend keeps unpinned agents on cleartext HTTP meanwhile. See
  `docs/security-review-2026-10-02.md`.
- nodemailer 10.1 (from 9.x): fixes an advisory covering 10.0.8 and earlier.

### Security
- **A password change now ends every existing session.** Tokens were signed with the user's id
  and role only, so a stolen token stayed valid after the password was changed or reset. Each
  token now carries a keyed fingerprint of the password hash it was issued against, and the
  auth middleware rejects one that no longer matches; other processes converge within the
  existing 10-second account cache. Changing your own password signs you out and returns you to
  the login page. **Upgrading signs every user out once**, because existing tokens carry no
  fingerprint. A revoked session is logged as revoked, not as a deleted account.
- **The agent no longer prints its API key.** The agent wrote the key to its log on first start,
  and the installer printed it at the end, so it sat in the systemd journal and in terminal
  scrollback. It is now only in the root-readable `/etc/stor-agent/config.json`. St0r's own
  "Install agent" and install-script flows already read it from there.

### Fixed (agent)
- **The agent installer could not build the agent.** It ran `npm install --omit=dev`, which skips
  TypeScript, then compiled. It now installs from a committed lockfile with dev dependencies,
  builds, and prunes them afterwards.

### Dependencies
- Backend: axios 1.20, multer 2.3, mysql2 3.22, and in-range fixes for express, body-parser, qs,
  proxy-addr (critical) and undici. Frontend: axios 1.20. With nodemailer 10.1 (above),
  `npm audit --omit=dev` reports nothing for the backend, frontend or agent.

## [3.2.119] - 2026-10-03

Security fixes, and a repair to the update mechanism itself. Found while investigating a report that
the site showed no login and served the UrBackup web interface.

### Fixed
- **The frontend auth guard failed open.** `useAuth` revalidated the session with `.catch()` on
  `validateToken()`, which resolves `false` rather than rejecting, so the rejection path was
  unreachable. The guard trusted `localStorage['user']` alone, meaning a stale — or hand-written —
  entry with `isAdmin: true` rendered the full UI, including admin routes, with no login. It now
  branches on the returned boolean. No data was ever exposed: every API call still returned 401
- **Updates silently rolled back.** The `auto-update.sh` that shipped at the repo root pointed at
  `https://stor.agit8or.net/downloads/urbackup-gui.tar.gz`, which does not exist. Because unmatched
  GETs fell through to the SPA fallback, it answered `200 text/html`, so `wget` saved an HTML page
  as `.tar.gz` and `tar` failed on it — the error trap then restored the backup, and the update
  appeared to do nothing. That script is deleted; `setup/auto-update.sh`, which resolves the release
  through the GitHub API and uses `curl -fsSL`, is now the only copy, and `deploy.sh` and
  `build-package.sh` source it instead of the repo root
- **Unmatched `/api/*` paths returned the app shell with a 200** instead of a 404, so a mistyped or
  removed endpoint surfaced as a page that loaded but did nothing. They now return JSON 404

### Security
- **CORS no longer reflects arbitrary origins with credentials.** The origin callback allowed any
  origin unless `CORS_LOCK` was set; it is now enabled in the deployed environment, with the
  allowlist built from `URBACKUP_SERVER_FQDN`
- **`GET /api/version/stats` requires authentication.** It reported fleet-wide installation counts
  to anonymous callers
- **The `installId` telemetry parameter is validated** against `^[A-Za-z0-9_-]{11,64}$` before it
  reaches a database row. `GET /api/version` stays unauthenticated so remote installations can
  still check in

### Changed
- The About page no longer shows the active-installation count
- `VERSION`, `version.json` and both `package.json` files agree again; the two packages had been
  left at 3.2.116

## [3.2.118] - 2026-09-15

Documentation only — no application code changed since 3.2.117.

### Added
- **This file is a complete history again.** It stopped at 3.2.90 while 27 versions shipped, so the release history the README pointed at was not one. Entries for 3.2.91 through 3.2.118 are reconstructed from the release notes
- Versions that were committed but never released on their own — 3.2.93–3.2.99 and 3.2.105–3.2.114 — each have an entry attributed to its commit and marked with the release that carried it

### Changed
- **The README states that hosting and support for St0r are available through MSP Reboot.** The previous wording ruled out a support arrangement entirely. It stays explicit that none of it is required: the software is MIT-licensed and free to run, and bug reports are handled in the open whether or not the reporter is a customer

## [3.2.117] - 2026-09-15

Documentation only — no application code changed since 3.2.116.

### Added
- **Walkthrough video** published as a release asset on v3.2.116: a 3:26 tour of the dashboard, endpoint health, file recovery, schedules and offsite replication in both themes, with a 45-second highlight clip, WebVTT captions and a plain-text transcript. Recorded against a demo environment with fabricated data
- **Screenshot gallery** of 26 screens in `docs/screenshots.md`, grouped by task, each with descriptive alt text and linked to full resolution; seven appear in the README
- **Demo capture tooling** in `scripts/demo/` — a separate demo database, a fabricated UrBackup SQLite database and a mock UrBackup API, so no production data can appear in a capture

### Changed
- **The walkthrough poster says it downloads.** GitHub strips `<video>` tags and serves release assets as attachments, so a README cannot host a player. The poster carries a download badge instead of a play triangle, and the caption states the size and length
- Every table in the docs has a header row, and every link, anchor and image was verified against the rendered pages
- The repository's About URL points at a page that resolves

## [3.2.116] - 2026-09-15

Security advisory [GHSA-2xmc-6xrh-rj4x](https://github.com/agit8or1/St0r/security/advisories/GHSA-2xmc-6xrh-rj4x) — rated critical, affecting every release before 3.2.116.

### Security
- **The shared default password is gone.** Every installation created the same first account, `admin` / `admin123`, and the product then advertised it: `GET /api/setup/status` answered without authentication whether the default was still in use, and while it was, the login page printed the credentials on screen to any anonymous visitor. Anyone who could reach a fresh install's login page could read working administrator credentials
- **First run now generates a password unique to the installation** — logged once, written to `/opt/urbackup-gui/initial-admin-password.txt` at mode 0600, and printed by the installer when it finishes
- **`/api/setup/status` and the login page banner are removed.** The forced password change is driven by a `must_change_password` flag returned only to the authenticated account it applies to, instead of the browser inferring it from the password typed

### Changed
- Migration `008` adds the flag, defaulting to off. On first start after updating, any account still using `admin123` is flagged and must change at next login; installations already on another password are untouched

## [3.2.115] - 2026-09-15

First release since v3.2.104, delivering 3.2.105–3.2.114. **Read the customer-scoping section before updating a multi-user installation.**

### Fixed
- **Backup Reports showed dates in the year 58600.** Timestamps arrive from the API already in milliseconds and were multiplied by 1000 again — in the summary, the endpoint table, and both the CSV and PDF exports

### Added
- **MIT `LICENSE` file** that `package.json` had always declared. Without it GitHub reported the repository as unlicensed, so no reuse rights were actually granted

### Changed
- README rewritten for administrators evaluating St0r, documenting the UrBackup integration as it really works — same-server installation is required, the databases are read directly, and the installer takes over Nginx's default site and configures no TLS
- `deploy.sh` repaired: it pointed at a source path and a Node version that no longer existed, so both build steps would have failed

## [3.2.114] - 2026-09-12

_Committed between releases; shipped in [3.2.115]._

### Removed
- **The unreachable in-app bug report path.** Bug reports have always gone to GitHub

## [3.2.113] - 2026-09-12

_Committed between releases; shipped in [3.2.115]._

### Changed
- The hostname placeholder uses a reserved example domain rather than one someone could register

## [3.2.112] - 2026-09-12

_Committed between releases; shipped in [3.2.115]._

### Fixed
- **The installer card reported the wrong address.** It showed the web UI port paired with a configured FQDN; installers are built for UrBackup's `internet_server` on `internet_server_port`. Both values now come from UrBackup's own settings, so the label and the installer cannot drift apart

## [3.2.111] - 2026-09-12

_Committed between releases; shipped in [3.2.115]._

### Changed
- **Client installers are scoped per endpoint rather than per role**, so a read-only user can still install agents for their own customer's endpoints

## [3.2.110] - 2026-09-12

_Committed between releases; shipped in [3.2.115]._

### Security
- **Account changes take effect immediately.** The session token is stateless and lives 24 hours, and nothing re-checked the account behind it — a deleted or deactivated user kept full access until their token expired, and a demoted administrator kept administrator rights for just as long. Accounts are now re-checked on every request, with the role read from the database rather than the token
- The admin-only user list no longer returns each account's TOTP seed

## [3.2.109] - 2026-09-12

_Committed between releases; shipped in [3.2.115]._

### Fixed
- **Unrestorable images are kept out of the restore picker.** UrBackup can mark an image complete after the transfer failed, leaving a zero-byte record that lists like any other backup but restores nothing — the worst thing to pick during an outage. Backup history still shows them, so a broken chain stays visible

## [3.2.108] - 2026-09-12

_Committed between releases; shipped in [3.2.115]._

### Fixed
- **VHD export was broken for everyone.** Downloading an image backup failed with `decompress-file exited 3`. `urbackupsrv decompress-file` drops privileges to the `urbackup` user and writes its output in place, so it needs write access to the export directory — which St0r created with none. The exported image is also no longer made world-readable while the download runs

## [3.2.107] - 2026-09-12

_Committed between releases; shipped in [3.2.115]._

### Changed
- **Bare Metal Restore is scoped per endpoint rather than per role**, so a read-only user can still restore their own customer's endpoints

## [3.2.106] - 2026-09-12

_Committed between releases; shipped in [3.2.115]._

### Fixed
- **Migrations ship through the update channel.** The release package now includes `database/migrations` and `auto-update.sh` applies them — previously a release with a schema change reached remote installations as code only. Takes effect from the next update onward, since the script that runs an update is the one already on disk

## [3.2.105] - 2026-09-12

_Committed between releases; shipped in [3.2.115]._

### Security
- **User roles are scoped to customers (#21).** Previously every non-admin account had full read and write access to every endpoint on the server — Customers and Users were unrelated features, so in an MSP deployment a client given a St0r login could see and change another client's backups
- Non-admin accounts are now **read-only and customer-scoped**: a scope layer resolves each caller's visible endpoints through the customer → endpoint assignments made on the Customers page. An account with no customer assigned sees nothing; scoping fails closed
- Every mutating endpoint requires an administrator, enforced per route **and** by a global write guard, so a route added later without the check is still refused
- Endpoint lists, status counters, activities, job logs, backup statistics, storage usage, file browsing and downloads are filtered to the caller's customers
- Server-wide pages — Logs, Settings, Servers, Replication, Disk Guard — are administrator-only
- The Users page gained the customer picker that was missing

**After updating, existing non-admin accounts see nothing until an administrator assigns them to a customer.** That is the intended fail-closed behaviour, but it will look like a regression if you are not expecting it.

## [3.2.104] - 2026-08-31

### Fixed
- **File browser listed nothing on servers whose storage path changed after installation (#20)** — the actual root cause behind that issue; 3.2.102 fixed a real but different problem. St0r read the path from `/var/urbackup/backupfolder`, **which is only written at install time**, so changing the storage path in UrBackup's own UI left St0r looking in the original directory: backups succeed, St0r finds nothing, every backup reports missing
- The settings database (`clientid=0, key='backupfolder'`) is now the authoritative source, falling back to `/var/urbackup/backupfolder` (with a warning) then `/etc/urbackup/backupfolder`
- `Backup path not found` names the path actually checked and points at UrBackup's storage setting, so a misconfigured path reads as a misconfigured path rather than a missing backup

## [3.2.103] - 2026-08-30

### Security
- **All npm advisories resolved — 9 down to 0.** Backend 3 (2 high, 1 moderate) → 0; frontend 6 (4 high, 2 moderate) → 0. Cleared `brace-expansion`, `js-yaml`, `undici`, `nanoid` and `postcss`
- **react-router 6 → 7**, the only fix for `GHSA-wrjc-x8rr-h8h6` (open redirect via backslash in `<Link>`/`useNavigate`) and `GHSA-337j-9hxr-rhxg` (arbitrary constructor injection in `deserializeErrors()`). Behaviour-neutral: St0r had already opted into v7 semantics and uses only the declarative API

## [3.2.102] - 2026-08-30

### Fixed
- **File browser showed a client's backups but no files inside them (#20).** UrBackup's per-client backup folders are mode `0750` owned by `urbackup:urbackup`, so St0r can only read them when its service user is in the `urbackup` group — while its database is mode `0664`. That asymmetry populated the backup dropdown and denied every file listing
- **Permission failures are reported as `503` naming the exact fix** (`sudo usermod -a -G urbackup <service user> && sudo systemctl restart urbackup-gui`) instead of a bare 404. Three handlers had collapsed `EACCES` and `ENOENT` into the same "not found", disguising an operator-fixable problem as a missing backup
- **Updates repair the group membership automatically.** `install.sh` only adds the service user to the `urbackup` group when UrBackup Server is already installed, so installing St0r first skipped it permanently
- **The silent `/media/BACKUP/urbackup` fallback is gone** — an unreadable `/var/urbackup/backupfolder` now reports an unconfigured storage folder
- `Backup not found` names the id it looked for and notes it may have been pruned

## [3.2.101] - 2026-08-18

### Fixed
- **Migrations are idempotent.** `005_btrfs_replication.sql` used a bare `ADD COLUMN`, so every update after the first logged `ERROR 1060 (42S21): Duplicate column name 'btrfs_mode'`. All six migrations are now re-runnable
- **Migration failures roll the update back.** The updater had hedged each migration with `|| echo "WARN: migration may have already been applied"`, so a real failure — bad SQL, a missing table, a permissions problem — printed a reassuring warning and the update continued to "success" against a half-migrated database. The abort deliberately uses a failing command rather than `exit`, because Bash does not fire an `ERR` trap on an explicit `exit`
- Database connectivity is checked once before the migration loop, so an unreachable database says so plainly instead of surfacing as every migration failing in turn

## [3.2.100] - 2026-08-18

First release since v3.2.92 — auto-updating installs had been pinned there because 3.2.93–3.2.99 were committed but never released.

### Fixed
- **The Linux client installer was broken end to end on Debian 12/13 (#19).** `apt-key add` was removed in Debian 12 and aborted the script under `set -e`; `lsb_release -sc` is not installed by default so the codename came out empty; the apt repository it configured has no packages for bookworm/trixie; config was written to `/etc/default/urbackupclient` using keys the client never reads; and it used port 55414 (the web UI) rather than 55415 for internet clients, never enabling internet mode. It could not install, and could not have connected if it had
- The Linux download now serves the same pre-configured self-extracting installer the UrBackup web UI hands out, with name, server address, internet port and auth key baked in — distribution-independent, no apt repository
- Windows and Linux installers share one code path; requesting an installer for a nonexistent client id returns a clear error instead of a generic installer carrying the global auth key and no client name; download failures surface in the page instead of being saved as a broken `.sh`

## [3.2.99] - 2026-08-02

_Committed between releases; shipped in [3.2.100]._

### Changed
- Consolidated release build

## [3.2.98] - 2026-08-02

_Committed between releases; shipped in [3.2.100]._

### Fixed
- **Restore activities were missing from the Activities page entirely (#17)** — UrBackup records restores in its own table, which St0r never read. File and image restores now appear alongside backups with a Restores filter, restore badges, and the restored path on hover

## [3.2.97] - 2026-08-02

_Committed between releases; shipped in [3.2.100]._

### Added
- **Disk guard (#18).** Free space on the backup volume is checked every 10 minutes and escalates — warn at 75%, alert at 85%, and at 93% new file and image backups pause so the volume cannot fill. UrBackup's nightly cleanup reclaims space and backups resume automatically below 70%
- Settings gains a Storage Protection tab with live usage, guard event history, and admin actions to reclaim space or prune orphaned files
- Retention floors are editable in Backup Defaults

### Fixed
- **Retention floors could exceed their ceilings** (`min_file_incr=40` against a max of 20), silently stopping UrBackup from pruning old backups. Floors are realigned and the server rejects any settings save where a `min_*` is not below its `max_*`
- The `no_images` toggle is labelled as disabling image backups rather than "Headless Mode"

## [3.2.96] - 2026-07-22

_Committed between releases; shipped in [3.2.100]._

### Fixed
- **Backup triggers report the real reason when the UrBackup API login fails (#16)** instead of a generic "unable to login", and login no longer caches an unauthenticated salt session that made `start_backup` fail silently

### Security
- Remaining dependency CVEs resolved

## [3.2.95] - 2026-06-17

_Committed between releases; shipped in [3.2.100]._

### Fixed
- **Clients with file or image backups disabled show Disabled instead of Failed (#14)**, and no longer count as needing attention. St0r reads UrBackup's authoritative `file_disabled`/`image_disabled` flags

## [3.2.94] - 2026-06-15

_Committed between releases; shipped in [3.2.100]._

### Fixed
- **Email & Alerts settings persist (#13)** — mail settings are saved via UrBackup's mail endpoint rather than the general endpoint that silently dropped them
- Further disabled-backup status detection (#14)

## [3.2.93] - 2026-05-13

_Committed between releases; shipped in [3.2.100]._

### Security
- All npm audit findings resolved across backend and frontend — critical `node-tar`, high `undici`/`form-data`/`nodemailer`, moderate `react-router`; axios upgraded to 1.15.x clearing 15 CVEs including SSRF, prototype pollution and header injection; bcrypt, sqlite3 and nodemailer upgraded to clear high-severity advisories
- **Database-backup endpoints now require admin**, closing a privilege-escalation path via crafted SQL dump upload
- **The JWT is no longer returned in the login response body** — it lives only in the HttpOnly cookie
- `\r\n` is sanitized in `.env` writes, preventing `JWT_SECRET` overwrite via Settings
- `GET /api/users` and `PUT /api/client-settings/:id` require admin
- Debian 13 Trixie compatibility — removed the `software-properties-common` dependency (#10)

## [3.2.92] - 2026-04-01

### Added
- Customer cards are clickable to expand an inline panel showing all assigned endpoints with online/offline status dots — no need to open Edit just to see assignments
- Bulk-add multiple endpoints to a customer at once using a checkbox list with a "Select all" shortcut, replacing the one-at-a-time dropdown

### Fixed
- Replaced browser `alert()`/`confirm()` dialogs in the Customers page with inline modal confirmations

Closes #8

## [3.2.91] - 2026-04-01

### Fixed
- Endpoints page falls back to the UrBackup HTTP API when the SQLite database is unreadable — fixes fresh installs with NFS-mounted storage where `/var/urbackup/backup_server.db` permissions differ from the service user
- Endpoints page shows a clear error banner with the actual error message and a fix command (`sudo chmod 644 /var/urbackup/backup_server.db`) instead of silently showing an empty list
- UrBackup database connection resets and retries on stale cached connections, handling an NFS remount without a service restart

Closes #7

## [3.2.90] - 2026-03-27

### Security (all fixes tested and deployed)
- **Fail-fast on missing secrets**: Server now refuses to start if `APP_SECRET_KEY` or `JWT_SECRET` are missing or use insecure defaults — no silent ephemeral key fallback
- **CORS lockdown setting**: New toggle in Settings → Client Installer → Security to restrict API access to the configured FQDN only. Off by default (safe for multi-origin setups); takes effect instantly without restart
- **Dynamic CORS**: CORS and CORS_LOCK are re-evaluated on every request so Settings changes apply immediately
- **Path traversal fix**: File browser now uses `realpathSync()` to resolve symlinks before path boundary checks, preventing symlink escape attacks
- **Shell injection fix**: UrBackup SQLite write now passes SQL via stdin instead of as a CLI argument
- **Admin-only authkey**: `GET /clients/:id/authkey` now requires admin role
- **Rate limiting**: `/api/2fa/*` and `/api/auth/change-password` limited to 10 req/min (tested: 429 after 10 hits)
- **Default password**: First-install admin password is `admin123` with a prominent change-immediately warning in logs
- **Folder download**: File browser now shows a `.zip` download button on every folder — streams a ZIP via the server's `zip` binary
- **File download size limit**: Files over 2 GB are rejected to prevent bandwidth DoS
- **Helmet CSP**: Explicit Content-Security-Policy headers with `defaultSrc: 'self'`, `frameAncestors: 'none'`
- **Error handler**: 5xx errors now return generic "Internal server error" message; full details only in server logs
- **Graceful shutdown**: DB pool is closed before process exit on SIGTERM/SIGINT
- **Temp dir permissions**: Image backup export dir changed from `0o777` to `0o750`
- **Session TTL**: UrBackup API session cache reduced from 30 min to 10 min
- **TOTP window**: Reduced from ±2 to ±1 time steps (30s tighter window)

### Changed
- **File Browser**: Redesigned calendar — two-panel layout (calendar left, backup selector right), backup count badges on days, incremental/full icons, cleaner day cells, better empty state
- **File Browser**: Folder rows now have both "Open" and ".zip" download buttons

## [3.2.89] - 2026-03-27

### Added
- **Get Install Command**: On the Servers page, remote servers without an agent now show a "Get Install Command" button. Clicking it calls the backend to generate a one-time 64-char token (24h expiry), then displays a `curl` command the user can copy and run on the remote server. The command connects back to St0r via the configured FQDN over HTTPS (e.g., `https://stor.agit8or.net`). Once run, the agent installs itself and automatically registers back with St0r — no manual key entry required.
- **Public agent install endpoints**: Three new token-protected public routes (no JWT needed): `GET /api/agent-install/:token` serves a dynamic bash installer script; `GET /api/agent-package/:token` streams the agent tarball; `POST /api/agent-register` receives the generated API key from the newly installed agent and stores it encrypted in the DB.

## [3.2.88] - 2026-03-27

### Added
- **Servers page** (`/servers`): New page in the sidebar for managing this server and remote Linux servers from the UI. The local server is always present; remote servers can be added and managed.
- **stor-agent**: Lightweight Express.js management daemon (`agent/`) that runs on remote servers. Exposes a REST API (port 7420, API key auth) for metrics, OS updates, reboots, and St0r/UrBackup updates. Systemd service, auto-generates API key on first run.
- **Agent installation**: SSH-based auto-install pushes the agent to a remote server in one click. Alternatively, copy a `curl` command to run manually on the remote server, then paste the API key into St0r.
- **Per-server metrics**: CPU %, memory %, disk %, network throughput, uptime, hostname — fetched from `/proc` locally or via agent remotely. Auto-refreshes every 30 seconds.
- **Per-server operations**: Check OS updates (apt list --upgradable), apply OS updates, reboot — all from the server card. Remote servers also get St0r update and UrBackup update buttons.
- **Operation log viewer**: Live scrolling terminal log (same polling pattern as About page) for OS update and St0r update operations.
- **DB migration 006**: `managed_servers` table stores server config including encrypted SSH credentials and agent API keys.
- **Backend**: `services/agentClient.ts` (HTTP client), `services/serverSsh.ts` (SSH for install), `controllers/servers.ts`, `routes/servers.ts`, registered at `/api/servers`.

### Fixed
- **Settings page**: Removed "Automatic Backup Database Repair" checkbox (`autoshutdown` key). Testing confirmed UrBackup ignores this key in `general_save` — it always returns `false` regardless of what is saved. The label was also incorrect (`autoshutdown` means "shutdown after backup" in UrBackup, not database repair).
- **File Browser**: Replaced the flat backup card grid with a calendar date picker. Days with backups are highlighted with a colored dot. Clicking a day auto-selects single backups or shows a card picker for multiple backups on the same day.

## [3.2.87] - 2026-03-27

### Changed
- **Documentation page fully updated**: In-app Documentation page now reflects all current features. Features Overview expanded from 6 generic cards to 8 accurate cards covering real-time monitoring, client management with version display, storage limits, standby replication, security/2FA, one-click updates, advanced settings, and modern UI. Added dedicated sections for Replication (setup guide, trigger modes, alert channels), Security & Access Control (user roles, 2FA setup, security defaults), and Updates (St0r auto-update, UrBackup server update). Client list description now mentions version display and color-coded storage limit bars. Settings section expanded to cover SMTP/email, Pushover notifications, and internet client installer. Quick Reference updated: default password corrected to `admin123`, UrBackup internet port (55415) added to port list.

## [3.2.86] - 2026-03-27

### Removed
- **UrBackup Client Versions card removed from About page**: Client software versions are now shown directly on the Clients page under each endpoint name, making the About page dedicated to St0r update management only.

## [3.2.85] - 2026-03-27

### Added
- **UrBackup client version on Clients page**: Each endpoint now shows its UrBackup client software version string as small monospace text under the endpoint name. Data comes from the UrBackup status API; only visible for clients that have reported their version.

### Changed
- `Client` TypeScript interface extended with `client_version_string` and `os_simple` fields.
- `getClients()` now passes `client_version_string` through from the UrBackup status API merge.

## [3.2.84] - 2026-03-27

### Added
- **UrBackup server update management (About page)**: New card shows the installed UrBackup server version (from `dpkg`) vs the latest release on GitHub (`uroni/urbackup_backend`). When an update is available, an orange "Update UrBackup" button triggers an `apt-get install --only-upgrade urbackup-server` in the background via systemd-run, with a live terminal log and automatic service restart.
- **New backend endpoints**:
  - `GET /api/system-update/urbackup-version` — installed vs latest UrBackup server version
  - `POST /api/system-update/urbackup-update` — triggers apt-based UrBackup server upgrade
  - `GET /api/system-update/urbackup-update-log` — polls upgrade progress log
  - `GET /api/system-update/client-versions` — returns client version strings from UrBackup status API

## [3.2.83] - 2026-03-27

### Fixed
- **SMTP Server and Use SSL/TLS not saving in Settings → Email & Alerts**: The `getServerSettings` response merged settings from three sources (defaults, UrBackup API, direct SQLite read). The direct SQLite read was applied last with highest priority, and UrBackup's database contains default empty-string rows for all email fields. These empty rows silently overwrote values that had been saved through the UrBackup API on every page reload. Fixed by swapping the merge order so the UrBackup API response takes priority over the raw SQLite read. The FQDN (managed by St0r's `.env`) is re-pinned after both spreads to remain authoritative.

## [3.2.82] - 2026-03-22

### Fixed
- **Server outage: CORS blocked production domain**: The CORS allowlist added in v3.2.80 only included localhost variants. The production domain `https://stor.agit8or.net` was not included, causing 500 errors on every browser request. Reverted CORS to `origin: true` (reflect origin) with `credentials: true` — appropriate for a self-hosted internal tool where the auth layer is the actual security boundary.
- **Update-log route dropped**: `GET /api/system-update/update-log` was accidentally omitted when refactoring `system.ts` to use `router.use(authenticate)` at the top. The floating update window and About page update polling both returned 404. Route re-added.

## [3.2.81] - 2026-03-22

### Security
- **Update-log endpoint now requires authentication**: Previously unauthenticated; JWT is stateless so the HttpOnly cookie remains valid through service restarts.
- **CORS restricted to known origins**: `cors()` with no options allowed any origin. Now only allows `localhost:5173`, `localhost:3000`, and `FRONTEND_URL` env var. Unknown origins receive a 500 CORS error.
- **Token query-param restricted to download routes**: The `?token=` fallback in the auth middleware was available on all routes. Now only permitted on paths starting with `/download` (file download endpoint only).
- **2FA race condition fixed**: `setup2FA` previously overwrote the TOTP secret on every call, invalidating any QR code already being scanned. Now returns 400 if 2FA is already enabled — user must disable first before re-enrolling.
- **Fake backup codes removed**: 2FA backup codes were generated and shown to the user but never stored or validated — login would always reject them. Removed the misleading UI section and response field. The `backupCodes` response field is no longer returned.
- **Internal error details removed from API responses**: `message: error.message` was returned to authenticated clients in 12 error paths across 6 controllers, potentially leaking DB schema details, file paths, or stack traces. All replaced with `'An internal error occurred'` (full error still logged server-side).

## [3.2.80] - 2026-03-22

### Security
- **[Critical] SSH command injection**: `service_stop_cmd` / `service_start_cmd` on replication targets were embedded in SSH remote commands without validation. Now validated against an allowlist (`systemctl stop|start|restart|reload <unit>` or `service <unit> stop|start|restart`) before execution.
- **[Critical] `.env` file injection**: Admin-supplied settings values could contain newlines, injecting arbitrary keys (e.g. `JWT_SECRET`) into the `.env` file. Values are now stripped of `\r\n` before writing.
- **[Critical] SQLite `.backup` command injection**: Replication sqlite_path was user-controlled and embedded in a SQLite dot-command. Now validated to `[a-zA-Z0-9/_. -]+` and passed via `-cmd` flag instead of shell-interpolated argument.
- **[High] Path traversal in file browser**: `getFilesInBackup` had no containment check on the user-supplied `path` query parameter — `../../etc` would traverse outside the backup directory. Added the same `startsWith(backupBasePath)` guard that `downloadFile` had.
- **[High] Authorization bypass on user/customer/storage routes**: `POST /api/users`, `PUT /api/users/:id`, `DELETE /api/users/:id`, all customer mutation routes, and storage limit mutations only required `authenticate`, not admin. Any authenticated user could create admins, delete accounts, or modify customer records. Added `requireAdmin` to all mutating routes.
- **[High] JWT token in response body**: Login response returned `token` in JSON body in addition to setting it as an HttpOnly cookie, defeating XSS protection. Removed from response body.
- **[High] Insecure backup code generation**: 2FA backup codes used `Math.random()` (not cryptographically secure). Now uses `crypto.randomBytes(5).toString('hex')`.
- **[Medium] HTML injection in bug report emails**: User-supplied fields were interpolated into the HTML email template unescaped. All fields now passed through an HTML-escaping function.
- **[Medium] Unbounded replication query limit**: `getRuns` accepted arbitrary `limit` values. Now capped at 500, minimum 1, non-numeric values default to 50.
- **[Medium] Synchronous file copy blocks event loop**: `fs.copyFileSync` on multi-GB VHD files blocked all requests during copy. Changed to `fs.promises.copyFile`.
- **[Medium] Recursive `pump()` without await**: `clientInstaller.ts` called `pump()` without `await`, building an unbounded call stack on large files. Added `await`.
- **[Medium] Inactive users returned by getAllUsers**: `getAllUsers()` returned all rows including `is_active = FALSE`. Added `WHERE is_active = TRUE`.
- **[Medium] Content-Disposition filename injection**: Download filename used `filename="..."` which breaks on filenames containing `"`. Changed to RFC 5987 `filename*=UTF-8''...` encoding.
- **[Low] StrictHostKeyChecking=no**: SSH connections without a known-hosts fingerprint used `no`, which accepts any host key (MITM risk). Changed to `accept-new` (trust on first connect, reject changes).
- **[Low] Self-deletion / last-admin deletion**: Admins could delete their own account or the last admin account, locking everyone out. `removeUser` now rejects both cases.
- **[Low] Weak JWT secret warning**: Added startup warning if `JWT_SECRET` is unset or equals the insecure default value.

## [3.2.79] - 2026-03-22

### Fixed
- **Endpoints page empty on some installs**: UrBackup may store `delete_pending` as `NULL` rather than `0` for active clients (observed on root installs). All SQL queries used `WHERE delete_pending = 0` which, per SQLite semantics, excludes `NULL` rows. Changed to `(delete_pending = 0 OR delete_pending IS NULL)` across all 10 affected queries. Clients that were visible in UrBackup's own UI but invisible in St0r's Endpoints page will now appear correctly.

## [3.2.78] - 2026-03-22

### Fixed
- **"Completed Today" showing last 24h instead of current day**: The date filter for "today" used `diffDays < 1` (rolling 24-hour window) instead of comparing against midnight. Now uses `ms >= todayMidnight` so the count resets at 00:00 like you'd expect. The "Errors Today" stat tile uses the same fix. The "Today" tab filter for the history table is also corrected.
- **Auto-update false-completes instantly**: The update-log endpoint kept the log from the previous run on disk. When a new update was triggered, the first poll (within ~1s) read the stale log which already contained "SUCCESS", causing the frontend to show "Update complete!" and reload before anything had actually run. Fixed by: (1) the backend now truncates the log file synchronously before firing the update script, and (2) the frontend now requires seeing `inProgress=true` at least once before acting on a SUCCESS/FAILED state (using a `useRef` to avoid stale closures).

## [3.2.77] - 2026-03-22

### Fixed
- **Storage dashboard error on non-administrator installs**: Backup storage path was hardcoded to `/home/administrator/urbackup-storage` in two places. It now reads the actual path from UrBackup's `backup_server_settings.db` (`backupfolder` key), falling back to `/var/urbackup` if unset. The `URBACKUP_BACKUP_PATH` env var can still override it. Fixes `df: /home/administrator/urbackup-storage: No such file or directory` errors on servers where the install user isn't `administrator`.

## [3.2.76] - 2026-03-21

### Fixed
- **Fresh install missing replication tables**: The installer only ran `database/init/01_schema.sql` on new installs, skipping all migrations. Any feature added via a migration (replication, managed mode tables) was absent, causing 500 errors (`Table 'urbackup_gui.replication_settings' doesn't exist`) that broke the endpoints page and other views. The installer now also runs all migration files on fresh installs.

## [3.2.75] - 2026-03-14

### Fixed
- **Backup history showing all backups as "Full"**: UrBackup's `incremental` column is not a 0/1 flag — it uses 0 for full and 1, 2, 3... (incrementing counter) for incrementals. The Activities/backup-history query used `=== 1` (only matched level 1) instead of `!== 0` (matches any incremental level). Only the very first incremental after a full was correctly labelled; all subsequent ones appeared as "Full".

## [3.2.74] - 2026-03-12

### Added
- **btrfs-aware replication**: Replication now correctly handles btrfs-based UrBackup storage
  - Auto-detects whether backup storage is on btrfs at run time (`findmnt -o FSTYPE`)
  - If btrfs detected: uses `btrfs send | ssh btrfs receive` instead of rsync, preserving all snapshot parent/child relationships and deduplication on the target
  - Incremental sends: each subvolume's btrfs parent is tracked — if the parent is already on the target, an incremental send (`btrfs send -p`) is used instead of a full send
  - Already-received subvolumes are skipped on subsequent runs (idempotent)
  - Falls back gracefully: if no subvolumes found (e.g. empty dir), reverts to rsync for that path; individual subvolume failures are logged but don't abort the run
  - Per-target **Storage Transfer Mode** selector in the target modal:
    - **Auto-detect** (default): btrfs send/receive if source is btrfs, rsync otherwise
    - **Force btrfs send/receive**: for when you know the storage is btrfs
    - **Force rsync**: bypass detection and always use rsync
  - `btrfs-progs` must be installed on both source and target servers when using btrfs mode
  - Setup instructions updated to mention btrfs-progs requirement

## [3.2.73] - 2026-03-10

### Fixed
- **Stale image_ok status after backup deletion**: UrBackup leaves `image_ok=1` in the DB after you manually delete all image backups (it only recalculates on the next backup run). `image_ok` is now overridden to `false` when live backup count is 0, so the client correctly shows no image backup status instead of a stale OK.

## [3.2.72] - 2026-03-10

### Added
- **Download backup**: Each backup row has a Download button — fetches the `.sql.gz` file directly to the browser
- **Restore from existing backup**: Restore button per row shows a warning confirm dialog before overwriting the database
- **Upload & Restore**: File picker at the bottom of the Configuration Backup tab — upload a `.sql` or `.sql.gz` file from your computer to restore; uploaded file is also saved to the backup list

## [3.2.71] - 2026-03-10

### Fixed
- **Configuration Backup completely broken**: Frontend was calling non-existent API endpoints (`/database-backup/:id`, `/database-backup/:id/restore`, expected `{id,name,createdBy}` response) while backend uses a file-based MySQL dump system with different routes/format — nothing worked at all
- **Backup creation required manual name entry**: Now auto-named with `YYYY-MM-DD_HH-MM-SS` timestamp, single-click create

### Added
- **Delete backup**: Trash button per backup row triggers an inline confirm dialog before deleting the `.sql.gz` file
- **Backup list shows**: human-readable date/time, filename, compressed size, and age

## [3.2.70] - 2026-03-10

### Fixed
- **Server Settings page layout broken**: Page was missing the `Layout` wrapper, causing the sidebar, nav menu, and CSS to disappear when visiting `/server-settings` directly

### Added
- **Storage by Customer tab** on Server Settings page: Shows backup storage usage (file + image backups) aggregated per customer, with a progress bar and percentage of total. Unassigned clients grouped separately.

## [3.2.69] - 2026-03-09

### Fixed
- **Backup deletion hanging**: `rm -rf` on large backups was blocking the HTTP response for minutes, making it appear the delete had failed. The DB `delete_pending=1` flag is now set synchronously (backup disappears from the list instantly), then `rm -rf` runs in the background without blocking.

## [3.2.68] - 2026-03-09

### Fixed
- **Backup deletion broken**: Backend was correctly deleting files but the UI never updated — caused by `Backup.id` being typed as `string` while the API returns `number`, making comparisons silently fail. Fixed type, now reloads backup list from server after every delete.

### Added
- **Multi-select backups**: Checkbox on each backup row + Select All. When any are checked a "Delete N selected" button appears that bulk-deletes them sequentially.

## [3.2.67] - 2026-03-09

### Added
- **Dashboard — Successful Backups tile**: New green stat card showing count of successful backup jobs in the last 7 days, linking to Activities filtered by successful
- **Dashboard — Backup Jobs (7d) summary card**: Replaces the Backup Types bar chart with a clean numeric card showing Successful / Failed / Total job counts for the past 7 days
- **Activities page redesign**: Unified backup job list replacing the old multi-section layout
  - Single filterable table showing all backup jobs with Client, Customer, Date/Time, Type, Duration, Size, and Issues columns
  - Status filter tabs: All / Running / Successful / Errors
  - Type filter: All / File / Image
  - Client dropdown filter
  - Date range tabs: Today (default) / Last 7 Days / Last 30 Days / All Time
  - Running jobs shown as rich progress cards with speed, ETA, and cancel button
  - Click any completed job row to expand inline log entries
  - Customer column sourced from MariaDB customers/customer\_clients tables
- **Backend `/api/urbackup/backup-stats`**: New endpoint returning successful/failed/total job counts for a configurable number of days

### Fixed
- Dashboard backup stats (Successful/Failed counts) now load on initial render — no more `—` placeholder on page load
- Failed Backups tile now shows job-level count from backup-stats API (consistent with Successful tile)
- Report Bug button now opens GitHub Issues directly (`https://github.com/agit8or1/St0r/issues/new`) instead of the custom in-app modal

## [3.2.23] - 2026-03-04

### Added
- **Full Standby Replication** — Mirror UrBackup to one or more DR targets via SSH/rsync
  - Replication dashboard with Overview, Targets, Settings, and Alerts tabs
  - Per-target test connection (SSH ping + rsync dry-run)
  - Run history with step-by-step log viewer per target
  - AES-256-GCM encrypted storage of SSH private keys and passwords
  - Hook-based and schedule-based triggers with configurable debounce
  - Email and webhook alert channels for failures, staleness, and recovery
- **Replication health card** on Dashboard (shows overall status, healthy target count, worst lag)
- **Clickable Dashboard stat cards** — Total Endpoints → /clients, Active Tasks → /activities, Storage → /server-settings, etc.

### Fixed
- Settings pipeline — UrBackup boolean settings now sent as `1`/`0` not `true`/`false`
- Client endpoint settings now show correct effective values (resolves group vs. client override confusion)
- Global settings (getSettings/setSettings) correctly flatten the UrBackup API response
- Backup trigger now surfaces `start_ok=false` as a clear inline error message instead of silently failing
- Backup buttons use inline React notification instead of browser `alert()`
- ServerSettings save/restore use inline confirm dialogs instead of `window.confirm()`
- FileBrowser restore uses inline confirm dialog instead of `window.confirm()`
- `ClientManagementModal` — all 11 `alert()`/`confirm()` calls replaced with inline state modals
- `Replication` page — all `alert()` calls replaced with inline notification banner
- SQL injection mitigation: FQDN validated with strict hostname regex before any DB write
- Client settings persistence: `getClientSettings` now returns `v.value` (effective resolved value) instead of `v.value_group`
- Image backups in Activities now grouped by session — 3-partition backup shows as one entry ("Image Backup (C:, D:, System Reserved)")

## [3.2.22] - 2026-03-04

### Fixed
- Settings persistence across page reloads
- Compact endpoints and dashboard UI layout improvements
- UrBackup API no-password login uses GET (not POST with `plainpw=1`)
- Update UI uses inline confirm state instead of `window.confirm()`
- Reconnecting state surfaced to user; errors shown inline

## [3.2.18] - 2026-03-03

### Fixed
- Windows installer embeds correct server FQDN from settings
- `.env` file permissions set correctly on production install
- Settings sync between GUI and UrBackup `backup_server_settings.db`
- Settings defaults applied correctly on first run
- Production systemd service path fixes
- `npm audit` high-severity vulnerabilities patched

## [3.2.5] - 2025-12-08

### Fixed
- **Critical**: Fixed stale/stuck jobs showing in Running Backups section
  - Jobs with -1% progress (failed/crashed) are now automatically filtered out
  - Jobs marked as complete no longer appear in running activities
  - Real-time filtering prevents stale jobs from displaying in UI
- Fixed Activities page "Completed" counter to respect date range filters
  - Counter now shows accurate count based on selected filter (Today, Last 7 Days, Last 30 Days, All Time)
- Fixed `[object Object]` errors in Client Backup Schedule settings
  - Improved error message handling to always display readable strings
  - Added proper type checking for error objects before display

### Added
- **Automatic Stale Job Cleanup**: Background process runs every hour
  - Initial cleanup runs 5 minutes after server start
  - Automatically stops and removes jobs with negative progress
  - Prevents accumulation of zombie/stale backup jobs
  - Logged activity visible in server logs
- **Manual "Clear Stale Jobs" Button**: Added to Activities page
  - Orange button in page header for on-demand cleanup
  - Shows confirmation dialog before clearing
  - Displays count of jobs found and cleared
  - Immediately refreshes activities list after cleanup

### Changed
- Enhanced Activities page with better stale job management
- Improved error handling across all frontend components
- Better logging for stale job detection and cleanup operations

## [3.2.4] - 2025-11-20

### Fixed
- **Critical**: Fixed 2FA setup and verification
  - Increased database column `totp_secret` size from 32 to 100 characters
  - Fixed user ID field name mismatch (`.id` → `.userId`)
  - Fixed 2FA issuer name to display "St0r GUI" instead of "UrBackup GUI"
- Fixed NaNmin display in backup durations (now shows "N/A" for missing data)
- Improved 2FA error handling with detailed logging
- **Website Screenshots**: Replaced incorrect placeholder screenshots with actual St0r interface
  - Screenshot 2 now correctly shows Client Management with File & Image backup status indicators
  - All screenshots now display proper St0r backup management interface
  - Removed unrelated AI Filter and Email Washing Machine screenshots

### Added
- **2FA Login Enforcement**: Users with 2FA enabled are now prompted for code during login
  - Beautiful UI prompt with shield icon
  - Auto-focus on 2FA input
  - Back button to return to login if needed

### Changed
- Enhanced 2FA verification flow with better error messages
- Login page now handles 2FA requirement gracefully
- Updated project website with carousel/lightbox screenshot viewer (similar to Depl0y project page)
- Improved screenshot captions to better describe file and image level backup features
- Enhanced website presentation at https://agit8or.net/projects/stor.html

## [3.2.3] - 2025-11-20

### Fixed
- About page no longer crashes when API calls fail
- Added null/undefined checks for activeInstalls display
- Fixed favicon.ico 404 error (added floppy disk emoji favicon)
- About page now gracefully handles expired JWT tokens

### Added
- Database migration script for existing installations (`database/migrations/add_installations_table.sql`)
- Emoji favicon (💾 floppy disk) for browser tab

### Changed
- Improved error handling in About page component
- Better defensive programming for API responses

## [3.2.2] - 2025-11-20

### Fixed
- **Critical**: Added missing `installations` table to database schema
  - Fixes 500 errors on version tracking endpoints
  - Resolves About page blank/crash issues
  - Installer now creates all required database tables
- Fixed vite.svg 404 error (removed reference from index.html)
- Fixed version.json not being included in deployment package
- About page now handles API failures gracefully

### Changed
- Updated database schema to include installations tracking table
- Improved installer to ensure all database tables are created
- Enhanced error handling in version API endpoints

## [3.2.1] - 2025-11-20

### Fixed
- **Critical**: Fixed installer UrBackup Server download failure
  - Changed from broken download URL to Ubuntu PPA installation method
  - Now uses `ppa:uroni/urbackup` for reliable installation
  - Added OS detection for Ubuntu/Debian systems
- **Critical**: Fixed deployment package structure
  - Package now extracts to correct `urbackup-gui/` directory
  - Resolved "Package extraction failed" error
  - Deployment package now includes proper directory hierarchy
- Updated installer to use correct deployment package URL (v3.2.1)

### Changed
- Improved installer error messages for unsupported distributions
- Enhanced deployment package structure for remote installations

## [3.2.0] - 2025-11-20

### Added
- **File Browser**: Browse and download files from any backup
  - Navigate through folders in backups
  - Download individual files
  - Multi-select files for restore
  - Works with both file and image backups
- **File Restore from Web**: Restore multiple files directly to client from web interface
  - Select files/folders with checkboxes
  - Restore to original locations
  - Confirmation dialogs for safety
- **Bare Metal Restore Page**: New dedicated page for system recovery
  - Download UrBackup Restore CD/USB ISO
  - Link to Rufus USB creation tool
  - Step-by-step restore instructions
  - List of all clients with image backups
  - Display backup IDs needed for restore
- Improved deployment script with automatic build and deploy

### Fixed
- **Critical**: Fixed timestamp calculation showing backups "55830 years in the future"
  - Backend: Added proper handling for NULL/invalid timestamps
  - Frontend: Returns "Never" for invalid dates instead of nonsensical values
  - Fixed date parsing for SQLite DATE fields
- **Critical**: Fixed backup history showing 0 backups
  - Fixed NULL handling in delete_pending column (was filtering out all backups)
  - Fixed incremental detection (changed from === 1 to !== 0 for proper level detection)
- **Critical**: Fixed file browsing showing "no files"
  - Corrected path construction: /backupfolder/clientname/backuppath/
  - Added proper backup folder detection from /var/urbackup/backupfolder
  - Fixed security check path validation
- Fixed backup type display (now correctly shows 2 Full + 4 Incremental instead of 5 Full + 1 Incremental)
- Fixed download security check blocking all file downloads (403 Forbidden)

### Changed
- Updated deployment process to properly sync files to /opt/urbackup-gui
- Improved error handling and logging throughout file browsing system

### Technical Notes
- File browsing reads directly from backup storage directories
- Downloads stream files with authentication
- Restore operations integrate with UrBackup's native restore API
- All file operations include security checks to prevent directory traversal

## [3.1.0] - 2025-11-17

### Added
- **Real-time backup progress tracking** via UrBackup server's progress API
  - Shows live transfer speed (MB/s)
  - Displays estimated time remaining (ETA)
  - Tracks bytes transferred vs total bytes
  - Shows current operation details
  - Includes indexing phase (not just file transfer)
- **Storage pie chart** on dashboard showing used vs available backup storage
- Action type mapping for all backup operations (Indexing, Full/Incremental file/image backups, Hashing, etc.)

### Fixed
- **Critical timestamp bug** - Timestamps were displaying "in about 55824 years" due to double multiplication by 1000
  - Backend was already returning milliseconds, but frontend was multiplying by 1000 again
  - Fixed `formatTimestamp()` and `formatTimeAgo()` functions in `frontend/src/utils/format.ts`
  - Now correctly displays: "6 hours ago", "2 hours ago", etc.
- **Client status showing "Unknown"** instead of "OK"
  - Frontend expected numeric status codes (0-12) but backend returned strings ("ok", "offline", "failed")
  - Updated `getClientStatusText()` and `getClientStatusColor()` to handle both formats
  - Status now correctly displays with proper color coding (green for OK, yellow for failed, gray for offline)
- **Duplicate activities in progress** - Two entries showing for same backup
  - Progress API process ID was different from database backup ID
  - Changed merge logic to match by `clientid + type` instead of `clientid + id`
  - Now shows single merged activity with real-time progress data
- **SQLite datetime parsing** - Backend now properly parses TEXT datetime fields from UrBackup database
  - Added helper function to handle both Unix timestamps and ISO 8601 datetime strings
  - Fixes `lastseen`, `lastbackup`, and `lastbackup_image` fields

### Changed
- Enhanced activity tracking to merge database records with real-time progress API data
- Improved storage display layout with larger pie chart and better legend
- Updated client status determination logic to properly handle different backup configurations

### Technical Details
- Backend: `/home/administrator/urbackup-gui/backend/src/services/urbackup.ts`
  - Added `getActionString()` method to map numeric action codes to readable strings
  - Modified `getCurrentActivities()` to fetch from progress API and merge with DB
  - Fixed `formatClient()` to parse SQLite TEXT datetime fields
  - Updated `getClientStatus()` to handle TEXT timestamps
- Frontend: `/home/administrator/urbackup-gui/frontend/src/utils/format.ts`
  - Removed double multiplication by 1000 in timestamp formatting
- Frontend: `/home/administrator/urbackup-gui/frontend/src/utils/status.ts`
  - Added string status handling ("ok", "offline", "failed")
- Frontend: `/home/administrator/urbackup-gui/frontend/src/pages/Dashboard.tsx`
  - Added storage pie chart with donut style and percentage labels

## [3.0.0] - 2025-11-15

### Added
- Initial release of St0r - Modern UrBackup GUI
- React-based frontend with Vite
- Node.js/Express backend with TypeScript
- Dashboard with backup statistics and charts
- Client management interface
- Activity monitoring
- Settings management
- MariaDB backend for user authentication and settings
- Direct SQLite access to UrBackup database for read operations
- UrBackup API integration for write operations (start/stop backups)

### Security
- JWT-based authentication
- bcrypt password hashing
- Role-based access control
- Helmet.js security headers
- Rate limiting on API endpoints
