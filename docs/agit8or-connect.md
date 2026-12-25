# Agit8or Connect (preview)

St0r can connect to ClientSt0r installations over [Agit8or Connect](https://github.com/agit8or1/agit8or-connect),
the protocol the Agit8or applications use to talk to each other. ClientSt0r is the hub; St0r is a spoke and stays
authoritative for backup data. St0r connects only to ClientSt0r, never directly to other applications.

**Status:** the connection layer, the customer directory and backup status work and are tested against
upstream's independent reference peer. They are managed under **Settings → Integrations** (Connected
Applications). ClientSt0r has a hub implementation, but real product-to-product staging remains unverified.
The protocol is a draft that has not been independently reviewed.
Roadmap items: INTG-5, INTG-6, INTG-7, INTG-4.

## Turning it on

Connect is **off** by default. While it is off, St0r answers 404 on every Connect path and nothing else changes.

1. St0r must be reachable over HTTPS at its public URL (`PUBLIC_URL`, see [installation.md](installation.md)).
   Connect refuses plain HTTP.
2. `APP_SECRET_KEY` must be set in `backend/.env`; Connect derives the key that encrypts its signing keys from it.
   Changing `APP_SECRET_KEY` makes every existing connection unusable (revoke them first, pair again afterwards).
3. Required before Connect can start: `AGIT8OR_CONNECT_ALLOWED_SOURCES`, a comma-separated list of explicit
   approved hub egress IP addresses or CIDR blocks. Every peer-facing route, including discovery, health and
   pairing, refuses other addresses with `403 source_not_authorised` before authentication or body processing.
   Empty, malformed or overly broad rules (IPv4 shorter than /16 or IPv6 shorter than /32) keep Connect off.
   Behind a reverse proxy set `ST0R_TRUSTED_PROXIES` correctly. Existing enabled installations must designate
   their approved hub egress addresses before this host change is deployed. This is an installation-level rule;
   the separate per-connection source-policy layer and reviewed temporary pairing rules remain outstanding.
4. Only after reviewing the allowlist, add `AGIT8OR_CONNECT_ENABLED=true` to `backend/.env` and restart St0r.
   `GET /api/connect/status` reports whether it is on and, if not, why.

**Existing installations:** the updater does not rewrite the nginx site. New installs get these two locations
automatically; an existing install adds them by hand, inside the `server` block before the `location /` block,
then runs `sudo nginx -t && sudo systemctl reload nginx`:

```nginx
location = /.well-known/agit8or-connect {
    proxy_pass http://localhost:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
location ^~ /connect/v1/ {
    proxy_pass http://localhost:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 1m;
    proxy_read_timeout 60s;
}
```

Use the backend port of your installation in `proxy_pass`.

## Pairing

Every connection is approved by an administrator on **both** sides, and both administrators compare the same
eight-digit verification code (SAS) before approving. Nothing is active until both have approved.

- **ClientSt0r starts:** a St0r administrator creates an invitation code (valid 10 minutes, single use) and gives
  it to the ClientSt0r administrator, who enters it there. St0r shows the request with its verification code; the
  St0r administrator chooses the permissions and which St0r customers the hub may name, then approves.
- **St0r starts:** the ClientSt0r administrator creates an invitation code; the St0r administrator enters it with
  the hub's address, checks the verification code against ClientSt0r's screen, waits for ClientSt0r's approval and
  then accepts.

Five wrong invitation codes burn every open invitation. St0r only connects to the address the administrator
approved (resolved and checked before every request), with certificate verification.

## What a connection may do

- Permissions are limited to what the upstream catalog defines for St0r: `connection:read`, `events:publish` and
  (once customer sync exists) `customers:discover`. St0r never grants a scope the hub did not ask for.
- A hub sees only the St0r customers an administrator granted it, under per-connection IDs. Granting is never
  automatic. Two ClientSt0r installations using the same tenant IDs are kept apart.
- **Inbound events never authorize** backup deletion, restoration or initiation, retention, storage or policy
  changes, or account access. Nothing is synchronised that holds credentials, encryption passwords, private keys,
  API secrets, backup contents or file paths.

## Customer directory (customer-directory/1)

Customer IDs and display names can be exchanged in both directions, always reviewed by an administrator. Only
IDs and names travel: no contacts, addresses, notes, users or backup data (those need upstream contracts that do
not exist yet, roadmap INTG-7).

- **Offering St0r customers to ClientSt0r:** on each connection an administrator selects which customers the
  hub may list (none by default, at most 500 per selection). The hub must also have been granted
  `customers:discover`. The list is read fresh on every request, so a deselected or deleted customer disappears
  at once. ClientSt0r imports them under St0r's IDs (`st0r-customer-<id>`).
- **Importing from ClientSt0r:** *Sync Now* (`POST …/directory/preview`) reads the companies the ClientSt0r
  administrator shared on this connection and shows, for each: its ID and name, the linked St0r customer, and
  one of *new*, *unchanged*, *rename*, *conflict* or *kept_local*. For a new row the administrator chooses
  **create** (a new St0r customer), **link** (to an existing customer they pick) or **skip**. St0r never links
  by name: customers with the same name are only listed as suggestions.
- **Renames and conflicts:** a linked customer whose name changed only at ClientSt0r is offered as a *rename*.
  If it changed on both sides since the last sync it is a *conflict*, resolved with **use_remote** (take
  ClientSt0r's name) or **keep_local** (keep St0r's; later renames of that customer are then shown as
  *kept_local* until someone chooses use_remote). ClientSt0r is the name authority by default.
- Each decision carries the digest of the preview it was made on. Applying fetches the directory again, locks
  the connection and links, and refuses (as *stale*) any decision whose row changed in the meantime; the others
  still apply. Customer, link and audit entry are written in one transaction.
- **Schedule:** St0r previews each connection once a day and records the counts (no names). Applying stays
  manual, except that an administrator can turn on automatic renames for one connection
  (`PUT …/directory/auto-rename`), which then applies plain renames only.
- Importing never grants anyone access to a customer, never starts a backup and never changes a policy.
  Nothing is deleted: a company ClientSt0r stops sharing is counted as *no longer offered*, and unlinking keeps
  the St0r customer.

## Backup status (st0r-clientst0r/1)

What the upstream catalog (0.4.0) lets St0r send, and nothing more:

- **Backup health** (`st0r.backup.health`) per backup client: *current*, *overdue*, *failed* or *unknown*, sent
  when it changes and once a day as a full re-send. St0r checks every 5 minutes.
- **Backup alerts** (`alert.raised`, `alert.updated`, `alert.resolved`) for *backup_failed* and *backup_stale*.
  Each episode is one incident with a stable ID, so ClientSt0r can keep one ticket per problem; repeated checks
  never raise it again. What counts as failed or stale is what the **Alerts** page's rules say (including their
  thresholds and whether they are on).
- **Ticket status** (`clientst0r.ticket.status`) from ClientSt0r is recorded on the incident it names. It never
  changes anything else: a closed ticket does not mark a backup healthy; only St0r's own next check resolves an
  incident.

Only backup clients of the UrBackup server St0r manages, that are assigned to a customer mapped on the connection,
are reported. A paused (disabled) client is not reported. Each client is identified by the backup server and
UrBackup's numeric client ID (`st0r:<server>:<client>`), never by its name, so renaming it changes nothing; names,
paths, sizes and credentials are never sent. Nothing is sent or accepted until an administrator approves the
event types for that connection (`PUT …/routes`). If UrBackup cannot be read, St0r sends nothing rather than
assuming anything recovered.

Events wait in a queue written together with the change that caused them. Delivery is retried with exponential
backoff and jitter (30 seconds up to an hour, 10 attempts), in order per connection; events the hub refuses, or
that are no longer approved when their turn comes, go to a failed list that **Retry Failed** requeues. A paused
connection keeps its queue. Above 10,000 waiting events on one connection, health snapshots wait; alerts do not.

Not available yet, because the catalog has no contract for them: backup inventory, sizes, storage, recovery
points, restore results and links into ClientSt0r.

## The Connected Applications page

**Settings → Integrations** (administrators only; `/settings/integrations`). When Connect is off the page says
so, with the reason if it failed to start. When it is on:

- **This installation**: SDK and catalog versions, the features St0r offers, the kill switch and a check of the
  audit log's hash chain.
- **Add a connection**: *Invite* creates a one-time code to enter in ClientSt0r; *Quick Connect* starts pairing
  with a code from ClientSt0r. Quick Connect first resolves the address and lists what it resolved to; St0r only
  ever contacts the addresses you tick, and never ones that are always refused (loopback, link-local and the like).
- **Connections**: each with its state. Selecting one shows what each side may do, the features both sides
  support, the last success and error, and the actions **Test**, **Sync now**, **Pause**, **Resume**, **Rotate
  keys**, **Disconnect** and **Revoke** (the last two ask on the page first).
- **Approve this connection**: the security code (compare it with ClientSt0r's; *Approve* stays disabled until
  you confirm it matches), what the other side may do, what St0r asks for, and the customer mapping.
- **Customer mapping**, **Customer directory** (preview, a decision per company, the customers ClientSt0r may
  read, automatic renames) and **Backup status** (event types, queue, failed events with **Retry failed**,
  incidents with their ticket status).

Approvals, mapping and directory decisions, event types and releasing the kill switch ask for your password (and
2FA code) when you have not confirmed it in the last 5 minutes.

## Kill switch from the shell

For when the web interface is unavailable or not trusted, run as the service user on the server:

```sh
cd /opt/urbackup-gui/backend
sudo -u st0r node dist/connect/cli.js kill-switch status   # or: on | off
```

`on` pauses every active connection at once; `off` resumes nothing (resume each connection on the page). Both
are recorded in the Connect audit log as done by `cli`.

## Admin API

All routes are under `/api/connect`, for administrators only. Routes marked ✱ need a re-authentication in the
last 5 minutes: `POST /reauth` with `{password, totpToken?}` (the 2FA code when 2FA is on).

| Route | Purpose |
|---|---|
| `GET /status` | On or off, and why |
| `POST /reauth` | Confirm the password (and 2FA code) |
| `GET /connections`, `GET /connections/:id` | Connections, grants, key states, event counts (never key material) |
| `POST /destination-preview` | Resolve and classify a hub address before approving it |
| `POST /invitations` ✱ | Create an invitation code |
| `POST /connections` ✱ | Pair with a hub's invitation code |
| `POST /connections/:id/poll` | Check a pending pairing |
| `POST /connections/:id/approve` ✱, `/reject` | Answer a hub's request |
| `POST /connections/:id/accept` ✱ | Accept after the hub approved |
| `PUT /connections/:id/grants` ✱ | Change which customers the hub may name |
| `POST /connections/:id/test` | Discovery, authentication, permissions, customer mapping, event delivery |
| `POST /connections/:id/pause`, `/resume` ✱ | Suspend and resume (old tokens stop working) |
| `POST /connections/:id/rotate` | New signing key; the old one is kept 24 hours, then wiped |
| `POST /connections/:id/disconnect`, `/revoke` | End the connection (disconnect tells the hub) |
| `GET /connections/:id/directory` | Directory status, export selection, links |
| `POST /connections/:id/directory/preview` | Sync Now: fetch and preview the hub's shared companies |
| `POST /connections/:id/directory/apply` ✱ | `{decisions: [{review, action, customer_id?}]}`, up to 500 |
| `PUT /connections/:id/directory/export` ✱ | `{customer_ids: [...]}`: the customers this hub may list |
| `PUT /connections/:id/directory/auto-rename` ✱ | `{enabled}`: apply plain renames from the daily preview |
| `DELETE /connections/:id/directory/links/:customerId` ✱ | Remove a link (the customer stays) |
| `GET /connections/:id/status` | Approved event types, queue counts, failed events, incidents, reported clients |
| `GET /connections/:id/routes`, `PUT …/routes` ✱ | Event types this connection may send (`out`) and receive (`in`) |
| `POST /connections/:id/outbox/retry` | Retry Failed: requeue the failed events |
| `POST /connections/:id/sync` | Sync Now: one health check, one delivery pass and a directory preview |
| `POST /kill-switch` | `{engaged: true}` stops all Connect traffic and suspends every connection; release ✱ resumes nothing |
| `GET /audit`, `GET /audit/verify` | The audit log and its hash-chain check |

## Data stored

Migration `013_agit8or_connect.sql` adds `connect_*` tables to St0r's own database: installation identity,
connections, encrypted signing keys, the hub's public keys, customer grants, approved addresses, invitation codes
(as an HMAC only), replay and rate-limit state, received event IDs (no bodies), the audit log and the sync
bookkeeping from the upstream kit. Migration `014_connect_customer_directory.sql` adds the export selections,
customer links and the latest directory counts; `015_connect_backup_status.sql` adds approved event types, reported
clients, incidents and the event queue. UrBackup's databases are not touched. Revoking a connection wipes its private
keys and keeps its audit history; St0r customers are never deleted by Connect.

## Testing

- `backend/tests/connect-kit.test.mjs`: the vendored kit, the off switch.
- `backend/tests/connect-admin.test.mjs`: administrators only, re-authentication, no secrets in responses.
- `backend/tests/connect-interop.test.mjs`: St0r on real MariaDB and HTTPS against upstream's Python reference
  peer playing two ClientSt0r hubs (both pairing directions, tokens, events, rotation, kill switch, revocation,
  wrong codes, replay, the customer directory in both directions, backup status and ticket status, the queue). Needs a checkout of agit8or-connect at the pinned commit in `AGIT8OR_CONNECT_UPSTREAM`
  (and `AGIT8OR_CONNECT_PYTHON` if `python3` lacks `cryptography` and `PyJWT`); without one it skips.
- `.github/workflows/connect-sdk.yml`: regenerates the kit from upstream, runs upstream's SDK tests and
  conformance suite, then the three tests above with the reference hub (where the interop test cannot skip).

All tests use synthetic data on 127.0.0.1.
