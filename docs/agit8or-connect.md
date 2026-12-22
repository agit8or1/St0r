# Agit8or Connect (preview)

St0r can connect to ClientSt0r installations over [Agit8or Connect](https://github.com/agit8or1/agit8or-connect),
the protocol the Agit8or applications use to talk to each other. ClientSt0r is the hub; St0r is a spoke and stays
authoritative for backup data. St0r connects only to ClientSt0r, never directly to other applications.

**Status:** the connection layer works and is tested against upstream's independent reference peer. There is
no page for it yet (it is driven through the admin API below), customer sync and backup alerts are not built,
and ClientSt0r does not implement Connect yet. The protocol is a draft that has not been independently reviewed.
Roadmap items: INTG-5, INTG-6, INTG-7, INTG-4.

## Turning it on

Connect is **off** by default. While it is off, St0r answers 404 on every Connect path and nothing else changes.

1. St0r must be reachable over HTTPS at its public URL (`PUBLIC_URL`, see [installation.md](installation.md)).
   Connect refuses plain HTTP.
2. `APP_SECRET_KEY` must be set in `backend/.env`; Connect derives the key that encrypts its signing keys from it.
   Changing `APP_SECRET_KEY` makes every existing connection unusable (revoke them first, pair again afterwards).
3. Add `AGIT8OR_CONNECT_ENABLED=true` to `backend/.env` and restart St0r. `GET /api/connect/status` reports
   whether it is on and, if not, why.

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
| `POST /kill-switch` | `{engaged: true}` stops all Connect traffic and suspends every connection; release ✱ resumes nothing |
| `GET /audit`, `GET /audit/verify` | The audit log and its hash-chain check |

## Data stored

Migration `013_agit8or_connect.sql` adds `connect_*` tables to St0r's own database: installation identity,
connections, encrypted signing keys, the hub's public keys, customer grants, approved addresses, invitation codes
(as an HMAC only), replay and rate-limit state, received event IDs (no bodies), the audit log and the sync
bookkeeping from the upstream kit. UrBackup's databases are not touched. Revoking a connection wipes its private
keys and keeps its audit history; St0r customers are never deleted by Connect.

## Testing

- `backend/tests/connect-kit.test.mjs`: the vendored kit, the off switch.
- `backend/tests/connect-admin.test.mjs`: administrators only, re-authentication, no secrets in responses.
- `backend/tests/connect-interop.test.mjs`: St0r on real MariaDB and HTTPS against upstream's Python reference
  peer playing two ClientSt0r hubs (both pairing directions, tokens, events, rotation, kill switch, revocation,
  wrong codes, replay). Needs a checkout of agit8or-connect at the pinned commit in `AGIT8OR_CONNECT_UPSTREAM`
  (and `AGIT8OR_CONNECT_PYTHON` if `python3` lacks `cryptography` and `PyJWT`); without one it skips.
- `.github/workflows/connect-sdk.yml`: regenerates the kit from upstream, runs upstream's SDK tests and
  conformance suite, then the three tests above with the reference hub (where the interop test cannot skip).

All tests use synthetic data on 127.0.0.1.
