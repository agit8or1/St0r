# Security Policy

## Supported Versions

Only the latest release receives security fixes.

| Version | Supported |
|---------|-----------|
| 3.2.x (latest) | ✅ |
| < 3.2 | ❌ |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Report security issues by emailing **agit8or@agit8or.net** or by opening a [GitHub Security Advisory](https://github.com/agit8or1/St0r/security/advisories/new) (private disclosure).

Include:
- Description of the vulnerability and potential impact
- Steps to reproduce
- Affected versions
- Any suggested fix (optional)

You will receive a response within 5 business days. Please keep the details private until a fix is released. If confirmed, a fix will be released as soon as practical and you will be credited in the changelog unless you prefer to remain anonymous.

## How reported issues are handled

Reports are investigated and prioritized by severity, exposure, the versions affected and potential impact. A
confirmed vulnerability is tracked in a private GitHub security advisory until it is fixed. The fix ships in a
signed release, and the advisory is published with it. Public commits describe the change neutrally until then.

## Fixes and updates

Only the latest release gets fixes: there are no separate fixes for older ones, and no fixed support period. To get a
fix, update (**About → Update**; [docs/installation.md](docs/installation.md#updating)). Each
[advisory](https://github.com/agit8or1/St0r/security/advisories) names the first fixed version. To hear about new ones, choose
**Watch → Custom → Releases and Security alerts** on GitHub.

What St0r protects and where that stops, what it connects to and the test evidence are in
[Security and transparency](docs/security/README.md).

## Security & Code Quality

St0r is developed with several layers of automated checks, alongside routine security reviews and AI-assisted
code review:
- static code analysis;
- secret scanning;
- vulnerability and CVE monitoring of every dependency;
- licence and lockfile integrity checks;
- shell script and workflow validation;
- code quality baselines;
- regression, end-to-end and performance tests.

The live results are in [GitHub Actions](https://github.com/agit8or1/St0r/actions). How we work is in the
[engineering standards](docs/ENGINEERING_STANDARDS.md) and the [README](README.md#security--code-quality).

No software can be guaranteed free of vulnerabilities, which is why reports like yours matter.

## Security Features

### Authentication
- Password hashing with **bcrypt** (cost factor 10)
- JWT tokens stored in **HttpOnly cookies** — not accessible to JavaScript
- Sessions expire after 24 hours, and are revoked at once when the password changes or the account is disabled
- Rate limiting on `/api/auth/login`: 10 failed attempts per IP per 15 minutes (successful sign-ins are not counted)
- Session token accepted only from the HttpOnly cookie or an `Authorization: Bearer` header — never from the URL
- A forced first-login password change is enforced by the server: until it is done, every API call except the password change is refused
- Optional **TOTP 2FA** per user (RFC 6238, Google Authenticator compatible)

### Transport
- **HTTPS is required in production** (SEC-11). A new install serves HTTPS (self-signed without a domain,
  Let's Encrypt with `--domain`, your own certificate with `--cert/--key/--ca`) and never falls back to plain
  HTTP when a domain or certificate is missing; the backend answers plain-HTTP API requests with
  `403 HTTPS_REQUIRED` and refuses to start on an unsafe transport configuration
- The backend listens on `127.0.0.1` and accepts connections only from loopback (nginx) and the configured
  `ST0R_TRUSTED_PROXIES`; `X-Forwarded-*` headers are believed only from those. Behind your own TLS proxy the
  nginx site admits only the listed proxies (`install.sh --behind-proxy --trusted-proxy …`)
- Session cookies always carry `Secure` in production (`COOKIE_SECURE=false` is ignored there)
- Outbound HTTPS certificates are always verified; `NODE_TLS_REJECT_UNAUTHORIZED=0` stops St0r from starting. Internal
  CAs are trusted through `NODE_EXTRA_CA_CERTS`; agents and Proxmox nodes with self-signed certificates are pinned by
  fingerprint, and agent installers pin St0r's public key when its certificate is not publicly trusted
- Two alert channels can be unencrypted: replication webhooks accept `http://` addresses, and mail is encrypted only if
  the mail server offers it or you require it
- Certificate expiry (30 / 7 days), name mismatches, untrusted chains and plain-HTTP allowances are reported in
  the log and to administrators in the UI
- Plain HTTP is possible only in explicit development mode (`ST0R_DEV_HTTP=true`, loopback only, refused with
  `NODE_ENV=production`) or on installs that were plain HTTP before 3.2.152 (`ST0R_ALLOW_INSECURE_HTTP=legacy`,
  warned about until migrated — see [docs/installation.md](docs/installation.md#migrating-an-http-installation-to-https))

### Input Validation
- FQDN/hostname inputs validated with strict regex before any SQL or shell use
- SQL queries use parameterized statements (mysql2 prepared statements, sqlite `.all()`/`.get()` with `?` placeholders)
- Field allowlist enforced on user-update SQL queries

### Secrets
- SSH private keys and passwords for replication targets stored **AES-256-GCM encrypted** in MariaDB
- The key is `APP_SECRET_KEY` in the backend `.env` (never stored in the database)
- Not encrypted: passwords and webhook addresses of replication alert channels, two-factor secrets (database), and
  Pushover keys (`.env`). Database backups contain them and the password hashes
- `.env` is excluded from version control via `.gitignore`

### HTTP Security Headers (helmet.js)
- `X-Frame-Options: DENY`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Content-Security-Policy` (configured per environment)

### Access Control
- Two roles: administrators (full access) and read-only accounts. Read-only accounts can browse and download files,
  folders, images and installers of the endpoints they can see; only administrators can restore
- Admin-only endpoints checked server-side on every request
- Non-admin users are limited to the endpoints of the customers they are assigned to; with no assignment they see nothing
- Server configuration is administrator-only, including reads: St0r settings, alert rules and server metrics

### Audit Logging
- Audited events are stored in the database (`audit_logs`) with the user, source IP, time, action and what it applied to. Administrators search, filter and export them as CSV on the **Audit Log** page (`GET /api/audit`, `/api/audit/export.csv`)
- Recorded:
  - sign-ins and failed sign-ins (unknown user, wrong password, wrong 2FA code);
  - file and folder downloads, image exports and file restores;
  - database backup downloads and restores;
  - backups started and stopped;
  - endpoint and customer removal, disabling and enabling;
  - settings saves, with field names only;
  - every other successful change made through the API: method, path and status, never the request body;
  - requests refused because the signed-in user lacks access (`access.refused`): the user, the request, the reason and the endpoint concerned. An identical refusal is recorded at most once every 10 minutes
- The request audit omits query strings and redacts installer, agent package and recovery artifact tokens from paths before writing to the journal or database.
- Secrets in event details are masked before they are stored, and the username is kept when an account is deleted later
- Each event is also written to the service journal, prefixed `[audit]`, so it survives a database outage: `journalctl -u urbackup-gui | grep '\[audit\]'`
- UrBackup-level operations proxied through the authenticated backend — never exposed directly
- The service log never contains UrBackup session ids, login salts, password hashes or client auth keys: every log line is masked before it is written, and UrBackup requests and replies are not logged, even at debug level

### Installs and updates
- Releases are signed with the St0r release key (an SSH signature on `st0r-<tag>.tar.gz`); the private key is not stored on GitHub
- `install.sh` downloads only the signed release asset and verifies it against the public key **inside install.sh itself**, never one that came with the download; it refuses an unsigned or badly signed release, or one whose `VERSION` does not match
- Updates (About → Update) are verified against `/etc/st0r/release-signers`, owned by root
- St0r runs as its own system account, `st0r`: no login shell, member of the `urbackup` group for read access to the backups, and no sudo beyond the two commands below. Installs that ran as the user who installed them are moved to it by the next update or by re-running `install.sh`
- The updater (`/usr/local/lib/st0r/auto-update.sh`), its launcher (`/usr/local/lib/st0r/start-update`) and the helper (`/usr/local/lib/st0r/st0r-helper`) are root-owned and not writable by `st0r`. The sudo rule the installer adds (`/etc/sudoers.d/st0r-update`) allows only the launcher, with no arguments, and the helper
- The helper is the panel's only other root access: a fixed set of actions (UrBackup and OS package updates, reboot, UrBackup cleanup, deleting one backup, decompressing an image backup for export, reading St0r's own journal), each of which validates its arguments itself. Backup deletion accepts only a directory at least two levels inside UrBackup's storage folder and runs as the `urbackup` user
- `/opt/urbackup-gui` belongs to the service user, so the root-run updater executes nothing from it: database migrations come from the verified tarball, and copying files and every `npm` command run as the service user
- Dependencies are installed with `npm ci` from the release's signed `package-lock.json`, with install scripts disabled (`--ignore-scripts`). The one native binary, `sqlite3`, is the official prebuilt checked against the SHA-256 pinned in the release (`setup/sqlite3-prebuilt.sha256`); without a pinned build for the platform it is compiled from its lockfile-pinned source. Updates never run `npm audit fix`: dependency changes ship in a signed release

Note: code execution as `st0r` still means control of St0r and read access to every backup (and write access to UrBackup's databases), but not root. An install that still runs as an administrator account (the move to `st0r` was skipped; the update log says why) keeps that account's sudo rights.

### Remote agents
- Authenticated by API key over TLS with a pinned certificate; the source address allowlist and the key are checked before the request body is read
- The SSH installer sets `allowed_ips` to the address St0r connects from, and the install command does the same when St0r and the agent's host are on the same private network. Otherwise (St0r's address as the agent sees it cannot be known, e.g. behind NAT) an agent with an empty list pins the first source that presents the valid key (St0r, which polls straight after registration); `"*"` allows any source explicitly
- `/health` reports the agent version, and the Servers page shows when an agent is older than the one St0r ships. Agents do not update themselves: use **Update agent via SSH** or run the install command again (the API key, certificate and settings are kept)

### Recovery drills
- Drills restore only into disposable storage: a per-run scratch directory, the helper's own decompression directories, and, for boot drills, one VM and one imported volume on the configured Proxmox node. Each is recorded before it is created, and is deleted only after checking it still carries the run's marker (VM name and tags, file name, directory name and location); anything else is left alone
- Boot-drill clones get no network device, or one NIC on a bridge St0r has checked has no uplink ports and no host address or gateway. The run stops before creating anything if the check fails
- The Proxmox API token is stored AES-256-GCM encrypted like replication credentials, is never returned by the API, and is only sent after the node's certificate matches the pinned SHA-256 fingerprint (or passes normal CA verification when none is pinned)
- Proxmox downloads drill disks from `/api/recovery/artifacts/<token>/<file>`, which needs no session: each URL carries a random 256-bit token that exists only while that one import runs, and Proxmox checks the file's SHA-256
- Canary checksums are kept in St0r's database, never taken from a backup. Customer accounts see their own endpoints' drill results and reports, read-only, without St0r's hosts, paths or VM ids

### Backup file downloads
- File downloads and folder ZIPs check, from the open file descriptor, that the file actually opened is still inside the client's backup folder, so a directory swapped for a symlink after the path check is refused. Folder ZIPs are built in-process from those descriptors; a symlinked file is included when its target is inside the client's folder

## Hardening Checklist

How to do, check and undo each step: [docs/security/hardening.md](docs/security/hardening.md). After installation:

- [ ] Change the generated first-run `admin` password, and delete `initial-admin-password.txt`
- [ ] Set a strong, random `JWT_SECRET` in `.env` (the installer generates one automatically)
- [ ] Set `APP_SECRET_KEY` to a 32-byte random hex string (`openssl rand -hex 32`)
- [ ] Use a trusted certificate (`sudo ./install.sh --domain your.domain`, or `--cert/--key/--ca` from your internal CA)
- [ ] No transport banner for administrators; no `ST0R_ALLOW_INSECURE_HTTP` in `.env`
- [ ] The backend listens on `127.0.0.1:3000` (`ss -ltn`) unless `ST0R_TRUSTED_PROXIES` limits who may connect
- [ ] Firewall: expose only ports 80, 443 (and 55415 for UrBackup internet clients) to the internet
- [ ] Enable 2FA for the admin account (Profile → Enable 2FA)
- [ ] Keep St0r updated (About → Check for Updates); dependency updates arrive in signed releases
- [ ] Check that St0r runs as `st0r` (`systemctl show urbackup-gui -p User`) and that `st0r` has no sudo rights beyond `/etc/sudoers.d/st0r-update` (`sudo -l -U st0r`)
