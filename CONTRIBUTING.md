# Contributing to St0r

Thank you for helping. Bug reports, fixes and improvements are welcome.

## Before you start

- **Security issues are never reported in public issues.** Follow [SECURITY.md](SECURITY.md): use a private
  security advisory.
- For anything larger than a small fix, open an issue first, so we can agree on the approach before you put in
  the work.
- St0r is a management interface for UrBackup, not a backup engine. Changes must keep UrBackup in charge of
  backups and storage.

## The rules every change follows

The same rules apply to everyone: maintainers, contributors and AI development agents.

- [docs/ENGINEERING_STANDARDS.md](docs/ENGINEERING_STANDARDS.md): the engineering, security and code quality
  standard. Input validation and authorization, secrets, efficiency, tests, and no new warnings or debt.
- [AGENTS.md](AGENTS.md): the repository rules, including the roadmap. Every change reconciles
  `docs/roadmap.json` and regenerates the development status in the same commit.
- [docs/TESTING.md](docs/TESTING.md): how to run the tests and what a change needs. Every fix comes with a test
  that fails without it.

## Pull requests

1. Branch from `main`. Keep each pull request to one change.
2. Build and test locally ([docs/TESTING.md](docs/TESTING.md)). Then run:
   - lint;
   - `node .github/scripts/quality-gate.mjs`;
   - `node scripts/dev-status.mjs --check`.
3. Describe what changed and why, how you tested it, and anything you could not test.
4. The required checks must pass before a pull request can be merged:
   - build and test;
   - development status;
   - CodeQL, Gitleaks, ShellCheck and actionlint;
   - dependency review and the dependency audits.

   Fix what they find. Do not weaken a check or add a broad exception.
5. New dependencies need a reason: maintenance status, licence (see `.github/license-policy.json`) and
   advisories. Prefer what the project already uses.

## Licence

St0r is MIT-licensed ([LICENSE](LICENSE)). By contributing you agree that your contribution is released under the
same licence. Keep existing credits and licence notices intact.
