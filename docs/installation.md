# Installation and operations

Detailed setup, update and removal steps. For the one-line install and an overview of what it changes,
see the [README](../README.md#quick-start).

- [Before you start](#before-you-start)
- [Automated installation](#automated-installation)
- [Manual installation](#manual-installation)
- [Configuration reference](#configuration-reference)
- [Running behind an existing web server](#running-behind-an-existing-web-server)
- [Enabling HTTPS](#enabling-https)
- [Service management](#service-management)
- [Updating](#updating)
- [Uninstalling](#uninstalling)
- [Replication setup](#replication-setup)
- [Troubleshooting](#troubleshooting)

---

## Before you start

St0r must be installed **on the same machine as UrBackup Server**. It opens UrBackup's SQLite databases
and the backup storage folder as local files, so a remote UrBackup server is not supported.

| Requirement | Detail |
|---|---|
| UrBackup Server | 2.5.x — developed and verified against 2.5.38 |
| OS | Ubuntu or Debian (the installer uses `apt`) |
| Runtime | Node.js 22+, MariaDB, Nginx |

If UrBackup Server is not already installed, the automated installer will install it — from the
`ppa:uroni/urbackup` PPA on Ubuntu, or from the UrBackup maintainer's signed package source on Debian 12 and 13
(`download.opensuse.org/repositories/home:/uroni`). On other Debian versions it uses UrBackup's `.deb` file, and you
install later UrBackup versions by hand.

A Debian 12 or 13 server that has UrBackup from the `.deb` file can switch: **About** offers **Add UrBackup's package
source**. It writes two files, `/etc/apt/sources.list.d/st0r-urbackup.sources` and
`/etc/apt/preferences.d/st0r-urbackup`, and apt takes only `urbackup-server` from that source. Delete both files to go
back. UrBackup's settings, database and backup folder stay as they are.

---

## Automated installation

```bash
curl -fsSL https://raw.githubusercontent.com/agit8or1/St0r/main/install.sh | sudo bash
```

Or review it first, which is the better habit for a script run as root:

```bash
wget https://raw.githubusercontent.com/agit8or1/St0r/main/install.sh
less install.sh
sudo bash install.sh
```

Run on its own like this, the installer installs the **latest published GitHub release**, the same
one **About → Check for Updates** installs. It downloads the signed release asset
(`st0r-v<version>.tar.gz` and `.sig`) and verifies the signature against the St0r release key built into
`install.sh` itself; it refuses to install anything that does not verify. Only releases from 3.2.130 on are
signed: install older ones from a checkout. Run from inside a clone (`git clone`, then
`sudo ./install.sh` in it), it installs that checkout. To install a specific release, set
`ST0R_INSTALL_VERSION`, for example `curl -fsSL …/install.sh | sudo ST0R_INSTALL_VERSION=3.2.118 bash`.
The first line it prints says which version it chose and why.

St0r is served over HTTPS from the start: a new install gets a self-signed certificate and HTTP redirects to
HTTPS. For a trusted certificate, give it a DNS name that already points at the server (port 80 must be
reachable for the Let's Encrypt challenge):

```bash
curl -fsSL https://raw.githubusercontent.com/agit8or1/St0r/main/install.sh \
  | sudo bash -s -- --domain backup.example.com --email you@example.com
```

`--email` is optional (expiry notices). Running `install.sh --domain …` on an existing install only enables
HTTPS. For internal deployments (private DNS, an internal CA), behind your own TLS proxy, or for local
development, see [HTTPS and transport security](#https-and-transport-security). Without any option the
installer never serves plain HTTP: a missing domain or certificate means the self-signed certificate.

The installer will:

1. Install Node.js 24, MariaDB, Nginx, `rsync`, `sqlite3`, `openssh-client` — and UrBackup Server if absent.
2. Create the `urbackup_gui` database and apply the schema and migrations.
3. Create the `st0r` system account (no login shell, home `/var/lib/st0r`), which St0r runs as. An
   existing install that ran as the user who installed it is moved to this account.
4. Copy St0r into `/opt/urbackup-gui`, owned by `st0r`, and build the backend and frontend there as
   `st0r` (`npm ci --ignore-scripts` from the lockfile; the `sqlite3` binary is the official prebuilt,
   checked against the SHA-256 in `setup/sqlite3-prebuilt.sha256`).
5. Install the root-owned files: the updater `/usr/local/lib/st0r/auto-update.sh`, its no-argument
   launcher `/usr/local/lib/st0r/start-update`, the helper `/usr/local/lib/st0r/st0r-helper` (the
   panel's other root actions, each one fixed and validated), the release key
   `/etc/st0r/release-signers`, and `/etc/sudoers.d/st0r-update`, which lets `st0r` run the launcher
   and the helper and nothing else.
6. On first install, create a self-signed certificate in `/etc/ssl/st0r` (key mode 0600, valid ten years),
   write `/etc/nginx/sites-available/urbackup-gui` serving St0r over HTTPS on port 443 with port 80 redirecting,
   enable it as the **default** site, and remove `/etc/nginx/sites-enabled/default`. `--domain` starts from
   the plain site and Certbot adds TLS in step 9; `--cert`, `--behind-proxy` and `--dev-http` write their own
   site (see [HTTPS and transport security](#https-and-transport-security)). Without a transport option an
   existing St0r site is never overwritten, so re-running the installer keeps Certbot's HTTPS configuration.
7. Add `st0r` to the `urbackup` group and make `/var/urbackup/backup_server*.db` group-writable.
8. Install and start the `urbackup-gui` systemd service.
9. With `--domain`, get a certificate with Certbot and redirect HTTP to HTTPS. If Certbot fails, a new
   install falls back to the self-signed certificate rather than staying on plain HTTP.

Then open `https://YOUR_SERVER_IP` (or `https://` your domain) and sign in as `admin`. The installer prints the generated password when
it finishes; it is also in `/opt/urbackup-gui/initial-admin-password.txt` (mode 0600, never in the service log). You must
change it at first login. See [First login](../README.md#first-login).

---

## Manual installation

### 1. Dependencies

```bash
sudo apt-get update
sudo apt-get install -y curl gnupg2 nginx mariadb-server rsync sqlite3

(
  setup_dir=$(mktemp -d /tmp/stor-nodesource.XXXXXXXXXX) || exit 1
  trap 'rm -rf -- "$setup_dir"' EXIT
  curl -q -fsS --proto '=https' --max-time 120 --output "$setup_dir/setup.sh" "https://raw.githubusercontent.com/nodesource/distributions/c6e581b0d24e5d043476ddb947d70e6fe10e83c9/scripts/deb/setup_24.x" || exit 1
  echo "6e3d580f5bd7ccf2aa1e8df8d35c60d78e873c3ff8beb282c9bebd914904ad72  $setup_dir/setup.sh" | sha256sum --check --status - || {
    echo "NodeSource setup checksum failed" >&2
    exit 1
  }
  sudo bash "$setup_dir/setup.sh"
) || exit 1
sudo apt-get install -y nodejs
```

Allow HTTPS to raw.githubusercontent.com for the pinned NodeSource script. Its checksum covers the setup script only. The script still obtains the signing key from deb.nodesource.com, and APT verifies packages with that key. To update the pin, review the upstream script and update its revision and digest in both installers, the generated agent script, this guide and the Node.js tests.

### 2. Database

```bash
sudo systemctl enable --now mariadb

sudo mysql -u root <<'EOF'
CREATE DATABASE urbackup_gui CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'urbackup'@'localhost' IDENTIFIED BY 'CHANGE_ME';
GRANT ALL PRIVILEGES ON urbackup_gui.* TO 'urbackup'@'localhost';
FLUSH PRIVILEGES;
EOF

sudo mysql -u root urbackup_gui < database/init/01_schema.sql
for m in database/migrations/*.sql; do sudo mysql -u root urbackup_gui < "$m"; done
```

### 3. Application

```bash
# St0r's own account: no login, no sudo of its own
sudo useradd --system --user-group --home-dir /var/lib/st0r --shell /usr/sbin/nologin st0r
sudo install -d -o st0r -g st0r -m 0750 /var/lib/st0r

sudo mkdir -p /opt/urbackup-gui
sudo cp -r . /opt/urbackup-gui/
sudo chown -R st0r:st0r /opt/urbackup-gui

cd /opt/urbackup-gui/backend
sudo -u st0r -H npm ci --ignore-scripts
sudo -u st0r -H bash ../setup/install-sqlite3.sh "$PWD"    # pinned, checksummed sqlite3 binary
sudo -u st0r -H npm run build

sudo -u st0r tee .env >/dev/null <<EOF
NODE_ENV=production
PORT=3000
DB_HOST=localhost
DB_PORT=3306
DB_NAME=urbackup_gui
DB_USER=urbackup
DB_PASSWORD=CHANGE_ME
JWT_SECRET=$(openssl rand -hex 64)
APP_SECRET_KEY=$(openssl rand -hex 32)
URBACKUP_DB_PATH=/var/urbackup/backup_server.db
URBACKUP_API_URL=http://localhost:55414/x
URBACKUP_USERNAME=admin
URBACKUP_PASSWORD=
EOF

cd /opt/urbackup-gui/frontend
sudo -u st0r -H npm ci --ignore-scripts && sudo -u st0r -H npm run build
```

`JWT_SECRET` and `APP_SECRET_KEY` are required — the backend refuses to start without a strong
`JWT_SECRET`. `APP_SECRET_KEY` is the key used to encrypt replication SSH credentials at rest; losing it
makes stored replication credentials unreadable.

### 4. Database access for the service user

St0r reads UrBackup's SQLite databases directly, and writes to them for a few operations:

```bash
sudo usermod -a -G urbackup st0r
sudo chmod g+w /var/urbackup/backup_server.db /var/urbackup/backup_server_settings.db
```

### 5. Services

```bash
# Root-owned updater, launcher, helper, release key and their sudo rule — from the
# checkout, not from /opt (which the service user can write to)
sudo bash setup/install-root-files.sh "$PWD" st0r

sudo cp setup/urbackup-gui.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now urbackup-gui

sudo cp /opt/urbackup-gui/setup/nginx-site.conf /etc/nginx/sites-available/urbackup-gui
sudo ln -sf /etc/nginx/sites-available/urbackup-gui /etc/nginx/sites-enabled/urbackup-gui
sudo rm -f /etc/nginx/sites-enabled/default   # see the note below before running this
sudo nginx -t && sudo systemctl restart nginx
```

---

## Configuration reference

Backend settings live in `/opt/urbackup-gui/backend/.env`. The full annotated list is in
[`.env.example`](../.env.example). The ones that matter most:

| Variable | Purpose |
|---|---|
| `DB_*` | MariaDB connection for St0r's own database |
| `JWT_SECRET` | Session signing key. Required; no default is accepted |
| `APP_SECRET_KEY` | Encrypts replication SSH credentials at rest |
| `URBACKUP_DB_PATH` | Path to `backup_server.db` (default `/var/urbackup/backup_server.db`) |
| `URBACKUP_API_URL` | UrBackup HTTP API (default `http://localhost:55414/x`). Keep it on `localhost`: the API is plain HTTP, and St0r sends UrBackup's admin login and downloads endpoint installers through it, so anyone between St0r and a remote UrBackup could read the login or swap the installer. St0r also reads UrBackup's database files directly, so the two must run on the same machine anyway |
| `URBACKUP_PASSWORD` | Leave empty if the UrBackup admin account has no password |
| `ST0R_DISK_*` | Disk guard thresholds — see `.env.example` |
| `ST0R_TRANSPORT` | `https` (nginx on this host terminates TLS, default) or `proxy` — see [HTTPS and transport security](#https-and-transport-security) |
| `ST0R_TRUSTED_PROXIES` | Reverse proxy addresses/CIDRs whose `X-Forwarded-*` headers are believed (required with `proxy`) |
| `ST0R_PUBLIC_URL` | `https://` address users open; used for agent install commands and the certificate check |
| `BIND_HOST` | Backend listen address (default `127.0.0.1`; anything else needs `ST0R_TRUSTED_PROXIES`) |
| `NODE_EXTRA_CA_CERTS` | Extra CA certificates St0r trusts for outbound TLS (set by `install.sh --ca`) |
| `ST0R_DEV_HTTP` | `true` = development mode: plain HTTP, loopback only, refused with `NODE_ENV=production` |
| `ST0R_ALLOW_INSECURE_HTTP` | `legacy` = set once by the upgrade on installs that were plain HTTP; remove by migrating |
| `STOR_DRILL_SCRATCH` | Scratch storage for recovery drills (default `/tmp/st0r-drills`) — see [recovery-verification.md](recovery-verification.md) |

`.env` is preserved across updates.

---

## Running behind an existing web server

The bundled Nginx site claims port 80 as `default_server` and the installer removes Nginx's default site.
If the machine already serves web content, skip that part and proxy to the backend instead — it listens on
`127.0.0.1:3000`. Your server block must terminate TLS (St0r refuses API requests that did not arrive over
HTTPS) and set `X-Forwarded-Proto` itself, never pass a client's value through:

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}

location / {
    root /opt/urbackup-gui/frontend/dist;
    try_files $uri /index.html;
}
```

---

## HTTPS and transport security

St0r is served over HTTPS in production. The backend speaks plain HTTP only to the TLS terminator in front of
it, listens on `127.0.0.1` by default, refuses connections from anyone but that terminator, and answers any
API request that did not arrive over HTTPS with `403 HTTPS_REQUIRED` and the fix. It does not fall back to
plain HTTP when a domain or certificate is missing; it refuses to start on an unsafe transport configuration
and logs why. Session cookies always carry `Secure` in production.

| You have | Run | What you get |
|---|---|---|
| No DNS name | `sudo ./install.sh` (or `--self-signed` on an existing install) | HTTPS with a self-signed certificate in `/etc/ssl/st0r`; port 80 only redirects |
| A public DNS name | `sudo ./install.sh --domain backup.example.com [--email you@example.com]` | Let's Encrypt via Certbot; if Certbot fails, the self-signed certificate (never plain HTTP) |
| Private DNS / an internal CA | `sudo ./install.sh --cert st0r.pem --key st0r.key --ca internal-ca.pem [--domain backup.corp.lan]` | Your certificate; St0r also trusts the CA for its own outbound TLS (`NODE_EXTRA_CA_CERTS`) |
| An explicitly trusted certificate | `sudo ./install.sh --cert st0r.pem --key st0r.key` | A self-signed certificate you name is accepted with a warning; others must verify against the system CAs |
| Your own TLS-terminating proxy | `sudo ./install.sh --behind-proxy --trusted-proxy 10.0.0.5 --public-url https://backup.example.com` | nginx on port 80 admits only the proxy (and this host); only its `X-Forwarded-*` headers are believed |
| A development machine | `sudo ./install.sh --dev-http`, or `npm run dev` in `backend/` | Plain HTTP on `127.0.0.1` only (`ST0R_DEV_HTTP=true`); refused with `NODE_ENV=production` |

### Certificates you provide

`--cert` takes a PEM file with the certificate first and any intermediates after it; `--key` its unencrypted
PEM key. The installer refuses, before changing anything, a certificate that:

- is missing, unreadable or not PEM, or whose key does not match it;
- has expired or is not valid yet;
- does not chain to `--ca` (when given), or to the system CAs (when not, unless it is self-signed);
- does not cover `--domain` when you give one.

A certificate that expires within 30 days is accepted with a warning. The files are copied to
`/etc/ssl/st0r/custom.crt`, `custom.key` (mode 0600) and `ca.pem`.

### Behind a reverse proxy

The proxy must terminate TLS, send `X-Forwarded-Proto: https` and append the client to `X-Forwarded-For`.
List every proxy address or CIDR with `--trusted-proxy` (repeat it or separate with commas); the installer
refuses `--behind-proxy` without one. The same list goes to `ST0R_TRUSTED_PROXIES`, which the backend uses to
find the real client address (rate limits, audit log); a header from any other hop is ignored. Firewall the
plain-HTTP port so only the proxy can reach it as well.

If the proxy talks straight to the backend instead of to nginx, set `ST0R_TRANSPORT=proxy`,
`ST0R_TRUSTED_PROXIES` and `BIND_HOST` (for example `0.0.0.0`) in `backend/.env`. The backend then accepts
connections only from those addresses and loopback, and refuses to start if `BIND_HOST` is public without a
proxy list.

### Certificate expiry and configuration warnings

Twice a day, and on every start, St0r connects to the certificate it is served with (nginx on
`127.0.0.1:443`, or `ST0R_PUBLIC_URL` behind a proxy) and reports, in the service log and as a banner for
administrators:

- **critical**: expired, not yet valid, expiring within 7 days, HTTPS not reachable, plain HTTP still allowed;
- **warning**: expiring within 30 days, a name mismatch, a chain this server does not trust;
- **info** (log only): a self-signed certificate, with its fingerprint.

`GET /api/system-update/transport-security` (administrators; `?refresh=1` re-checks) returns the same report.

### Outbound connections and agents

St0r verifies certificates on every outbound TLS connection. It refuses to start with
`NODE_TLS_REJECT_UNAUTHORIZED=0`; trust an internal CA with `NODE_EXTRA_CA_CERTS` instead. Remote agents and
Proxmox nodes with self-signed certificates are pinned by fingerprint, as before.

Agent install commands use `ST0R_PUBLIC_URL` (or the FQDN from Settings) and are refused when neither is set,
instead of falling back to `http://`. When St0r's certificate is not publicly trusted (self-signed or an
internal CA), the command and the script it downloads pin St0r's public key
(`curl --insecure --pinnedpubkey sha256//…`): curl then accepts exactly that key and nothing else. The pin
comes from the certificate at the time the command is made, so generate a new command after changing the
certificate. Agents that are already registered are not affected.

### Migrating an HTTP installation to HTTPS

Updating to 3.2.152 does not break an installation that served plain HTTP. On the first start after the
update St0r checks whether nginx on this host answers HTTPS on port 443:

- **yes**: it records `ST0R_TRANSPORT=https` in `backend/.env`, and HTTPS is required from then on;
- **no**: it records `ST0R_ALLOW_INSECURE_HTTP=legacy` and keeps working over plain HTTP, but it logs a
  critical warning on every start and shows administrators a banner until it is migrated. A legacy install
  also keeps listening on every interface, as before, so a proxy pointed straight at the backend keeps
  working.

To migrate, pick the row of the table above that fits and re-run the installer on the existing install, for
example:

```bash
sudo ./install.sh --self-signed                                       # no DNS name
sudo ./install.sh --domain backup.example.com                         # Let's Encrypt
sudo ./install.sh --cert st0r.pem --key st0r.key --ca internal-ca.pem  # internal CA
sudo ./install.sh --behind-proxy --trusted-proxy 10.0.0.5 --public-url https://backup.example.com
```

The installer saves the old nginx site as `urbackup-gui.bak-<date>`, writes the new one, checks it with
`nginx -t` (and puts the old one back if that fails), then removes `ST0R_ALLOW_INSECURE_HTTP` and any
`COOKIE_SECURE=false` from `.env` and restarts St0r. Afterwards:

1. Open `https://…` and sign in again (the old plain-HTTP session cookie is not sent over HTTPS and vice versa).
2. Check **the banner is gone**, or `curl -s …/api/system-update/transport-security` as an administrator.
3. Update bookmarks, the FQDN in **Settings**, and any `artifact_base_url` of recovery drills to `https://`.
4. Re-create agent install commands; registered agents keep working.
5. If you run your own nginx site, make sure it sets `proxy_set_header X-Forwarded-Proto $scheme;` on a TLS
   server block: without it every API request is refused with `HTTPS_REQUIRED`.

To stay on plain HTTP deliberately (not recommended), leave `ST0R_ALLOW_INSECURE_HTTP=legacy` in place; the
warning stays.

Do not expose St0r over plain HTTP to an untrusted network — session cookies and the login form travel in
clear text.

### Cross-origin requests (CORS)

The API is locked to St0r's own origin: other websites cannot call it from a signed-in browser. St0r's own
pages work from any address or name. To let another web application call the API, list its origin in
`backend/.env` and restart St0r:

```bash
CORS_ALLOWED_ORIGINS=https://portal.example.com,https://other.example.org
```

`CORS_LOCK=false` (or the switch in **Settings → Security**) turns the lock off entirely; that lets any website
make requests to St0r on behalf of a signed-in user, so avoid it.

---

## Service management

```bash
sudo systemctl status urbackup-gui
sudo systemctl restart urbackup-gui
sudo journalctl -u urbackup-gui -f

sudo nginx -t && sudo systemctl restart nginx
```

---

## Updating

### From the interface

**About → Check for Updates → Update Now.** The panel runs `sudo /usr/local/lib/st0r/start-update` (no
arguments), which starts the root-owned `/usr/local/lib/st0r/auto-update.sh`. The updater downloads the
signed release, verifies it against `/etc/st0r/release-signers` and refuses it if the signature or version
does not match. It then backs up the current installation, copies the new files in and installs dependencies
with `npm ci --ignore-scripts` from the release's lockfile (and the checksum-pinned `sqlite3` binary),
builds — all as the service user — applies the
database migrations from the verified release, refreshes the root-owned updater files and restarts the
service. `.env` and the `downloads` directory are preserved. It restores the backup automatically if a step
fails.

Installs from before 3.2.131 have no launcher yet; their first update from the interface runs
`/opt/urbackup-gui/setup/auto-update.sh` once, which installs it. Re-running `install.sh` does the same.

Since 3.2.132 St0r runs as its own `st0r` account. An update moves an install that still runs as the
user who installed it over to `st0r`, after checking that `st0r` can run its Node.js (and cannot
modify it) and read the backup storage; if a check fails, or the panel does not start as `st0r`, it
stays on the old account and the update log says why. Re-running `install.sh` makes the move too.
Features that need root (UrBackup and OS updates, reboot, deleting backups, cleanup, image export,
the log page) go through `/usr/local/lib/st0r/st0r-helper`; until an update has installed it, they
report that the update should be run once more.

**Node.js.** New installs get Node.js 24. St0r still runs on Node.js 22, which reaches end of life on
2027-04-30. Updates move an install on Node.js 22 up to 24 when the Node.js is the NodeSource package
`install.sh` set up: the updater points the NodeSource apt source at Node.js 24 and installs it with apt,
which checks it against the NodeSource key apt already trusts. If that fails, the apt source is put back
and the update carries on with Node.js 22. Any other Node.js (nvm, a distribution package, a tarball) is
not touched: the update log says so, and you upgrade it yourself, or re-run `install.sh`. An update
refuses to install on a Node.js older than 22. The updater that does this ships in the release after
the one that first carries it, because each update runs the updater installed by the previous release.

### From a checkout

```bash
cd /path/to/St0r
git pull
sudo ./deploy.sh
```

### Deploying only one half

The backend and the frontend can be deployed independently:

```bash
# Backend — needs a service restart
cd backend && npm run build
sudo rsync -a --delete --chown=st0r:st0r dist/ /opt/urbackup-gui/backend/dist/
sudo systemctl restart urbackup-gui

# Frontend — nginx serves the files directly, so no restart
cd frontend && npm run build
sudo rsync -a --delete --chown=st0r:st0r --exclude downloads dist/ /opt/urbackup-gui/frontend/dist/
```

`--exclude downloads` matters: `frontend/dist/downloads/` holds published installers and is not
build output.

### Layout

```
<checkout>/                     Development and source
├── backend/src/                TypeScript source
├── backend/dist/               Compiled output (gitignored)
├── frontend/src/               React source
├── frontend/dist/              Vite build output (gitignored)
└── deploy.sh                   Build, sync, migrate and restart

/opt/urbackup-gui/              Production
├── backend/dist/               Running backend
├── backend/.env                Secrets — preserved across updates
├── frontend/dist/              Static files served by nginx
└── version.json                Version manifest the update checker reads

/usr/local/lib/st0r/            Root-owned updater (auto-update.sh), its launcher (start-update)
                                and the helper for the panel's other root actions (st0r-helper)
/etc/st0r/release-signers       Release key updates are verified against
/etc/sudoers.d/st0r-update      Lets st0r run the launcher and the helper, nothing else
/var/lib/st0r/                  Home of the st0r service account (npm cache)
```

---

`deploy.sh` builds both halves, syncs them into `/opt/urbackup-gui`, applies migrations, deploys
`version.json`, and restarts the service — failing loudly with logs if it does not come back.

---

## Uninstalling

This removes St0r. It does **not** touch UrBackup, its databases, or your backups.

```bash
sudo systemctl disable --now urbackup-gui
sudo rm /etc/systemd/system/urbackup-gui.service
sudo systemctl daemon-reload

sudo rm -f /etc/nginx/sites-enabled/urbackup-gui /etc/nginx/sites-available/urbackup-gui
sudo systemctl restart nginx

sudo rm -rf /opt/urbackup-gui /usr/local/lib/st0r /etc/st0r /etc/sudoers.d/st0r-update
sudo userdel st0r && sudo rm -rf /var/lib/st0r
sudo mysql -u root -e "DROP DATABASE urbackup_gui; DROP USER 'urbackup'@'localhost';"
```

Two things the installer changed that this does not undo — reverse them by hand if you want to:

- Nginx's default site was deleted. Restore it with
  `sudo ln -sf /etc/nginx/sites-available/default /etc/nginx/sites-enabled/default`.
- The service user was added to the `urbackup` group and UrBackup's database files were made
  group-writable.

---

## Backing up St0r's own database

St0r's accounts, customers and replication configuration live in the `urbackup_gui` MariaDB database,
separately from UrBackup's own data. **Server Settings → Database Backup** creates a compressed dump into
`/opt/urbackup-gui/backups/`, and lists, restores or deletes existing ones. These are administrator-only
actions.

This is not a backup of UrBackup's databases or of your backup data. For those, see
[Backing up UrBackup's databases](URBACKUP_DATABASE_BACKUP.md) — worth reading before any maintenance that
touches `/var/urbackup`.

---

## Replication setup

1. **Replication → Targets → Add Target**.
2. Enter the standby server's host, SSH user and credentials. An SSH key is preferable to a password.
3. Set the target root path, and any repository path mappings.
4. **Test Connection** to verify SSH and rsync reachability.
5. **Replication → Settings** to enable replication and choose the trigger mode.
6. **Run Now** on a target starts an immediate run.

SSH credentials are encrypted with AES-256-GCM with `APP_SECRET_KEY` as the key.

Replication copies the backup store to another machine. It does not make backups immutable — a deletion
or corruption on the source replicates to the target. To check that the copy can actually be restored, set
up a [recovery drill](recovery-verification.md) against the target.

---

## Troubleshooting

**Backend will not start**

```bash
sudo journalctl -u urbackup-gui -n 50
sudo ss -lptn 'sport = :3000'
mysql -u urbackup -p urbackup_gui -e "SELECT 1;"
```

A missing or weak `JWT_SECRET` stops the backend deliberately, with that reason in the log.

**File browser lists nothing**

The service user must be able to read UrBackup's storage tree. Confirm it is in the `urbackup` group
(`id "$USER"`) and that every directory above the backup folder is traversable.

**Backups will not start (`start_ok: false`)**

UrBackup rejected the request. The usual cause is internet file or image backups being disabled for that
endpoint — check **Endpoint Settings → Transfer** and **Image Backup**.

**Nginx problems**

```bash
sudo nginx -t
sudo tail -f /var/log/nginx/error.log
```

`Address already in use` or a `default_server` conflict usually means another site already owns port 80 —
see [Running behind an existing web server](#running-behind-an-existing-web-server).
