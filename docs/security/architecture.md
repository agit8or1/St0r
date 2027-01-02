# How St0r is built, and what an attacker could do

This describes a standard installation made by `install.sh`. Your own changes may differ.

## Parts and boundaries

```text
Browser ──HTTPS──> nginx ──loopback──> St0r backend (account st0r) ──loopback──> UrBackup server
                                          │    │   │
                                          │    │   └── MariaDB: St0r's accounts, settings, audit log
                                          │    └────── helper and updater (root, fixed actions)
                                          └── optional: standby server (SSH), agents (TLS), Proxmox (HTTPS)
Endpoints ──UrBackup's own protocol──> UrBackup server ──> backup storage
```

- **Browser to St0r.** Every API request is checked on the server: session, account, role and, for read-only
  accounts, the customer of the endpoint. Hidden buttons are not the control.
- **St0r to UrBackup.** St0r has full control of UrBackup. UrBackup does not know St0r's accounts or customers.
- **St0r to root.** The service account may start one updater and one helper. The helper accepts a fixed list of
  actions and checks their values itself.
- **Endpoints to UrBackup.** This traffic does not pass through St0r. Its encryption and keys are UrBackup's.

## Who can do what

| Action | Administrator | Read-only, assigned | Read-only, not assigned | Disabled account |
|---|---|---|---|---|
| See endpoints and backups | All | Own customers | None | No access |
| Browse and download files and folders, export images | All | Own customers | None | No access |
| Restore files | Yes | No | No | No access |
| Delete backups, change retention, remove endpoints | Yes | No | No | No access |
| Reports and drill results | All | Own customers | None | No access |
| Drills, replication, users, settings, audit log, Security Center | Yes | No | No | No access |

A changed assignment applies within 15 seconds, a disabled account within 10. `backend/tests/role-matrix.test.mjs`
tests this table with two unrelated customers.

**St0r Desktop** on an endpoint has no account. Its installer leaves a token on that computer that reads one list: when
this endpoint was backed up, what kind, how large and with what result, with the endpoint's name and the backups' ids. No files, file names, logs or other endpoints.
To restore files the app does not use St0r: it asks the UrBackup client, with the signed-in Windows account's own access, which
UrBackup's server checks. Pages it opens in St0r need a St0r account.
Anyone who can sign in to the computer can read it. It ends when the endpoint is removed, renamed or gets a new key.
`backend/tests/endpoint-history.test.mjs` tests it.

Endpoints are matched by name. An archived or removed endpoint stays out of reach of accounts that are not assigned
to it.

## What an attacker could do

| Who is compromised | Could read | Could change or delete |
|---|---|---|
| **A read-only account** | Backups, reports and installers of its customers. An installer holds that endpoint's UrBackup key, and with St0r Desktop the token for its history | Its own password and two-factor setting |
| **An administrator account** | Every backup, the audit log, St0r's settings | All settings and accounts. Delete backups, change retention, remove endpoints, restore old files over new ones on online endpoints, turn off replication. Its actions are in the audit log |
| **The service account `st0r`** | Every backup, UrBackup's databases, St0r's database and `.env`, and with it the stored SSH and Proxmox credentials | St0r's program files, database and audit log. UrBackup's databases, and through UrBackup or the helper, the backups. Use the stored credentials on the standby server. Not root by itself |
| **Root on the server, or the server itself** | Everything above, and data of new backups | Everything on the server, including all backups and logs. Commands to online endpoints through UrBackup |
| **The standby server** | The copied backups | The copy. Not St0r's server: the connection goes one way, from St0r |
| **The database only** | Password hashes, two-factor secrets, alert channel passwords, audit log; encrypted SSH and Proxmox credentials | St0r's accounts and settings: enough to create an administrator |

So one compromised backup server can destroy the backups and, through stored credentials, the copy on the standby
server, unless that server prevents it. St0r has no setting that changes this. What does:

- snapshots or object lock on the standby storage, managed with an account the backup server does not have;
- an SSH account on the standby server that can write the copy and nothing else;
- a copy that is offline.

St0r cannot see such protection, and it has not been tested with St0r. The Security Center therefore asks you
to check it yourself.

## Data and encryption

| Data | In transit | At rest |
|---|---|---|
| Browser traffic | HTTPS | Not stored |
| Backups on the server | UrBackup's own protocol | Not encrypted by St0r. Use disk encryption |
| Copy on the standby server | SSH | Not encrypted by St0r. Use disk encryption there |
| Passwords of St0r accounts | HTTPS | bcrypt hashes |
| Two-factor secrets | HTTPS | Readable in the database |
| Replication SSH keys and passwords, Proxmox tokens | SSH or HTTPS to their server | AES-256-GCM in the database |
| Passwords and addresses of replication alert channels | Depends on the channel | Readable in the database |
| Pushover keys, database password, signing secret for sessions | | Readable in `.env`, mode 640 |
| Mail password for alerts | Depends on the mail server | In UrBackup's settings database |
| St0r's database backups | | Readable files. They contain password hashes and two-factor secrets |

**Keys.** `APP_SECRET_KEY` in `.env` is the encryption key itself. It never enters the database or its backups. If it
is lost, the stored credentials cannot be read and must be entered again. There is no key rotation: to change the
key, enter each stored credential again. `JWT_SECRET` signs sessions; changing it signs everyone out.

## Deletion safeguards

- Only administrators can delete a backup, change retention or remove an endpoint, and each is recorded.
- The helper deletes only folders at least two levels inside UrBackup's storage, as the `urbackup` account.
- St0r refuses retention settings whose minimum is above their maximum.
- Not present: a second approval, a waiting period, or a way to get back a deleted backup.

## Audit log

Entries are kept in the database until someone removes them there; St0r does not. The service journal has a second
copy, kept as long as the server's journal settings say. Someone who controls the server can alter both, so forward
the journal if that matters to you.
