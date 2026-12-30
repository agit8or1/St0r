# Security and transparency

St0r manages UrBackup, so it can reach every backup UrBackup holds. This page says in short what is protected, what
is not, and what you need to set up. The other pages have the details.

## In short

| Question | Answer |
|---|---|
| What is protected? | Access to backups and settings through St0r: sign-in, administrator and read-only accounts, HTTPS, an audit log and signed updates. |
| From whom? | People without an account, read-only accounts of other customers, and altered updates. |
| Who keeps full power? | St0r administrators, root on the server, and anyone who controls St0r's service account. Each can have backups deleted. |
| What is on by default? | HTTPS, read-only limits, customer separation, sign-in limits, the audit log and signature checks. |
| What do you have to set up? | Two-factor sign-in, a trusted certificate, a firewall, a second copy of the backups, protection of that copy against deletion, and recovery drills. |
| What stays exposed? | Backups are only as safe as the server they are on. St0r does not encrypt them and does not make them immutable. |
| How do I check? | In St0r under **Security Center** (not in a published release yet), and with the [hardening checklist](hardening.md#checklist). |

## Pages

- [How St0r is built, and what an attacker could do](architecture.md)
- [Hardening, with how to check and undo each step](hardening.md)
- [Test your recovery safely](recovery-drill.md)
- [What St0r connects to](outbound.md)
- [Release and test evidence](evidence.md)
- [Each security statement and its evidence](claims.md)
- [Statements corrected in December 2026](claim-review-2026-12-29.md)
- [Verify a release](release-verification.md)
- [How AI is used in development](ai-development.md)
- [Proposed scope for an outside assessment](assessment-scope.md)
- [Report a vulnerability, supported versions and advisories](../../SECURITY.md)

The website [mspzero.com/security](https://mspzero.com/security) covers all MSP Zero products. Nothing there is needed
to use these pages.

## Who is responsible for what

| Area | St0r | You |
|---|---|---|
| Accounts | Passwords, roles, sessions, optional two-factor | Who gets an account, turning on two-factor, removing old accounts |
| Network | HTTPS setup through nginx; its own ports listen on the local address | Firewall, trusted certificate, VPN if you want one |
| Backups | Showing their state, starting and restoring them | What is backed up, UrBackup's own encryption settings, storage |
| Second copy | Sending it to a standby server | The standby server, its accounts, snapshots or object lock |
| Server | Its own updates, signed; optional UrBackup updates | Operating system, database, disk encryption, physical access |
| Records | Writing the audit log | Forwarding, retention and review |
