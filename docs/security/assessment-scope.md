# Proposed scope for an outside assessment

**Status:** no penetration test or audit by an outside party is on record. This is a proposal for one, not a plan with a
date.

## Order of work

| Priority | Subject | Questions |
|---|---|---|
| 1 | Customer separation | Can a read-only account reach names, files, reports, jobs or exports of another customer, by address, id, name or timing? |
| 2 | Paths to backup data | File and folder downloads, image export, restore, deletion: links, special names, races |
| 3 | Root helper and updater | Can the service account gain root? Can an altered release be installed? |
| 4 | Sign-in | Sessions, two-factor, password change, proxy headers, sign-in limits |
| 5 | Stored secrets | Encryption, `.env`, database backups, logs, exports |
| 6 | Agents, replication, Proxmox and Connect | Pinning, registration tokens, commands built from names, replies from a hostile server |
| 7 | Web interface | Scripts in endpoint names, logs and mails; content policy |
| 8 | Windows parts | The installer wrapper and St0r Desktop |
| 9 | Recovery | Do drills show what they say? Can they harm production? |

## Rules

- One named release and commit, on a separate installation with made-up data and two customers.
- Accounts: administrator, two read-only accounts of different customers, one without a customer, one disabled.
- Not included: UrBackup, the operating system, GitHub, anyone's live installation, overload tests.
- The assessor is not involved in developing St0r.

## Result and retest

The report names the assessor, dates, version, method, what was left out and each finding. Findings are reported
privately. Fixes ship in a release, and the assessor tests that release again. A summary is published only with the
assessor's and the maintainer's consent. It applies to the tested version; changes to subjects 1 to 5 call for a new
test.
