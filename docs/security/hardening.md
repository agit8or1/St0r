# Hardening St0r

Work from top to bottom. Do one step at a time and check it before the next. Have a second way into the server (its
console) before you change the firewall, SSH or certificates.

## Checklist

- [ ] [The first password is changed and its file is gone](#first-password)
- [ ] [Every administrator uses two-factor sign-in](#two-factor-sign-in)
- [ ] [Old accounts are gone and few people are administrators](#accounts)
- [ ] [The certificate is trusted](#certificate)
- [ ] [Only the needed ports are reachable](#firewall)
- [ ] [UrBackup's own page is not reachable from the network](#urbackups-own-page)
- [ ] [`.env` is private and its keys are stored elsewhere too](#keys)
- [ ] [St0r's database is backed up and the files are private](#st0rs-database)
- [ ] [There is a second copy that this server cannot delete](#second-copy)
- [ ] [A recovery was tested in the last three months](recovery-drill.md)
- [ ] [Alerts reach a person and the log leaves the server](#alerts-and-log)
- [ ] St0r, UrBackup and the operating system are up to date

## First password

- **Do:** sign in as `admin`, change the password, then delete `initial-admin-password.txt` in St0r's folder.
- **Check:** the old password is refused.
- **Undo:** not needed.

## Two-factor sign-in

- **Do:** each person opens **Profile → Enable 2FA**, scans the code and confirms with one code.
- **Check:** sign out and in again; St0r asks for a code.
- **Undo:** **Profile → Disable 2FA** with a current code.

### Lost authenticator

St0r has no page for this. Someone with root on the server can turn two-factor off for one account. Back up the
database first (**Dashboard → server settings → Configuration Backup**), then run this with the right name:

```bash
sudo mysql urbackup_gui -e "UPDATE app_users SET totp_enabled = 0, totp_secret = NULL WHERE username = 'NAME'"
```

The person signs in with the password and enables two-factor again. Make sure who is asking before you do this.

## Accounts

- **Do:** under **Users**, remove accounts nobody uses. Give people read-only accounts unless they must restore or
  change something, and assign each to its customer.
- **Check:** sign in as a read-only account; only its customer's endpoints are listed.
- **Undo:** create the account or assignment again.

## Certificate

- **Do:** `sudo ./install.sh --domain your.domain`, or `--cert`, `--key` and `--ca` for your own certificate. See
  [HTTPS and transport security](../installation.md#https-and-transport-security).
- **Check:** the browser shows no warning, and administrators see no HTTPS notice in St0r.
- **Undo:** the installer keeps the earlier nginx site as a `.bak` file; copy it back and reload nginx.

## Firewall

- **Do:** allow 443 (and 80 for the redirect and Let's Encrypt), 55415 only if endpoints connect over the internet,
  UrBackup's local ports only from your own network, and SSH only from where you manage the server.
- **Check:** from another machine, 55414, 3306 and St0r's own port do not answer.
- **Undo:** remove the rule from the console. Keep that console session open while you test.

## UrBackup's own page

UrBackup has its own web page on port 55414. It does not use St0r's accounts, and it may have no password.

- **Do:** block port 55414 from the network. St0r reaches it on the server itself.
- **Check:** `http://SERVER:55414` does not open from another machine, and St0r still lists the endpoints.
- **Undo:** remove the firewall rule.

## Keys

- **Do:** check that `/opt/urbackup-gui/backend/.env` belongs to `st0r` with mode 640. Store a copy of it in a password
  manager, apart from the database backups.
- **Check:** `stat -c '%U %a' /opt/urbackup-gui/backend/.env`
- **Undo:** not needed.

## St0r's database

- **Do:** **Dashboard → server settings → Configuration Backup**, then download a copy to another place. Delete old
  files. St0r keeps the files in this folder private since 3.2.171; copies you moved elsewhere are yours to protect,
  for example with `chmod 600`. This covers St0r's settings only; see
  [backing up UrBackup's databases](../URBACKUP_DATABASE_BACKUP.md) for the other part.
- **Check:** `ls -l /opt/urbackup-gui/backups` shows `-rw-------`.
- **Undo:** not needed.

## Second copy

- **Do:** set up [replication](../installation.md#replication-setup) with an SSH account on the standby server that can
  only write the copy. On that server, take snapshots with an account the backup server does not have.
- **Check:** from the backup server, try to delete a snapshot with the replication account. It must fail. Do this
  with a test snapshot.
- **Undo:** turn off replication; the copy stays.

Replication alone is not enough: a deletion on the backup server is copied too.

## Alerts and log

- **Do:** **Settings → Email & Alerts**: set the mail server, turn on the rules and send a test. Forward the service
  journal (`urbackup-gui`) to another machine.
- **Check:** the test mail arrives, and a sign-in shows up on the other machine.
- **Undo:** turn off the rule or the forwarding.

## If you think St0r was broken into

1. Disconnect the server from the network. Do not switch it off if you want to examine it.
2. Protect the second copy first: change the standby server's credentials from another machine.
3. Look at the audit log and the forwarded journal.
4. Set up a new server from a [verified release](release-verification.md). Do not carry over the old program files.
5. Change every credential St0r held: accounts, `.env`, SSH keys, Proxmox tokens, mail and Pushover.
6. Check backups before you restore from them, starting with ones made before the incident.
