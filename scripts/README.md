# Scripts

| Script | What it does |
|---|---|
| [`dev-status.mjs`](dev-status.mjs) | Generates `ROADMAP.md`, `docs/dev-status.json`, the light and dark status images and the README block from [`docs/roadmap.json`](../docs/roadmap.json). `--check` fails on stale files or an invalid roadmap; `--reconcile BASE HEAD` checks that product commits reconciled the roadmap. Rules: [AGENTS.md](../AGENTS.md). Tests: [`dev-status.test.mjs`](dev-status.test.mjs). |
| [`trust.mjs`](trust.mjs) | Generates `security/trust-v1.json` and the evidence, outbound and statement pages in [`docs/security`](../docs/security/README.md) from `security/trust-inputs.json`. `--check` fails on stale files, reviewed code that changed, unlisted outside addresses and broken links; `--live FILE` adds GitHub's current public results. Tests: [`trust.test.mjs`](trust.test.mjs). |
| [`sign-release.sh`](sign-release.sh) | Builds the release tarball from a tag with `git archive`, signs it and attaches it to the GitHub release, with bills of materials and signed checksums. Installs and updates refuse unsigned releases. |
| [`backup-urbackup-database.sh`](backup-urbackup-database.sh) | Stops UrBackup, archives its SQLite databases to `/root/urbackup-db-backups/urbackup-db-backup-<timestamp>.tar.gz`, and starts it again (run as root). See [docs/URBACKUP_DATABASE_BACKUP.md](../docs/URBACKUP_DATABASE_BACKUP.md). |
| [`demo/`](demo/README.md) | Builds the fictional demo data and captures the screenshots and walkthrough video. |

## backup-urbackup-database.sh

```bash
sudo ./backup-urbackup-database.sh
```

UrBackup is stopped while the databases are copied, so run it outside backup windows, and before any maintenance on
the UrBackup server.
