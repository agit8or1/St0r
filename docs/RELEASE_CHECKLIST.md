# Release checklist

Every St0r release follows this list. Publishing a release requires the maintainer's authorization. The quality
targets it checks are in [docs/ENGINEERING_STANDARDS.md](ENGINEERING_STANDARDS.md#25-release-quality-targets).

## Before the release

- [ ] Everything going into the release is merged into `main` through pull requests, with every required check
      green.
- [ ] **No unresolved critical vulnerability.** No high-severity vulnerability without an approved, expiring
      exception. Check the latest `npm audit` and OSV-Scanner results (`dependency-audit.yml`) and the Security tab.
- [ ] **No exposed credentials.** Gitleaks is green on `main`, and nothing is waiting in `.gitleaksignore` for
      review.
- [ ] **No expired exceptions** in `.github/code-scanning-exceptions.json`, `.github/audit-exceptions.json`,
      `.github/license-policy.json` or `.gitleaksignore`. The gates fail on expired ones.
- [ ] **No new warnings.** Lint is clean, the build has no compiler warnings, and there are no new runtime
      warnings in the test output.
- [ ] **Coverage at or above the floor**, with code quality within the baseline (*Build and test*).
- [ ] The latest weekly review (`weekly.yml`) has no FAIL, NOT RUN or UNAVAILABLE check that applies to this
      release.
- [ ] Any confirmed security fix has a private advisory, ready to publish with the release.

## Preparing it

The work happens on a `release/X.Y.Z` branch.

- [ ] Bump the version everywhere it appears:
  - `VERSION` **and** `version.json`, with its `changelog` array (the updater reads `version.json`);
  - `backend/package.json` and `frontend/package.json`, and their lockfiles;
  - `ROADMAP.md`'s "reviewed against" line and `version_reviewed` in `docs/roadmap.json`.
- [ ] Add a `CHANGELOG.md` section, with a security entry for each advisory.
- [ ] Reconcile the roadmap, and run `node scripts/dev-status.mjs`, `--check` and `--reconcile origin/main HEAD`.
- [ ] Open the release pull request. Every required check must pass. Merge it.

## Publishing

- [ ] Tag `vX.Y.Z` (annotated) on the merge commit, and push the tag.
- [ ] Create the GitHub release from the tag **as a draft**, with the notes from `CHANGELOG.md`. Immutable releases are
      on: once published, its files and tag cannot be changed, and a mistake in them needs a new version.
- [ ] **Sign it:** `scripts/sign-release.sh vX.Y.Z`. This uploads `st0r-vX.Y.Z.tar.gz` and its signature,
      the bills of materials, and `SHA256SUMS` with its signature.
      Installs and updates refuse unsigned releases.
- [ ] Download the draft's files, verify both signatures and the checksums, then publish it as the latest release.
- [ ] Publish the security advisories that belong to the release.
- [ ] Update the security evidence: in `security/trust-inputs.json` set `release`, the run ids, digests and review date,
      read each statement against the release, run `node scripts/trust.mjs`, and merge it.

## Verifying it

- [ ] The signed tarball verifies against the public key that `install.sh` carries. `sign-release.sh` checks this
      before uploading.
- [ ] The GitHub API reports the new release as latest (`/repos/agit8or1/St0r/releases/latest`) before anyone
      updates. Right after publishing it can still return the previous one.
- [ ] **Upgrade test:** update an installation through **About → Update**, or the updater. Check all of these:
  - the update log ends in success;
  - `VERSION` and `/api/version` report the new version;
  - the service is active;
  - `/health` answers 200;
  - the service journal shows no new warnings.
- [ ] **Install and migration tests:** the installer and migration tests passed in CI. For releases that change
      `install.sh` or add migrations, also run a fresh install on a disposable machine.
- [ ] Note in the release pull request any check that was not run, and why.
