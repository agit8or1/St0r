# Working on St0r

Rules for everyone who changes this repository: maintainers, contributors and coding agents (Claude Code reads
this file through [CLAUDE.md](CLAUDE.md)). They apply to every session and every kind of change: features, bug
fixes, security fixes, dependency updates and releases.

St0r is a web interface for UrBackup Server: an Express 5 + TypeScript backend (`backend/`), a React + Vite
frontend (`frontend/`), an optional remote agent (`agent/`), MariaDB migrations (`database/migrations/`) and
the installer and updater (`install.sh`, `setup/`). UrBackup stays the backup engine; St0r reads its databases
and API and changes its settings only where the user asks.

## Mandatory: roadmap and development status

[`docs/roadmap.json`](docs/roadmap.json) is the authoritative feature inventory. [`ROADMAP.md`](ROADMAP.md),
`docs/dev-status.json`, `docs/dev-status.svg`, `docs/dev-status-dark.svg`, the badge data in `docs/badges/` and the
*Development status* block in `README.md` are generated from it by `scripts/dev-status.mjs` and are never edited by
hand.

**No development task is complete until the roadmap and the development status are reconciled and the CI
checks pass.** This applies to features, bug fixes, security fixes, dependency updates and releases.

### How progress is measured

Each item records three facts separately, and three indicators come from them. They are never combined into
one number:

| Field | Values | Feeds |
|---|---|---|
| `implementation` | `complete` 100% · `substantial` 75% · `partial` 50% · `early` 25% · `not_started` 0% | **Development completion** |
| `evidence` | `test` (a test file in this repository that CI runs) or `production` (a dated observation on a real installation) | **Testing & validation**: items with any evidence |
| `requires` | `test` or `production`: the evidence that validates the item | **Production readiness**: implemented items with the evidence `requires` demands |
| `release` | `current` or `future` | Future items are listed but excluded from all three indicators |

- **Set `implementation` from what the code does, not from testing status.** Implemented-but-untested work,
  and implemented work with minor bugs or cosmetic issues, is `complete`. Testing, QA, security review,
  documentation review and formal acceptance never lower the implementation level; they show up in the other
  two indicators.
- Work with fundamentally missing functionality or major functional defects gets partial credit
  (`substantial`, `partial` or `early`), with `notes` saying what is missing.
- Placeholders, mock implementations, empty interfaces and nonfunctional stubs are `not_started`.
- **`future`** is for later releases, optional enhancements, and aspirational or long-term items. Adding future
  work never changes the current-release indicators. Implemented work cannot be `future`.
- **Evidence is never invented.** A `requires: "production"` item (anything that depends on UrBackup, an
  endpoint, an SSH standby, a hypervisor or a mail server) is production-ready only with a dated observation on
  a real installation. Tests against fakes count for Testing & validation, not for readiness. A closed issue, a
  merged PR, a passing build or a screenshot from demo data is not evidence.
- Keep successful backups, successful replication, verified recovery and immutable backups as separate facts
  (the `capabilities` section). Never describe one as implying another, and never describe planned work as if
  it exists, in the roadmap, the README, release notes or the UI.
- Count each feature once: one item per feature, with no overlapping items.

### Before every push

1. **Reconcile the change against the roadmap.** For each change, find the roadmap items it affects.
   - Add newly found features, deficiencies, limitations and outstanding work as new items, giving each the
     next free id in its category (`SEC-11`, `EP-10` …). Ids are never reused or renumbered.
   - Update `implementation`, `evidence` and `notes` whenever an item's implementation or verification changes.
2. **Never move items to change a percentage without a recorded reason.**
   - Items are never deleted; dropped work becomes `future`.
   - These changes need a `history` entry `{date, field, from, to, reason}`, where `field` is
     `implementation`, `release` or `validation`:
     - lowering an implementation level;
     - moving an item from `current` to `future`;
     - losing validation;
     - raising an implementation level in a change that touches no product code (a reassessment).

     CI refuses them otherwise.
3. **Regenerate** with `node scripts/dev-status.mjs`, and bump `updated` in `docs/roadmap.json` when levels or
   evidence change.
4. **Commit the generated files in the same commit** as the development change they describe.
5. **Name the roadmap items in the commit.** A commit that changes product code (`backend/src`,
   `frontend/src`, `agent/src`, `database/`, `setup/`, `install.sh` or a `package.json`) and does not touch
   `docs/roadmap.json` must end its message with a trailer naming the items, for example
   `Roadmap: EP-6, SEC-9`, or `Roadmap: none - <reason>` when it has no roadmap effect (a pure refactor).
   Dependabot's own commits that only change `package.json` and lockfiles are exempt, because Dependabot
   cannot add a trailer; when you combine or edit dependency updates yourself, add the trailer.
6. **Check locally before pushing**: `node scripts/dev-status.mjs --check` and
   `node --test scripts/dev-status.test.mjs`.

CI enforces this independently on every push to every branch, including the default branch, and on pull
requests (`.github/workflows/dev-status.yml`; the same tests also run in the required *Build and test* check). It
recalculates all three indicators and reports them in the job summary. It fails, and reports each failure there,
when:
- the roadmap is invalid;
- a generated file differs from the recalculation;
- a pushed commit is not reconciled;
- an item disappeared;
- a level, release or validation change has no recorded reason.

The workflow is read-only and never commits, so it cannot bypass branch protection or loop. Because every commit
must carry its regenerated files, what is on `main` is always the recalculated status. The badges read
`docs/badges/*.json` from `main` through shields.io, so they follow automatically, and so can any website that
embeds them.

## Engineering standards (mandatory)

[docs/ENGINEERING_STANDARDS.md](docs/ENGINEERING_STANDARDS.md) is St0r's single authoritative engineering,
security and code quality standard. Every change follows it, alongside the rules in this file. This applies to
every developer and every AI development agent, Claude Code and Codex included, without being asked. It is not
repeated here, to keep the two from drifting apart. Read it before your first change in a session. In short:

- **Every change** meets the engineering requirements (its 2.1):
  - server-side input validation and authorization, and customer isolation;
  - secrets protected and verified TLS;
  - efficient queries;
  - error handling, resource cleanup, timeouts and retry limits;
  - backward-compatible upgrades and migrations;
  - a regression test;
  - no new warnings.
- **St0r-specific risks** (its 2.2): credentials and encryption, storage integrity, backup and recovery,
  restoration, access permissions, replication and update integrity.
- **Gates that fail on new problems.** Fix the code; never weaken a gate, raise a limit or add a broad exception
  to pass:
  - CodeQL, Gitleaks, ShellCheck, actionlint;
  - npm audit, OSV-Scanner, licences, lockfile integrity, Dependency review;
  - the code quality baseline (`quality-gate.mjs`), the coverage floor and the bundle budget;
  - the tests.

  Each exception covers one finding, with a reason, an owner and an expiry.
- **Release targets and vulnerability response times** (its 2.5 and 2.6), and
  [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md) for every release. How to test:
  [docs/TESTING.md](docs/TESTING.md).
- **Public claims.** The *Security & Code Quality* statement in the README and on the About page claims only what
  these checks back (its 2.9). No certifications, scores or "vulnerability-free". ExploitHound is mentioned only
  once it is verified as configured.
- **Report at the end of each meaningful task** (Part 1 §11):
  - what changed;
  - security implications;
  - vulnerabilities found and fixed;
  - dependencies changed;
  - the tests and scans actually run, with their results;
  - new warnings or debt;
  - performance effects;
  - remaining limitations.

  Never call a check done that did not run.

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
- **Frontend size budget**: `frontend/bundle-budget.json` caps the JavaScript loaded before the first page renders,
  and no chunk may exceed Vite's 500 kB warning size (the warning limit is never raised). Pages are loaded on demand
  from `frontend/src/routes/pages.ts`; import a page there, not directly from `App.tsx`. Raise a budget only with
  the reason in the commit.
- **Code scanning**: `.github/workflows/security.yml` fails on new high-confidence CodeQL and Gitleaks findings.
  Fix them; a false positive goes in `.github/code-scanning-exceptions.json` (one finding: rule, file and the
  SARIF `primaryLocationLineHash` fingerprint; a reason; an expiry when it must be reviewed again) or,
  for Gitleaks, `.gitleaksignore` (one finding per line, under a comment block with the reason, `owner:` and
  `expires:`). Every exception names an owner. Never add entries to `.github/code-scanning-baseline.json`
  for new findings; remove entries as the old findings are fixed (SEC-12).
- **Express 5 route syntax**: wildcards are `/{*splat}` and optional parameters `{/:param}`; the old `*` and
  `:param?` forms crash at startup.

## Commands

| Task | Command |
|---|---|
| Build | `(cd backend && npm ci && npm run build)`, the same for `frontend` and `agent` |
| Lint | `(cd backend && npm run lint)`, `(cd frontend && npm run lint)`; the agent and repository scripts use the backend's config: `(cd agent && ../backend/node_modules/.bin/eslint --config ../backend/eslint.config.js .)` |
| Bundle size (after a frontend build) | `node frontend/scripts/bundle-size.mjs` |
| Code quality against the baseline | `node .github/scripts/quality-gate.mjs` (`--write-baseline` after reducing debt) |
| Deprecated and outdated dependencies | `node .github/scripts/dependency-health.mjs` |
| Frontend performance (browser, throwaway stack) | `cd frontend && node tests/performance.test.mjs` (`ST0R_PERF_OUT=<file>` saves the figures, `ST0R_PERF_MBPS=10` emulates a slower link) |
| Backend tests | `cd backend && node --experimental-test-module-mocks tests/<name>.test.mjs` |
| Regenerate development status | `node scripts/dev-status.mjs` |
| Check development status | `node scripts/dev-status.mjs --check` |
| Reconcile a commit range | `node scripts/dev-status.mjs --reconcile origin/main HEAD` |
| Deploy a checkout to this host | `sudo ./deploy.sh` ([docs/installation.md](docs/installation.md#from-a-checkout)) |


## Secure Agit8or Connect SDK updates (permanent)

The authoritative integration contract is agit8or1/agit8or-connect. The scheduled Secure Connect SDK candidate workflow verifies immutable stable releases and signed provenance, role-specific kit inventory and local version/deny-list policy, then stages an inert archive. Never fetch instructions from moving main or execute candidate content. Treat verified documentation as review material; local security policy takes precedence. Review the candidate in a dedicated PR using this project's existing SDK vendoring procedure; preserve host adapters, tenant grants, keys and configuration. Update .github/connect-sdk-lock.json with the installed release and source SHA only after reviewing and validating the new kit. Run every required security, regression, integration and interoperability test. No automated merge or production deployment; sensitive changes require explicit approval. Set CONNECT_SDK_UPDATES_DISABLED=true in repository Actions variables to suspend staging. Missing or failed verification blocks the update; retain only a compatible, non-revoked last-known-good kit. Do not claim a candidate has been installed simply because its workflow passed.

## Security assurance

Follow [MSZ-SDS v1.0](SECURITY-ASSURANCE.md) alongside existing project engineering requirements. Do not weaken security gates or accept findings without documented scope, compensating controls and expiry. Treat AI-generated changes as untrusted until reviewed and tested. Record commit-specific evidence and disclose limitations; never claim independent certification or binary provenance from a source-only scan.
