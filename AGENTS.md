# Working on St0r

Rules for everyone who changes this repository: maintainers, contributors and coding agents (Claude Code reads
this file through [CLAUDE.md](CLAUDE.md)). They apply to every session and every kind of change: features, bug
fixes, security fixes, dependency updates and releases.

St0r is a web interface for UrBackup Server: an Express 5 + TypeScript backend (`backend/`), a React + Vite
frontend (`frontend/`), an optional remote agent (`agent/`), MariaDB migrations (`database/migrations/`) and
the installer and updater (`install.sh`, `setup/`). UrBackup stays the backup engine; St0r reads its databases
and API and changes its settings only where the user asks.

## Mandatory: roadmap and development status

[`docs/roadmap.json`](docs/roadmap.json) is the authoritative roadmap. [`ROADMAP.md`](ROADMAP.md),
`docs/dev-status.json`, `docs/dev-status.svg`, `docs/dev-status-dark.svg` and the *Development status* block in
`README.md` are generated from it by `scripts/dev-status.mjs` and are never edited by hand.

**No development task is complete until the roadmap and the development status are reconciled and the CI
checks pass.** Before every push:

1. **Reconcile the change against the roadmap.** For each change, find the roadmap items it affects.
   - Add newly found features, deficiencies, limitations and outstanding work as new items. Give each new item
     the next free id in its category (`SEC-11`, `EP-10` …); ids are never reused or renumbered.
   - Update an item's `status`, `evidence` and `notes` whenever its implementation or verification changes.
2. **Never inflate completion.**
   - `complete` means implemented **and** verified. A `requires: "test"` item needs an automated test in this
     repository that CI runs and that exercises the behaviour. A `requires: "production"` item (anything that
     depends on UrBackup, an endpoint, an SSH standby, a hypervisor or a mail server) needs a dated observation
     on a real installation. Tests against fakes leave it at `awaiting_verification`.
   - A closed issue, a merged PR, a passing build or a screenshot from demo data is not evidence.
   - Keep successful backups, successful replication, verified recovery and immutable backups as separate facts
     (the `capabilities` section). Never describe one as implying another, and never describe planned work as
     if it exists, in the roadmap, the README, release notes or the UI.
3. **Never remove items to move the percentage.** Completed items stay in the roadmap. Work that is dropped or
   out of scope becomes `deferred` with a note and stays counted. An item that leaves `complete` (a regression,
   or evidence that turned out to be wrong) gets a `history` entry: `{date, from, to, reason}`. CI refuses
   deleted items and unexplained downgrades.
4. **Regenerate** with `node scripts/dev-status.mjs`, and bump `updated` in `docs/roadmap.json` when statuses
   or evidence change.
5. **Commit the generated files in the same commit** as the development change they describe.
6. **Name the roadmap items in the commit.** A commit that changes product code (`backend/src`,
   `frontend/src`, `agent/src`, `database/`, `setup/`, `install.sh` or a `package.json`) and does not touch
   `docs/roadmap.json` must end its message with a trailer naming the items, for example
   `Roadmap: EP-6, SEC-9`, or `Roadmap: none - <reason>` when it has no roadmap effect (a pure refactor).
7. **Check locally before pushing**: `node scripts/dev-status.mjs --check` and
   `node --test scripts/dev-status.test.mjs`.

CI enforces this independently on every push to every branch and on pull requests
(`.github/workflows/dev-status.yml`; the same tests also run in the required *Build and test* check). It fails
when the roadmap is invalid, a generated file is stale, a pushed commit is not reconciled, an item disappeared
or a Complete item was downgraded without a reason, and reports each failure in the job summary. The workflow
is read-only: it never commits, so it cannot bypass branch protection or loop.

## Other repository rules

- **`main` is protected.** No force pushes or history rewrites. Pull requests need a green *Build and test*.
- **Tests** are `node:test` files in `backend/tests`, `agent/tests`, `frontend/tests` and `scripts`; CI runs
  all of them. Add a test with every fix that can have one.
- **Releases**: bump `VERSION` **and** `version.json` together (the updater reads `version.json`), add a
  `CHANGELOG.md` entry, tag, create the GitHub release, then sign it with `scripts/sign-release.sh vX.Y.Z`.
  Unsigned releases are refused by installs and updates. Reconcile the roadmap for everything in the release.
- **Security issues** go through private advisories ([SECURITY.md](SECURITY.md)), never public issues.
- **Public files** (roadmap, docs, screenshots) carry no IP addresses, internal host names, credentials or
  personal contact details. The roadmap validator rejects the common forms.
- **Express 5 route syntax**: wildcards are `/{*splat}` and optional parameters `{/:param}`; the old `*` and
  `:param?` forms crash at startup.

## Commands

| Task | Command |
|---|---|
| Build | `(cd backend && npm ci && npm run build)`, the same for `frontend` and `agent` |
| Lint | `(cd backend && npm run lint)`, `(cd frontend && npm run lint)` |
| Backend tests | `cd backend && node --experimental-test-module-mocks tests/<name>.test.mjs` |
| Regenerate development status | `node scripts/dev-status.mjs` |
| Check development status | `node scripts/dev-status.mjs --check` |
| Reconcile a commit range | `node scripts/dev-status.mjs --reconcile origin/main HEAD` |
| Deploy a checkout to this host | `sudo ./deploy.sh` ([docs/installation.md](docs/installation.md#from-a-checkout)) |
