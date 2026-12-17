# Testing St0r

How St0r is tested, how to run the tests, and what a change needs. The rules themselves are in
[docs/ENGINEERING_STANDARDS.md](ENGINEERING_STANDARDS.md) (2.1, 2.4, 2.5).

## What runs

All tests use Node's built-in test runner (`node:test`). Nothing is mocked that can run for real. Every test runs
against throwaway data and services, and never against an installed St0r, a real UrBackup server, customer
backups or production infrastructure.

| Where | What it covers | Needs |
|---|---|---|
| `backend/tests/` | API behaviour, access control and customer isolation, authentication and sessions, the audit log, UrBackup integration (against fakes), replication (rsync over ssh to a throwaway sshd), recovery drills (generated disk images), installer and updater scripts, transport and TLS rules, SQL and migrations | `npm run build` in `backend/`; MariaDB for the SQL tests; nginx, sshd, `sgdisk` and `qemu-img` for some |
| `agent/tests/` | The remote agent: authentication, source allowlist, OS update actions | `npm run build` in `agent/` |
| `frontend/tests/` | Components (happy-dom); the API client; the end-to-end test (real backend, real build, headless Chromium); the browser performance test; the responsive layout at phone and tablet widths; bundle size | builds of `backend/` and `frontend/`; MariaDB and Chromium for the browser tests |
| `scripts/`, `.github/scripts/` | The development status calculation and every CI gate (audit, OSV, licences, lockfile, SARIF, ShellCheck, Gitleaks ignore list, code quality, coverage, test totals, dependency health, audit report) | Node.js only |

## Running them

```sh
# Build first (tests run the compiled backend and the production frontend build)
(cd backend && npm ci && npm run build)
(cd frontend && npm ci && npm run build)
(cd agent && npm ci && npm run build)

# One backend test file
cd backend && node --experimental-test-module-mocks tests/access-control.test.mjs

# Agent, frontend and repository tests
(cd agent && node tests/security.test.mjs)
(cd frontend && node tests/e2e.test.mjs)
node .github/scripts/quality-gate.test.mjs
node --test scripts/dev-status.test.mjs
```

On a developer machine, a test skips (and says why) when something it needs is missing: MariaDB, nginx, a build
or Chromium. CI sets `ST0R_REQUIRE_MARIADB=1`, `ST0R_REQUIRE_NGINX=1` and `ST0R_REQUIRE_E2E=1`, so there a missing
dependency fails the test instead of skipping it. To get Chromium for the browser tests:
`cd frontend && npx --no-install playwright-core install chromium`.

CI (*Build and test*, `.github/workflows/ci.yml`) runs every file on its own. It then:
- reports the passed, failed and skipped totals in the job summary (`test-summary.mjs`);
- measures backend and script coverage, and fails when it falls below the recorded floor
  (`coverage-summary.mjs --floor`);
- checks the code quality baseline (`quality-gate.mjs`).

## What a change needs

- **A regression test with every fix that can have one.** It must fail on the old code: check that it does.
- **Tests with every feature**, including the failure and permission cases: a user without access, bad input,
  a peer that times out.
- **Security-sensitive code** carries the highest coverage target (95%). This covers authentication, access
  control, secrets, transport, the updater and helper, restore paths, and drill cleanup.
- **No test is weakened, skipped or deleted** to make a change pass. If a test is wrong, fix it and say why in the
  commit.
- **No production file is excluded from coverage** to raise the figure.
- **Synthetic data only.** Use the mock UrBackup API (`scripts/demo/mock-urbackup-api.mjs`), throwaway MariaDB
  instances (each with its own `--tmpdir`), temporary directories and generated disk images.
- **Performance changes** come with before-and-after figures from the performance test on the same machine:
  `cd frontend && ST0R_PERF_OUT=/tmp/perf.json node tests/performance.test.mjs`.

## Coverage

Coverage is measured for the backend and the repository scripts. The current floor, and the targets it ratchets
towards, are in [ENGINEERING_STANDARDS.md](ENGINEERING_STANDARDS.md#25-release-quality-targets). The frontend and
the agent are not measured: their tests run through Vite, a browser or a separate process, which Node's coverage
does not see. Their tests still run on every change.
