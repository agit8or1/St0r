# St0r engineering, security and code quality standards

**This is St0r's single authoritative engineering standard.** It is mandatory for every change to this
repository, by maintainers, contributors and AI development agents alike: Claude Code and Codex read it
through [AGENTS.md](../AGENTS.md) and [CLAUDE.md](../CLAUDE.md), which point here rather than repeat it. If another
document disagrees with this one, this one applies, and the other is corrected.

- **Part 1** is the shared Agit0r standard, unchanged.
- **Part 2** is how St0r meets it:
  - the checks that enforce it, and when they run;
  - the measured baselines;
  - the release targets;
  - St0r's own risks.

Related: [docs/TESTING.md](TESTING.md) (how to test) · [docs/RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) (how to
release) · [SECURITY.md](../SECURITY.md) (reporting a vulnerability) · [CONTRIBUTING.md](../CONTRIBUTING.md).

---

# Part 1: Agit0r engineering, security & code quality standards (shared)


## Purpose

All development in this repository must follow consistent security, software engineering, performance and reliability standards.

These requirements apply to:
- Claude Code
- OpenAI Codex
- Other AI coding agents
- Human developers
- Automated development and CI/CD workflows

Security and code quality are ongoing development requirements, not activities performed only before a release.

The goal is to prevent vulnerabilities, exploitable defects, poor code construction, dependency risks, performance problems and regressions before they reach production.

## 1. Secure Development Requirements

Before implementing changes, understand the existing architecture, security controls, dependencies and application behavior.

Review new and modified code for:

- SQL injection and unsafe database queries.
- Command injection and unsafe process execution.
- Cross-site scripting (XSS).
- Cross-site request forgery (CSRF).
- Server-side request forgery (SSRF).
- Path traversal and unsafe file operations.
- Authentication and authorization bypasses.
- Insecure session and token handling.
- Cross-customer or cross-tenant data exposure.
- Insecure cryptography and TLS validation.
- Unsafe deserialization and input handling.
- Privilege escalation.
- Exposed secrets, passwords and API credentials.
- Insecure defaults and configuration.
- Race conditions and concurrency problems.
- Resource exhaustion and denial-of-service conditions.

Use secure, framework-supported implementations rather than custom security mechanisms when reliable established solutions exist.

Follow OWASP guidance and applicable industry security standards.

## 2. CVE and Dependency Management

Continuously review direct and transitive dependencies.

Check applicable:
- CVE records.
- GitHub Security Advisories.
- OSV vulnerability database.
- CISA Known Exploited Vulnerabilities.
- EPSS exploitability information where available.
- Language-specific dependency advisories.
- Container and operating system package vulnerabilities.

Include runtime, development, testing, build and CI dependencies.

Determine whether an affected dependency is actually used in a production or shipped component.

Requirements:
- Maintain current, supported dependency versions.
- Prefer security patches and compatible maintenance releases.
- Remove obsolete and unnecessary dependencies.
- Keep lockfiles synchronized.
- Preserve reproducible builds.
- Review abandoned and unsupported packages.
- Validate dependency licenses and provenance.
- Generate and maintain an SBOM where appropriate.

Never blindly upgrade major dependencies without compatibility testing.

## 3. Code Construction and Best Practices

All new and modified code must be maintainable, efficient and consistent with the project's established architecture.

Require:

- Strong typing and appropriate validation.
- Clear function and module responsibilities.
- Consistent naming and formatting.
- Appropriate error handling.
- Safe database transactions.
- Efficient database queries.
- Proper resource and connection cleanup.
- Secure logging and error messages.
- Appropriate concurrency controls.
- Timeouts and retry limits.
- No hardcoded credentials.
- No unnecessary duplication.
- No unused or abandoned code.
- No unnecessary dependencies.
- No unexplained security suppressions.

Avoid excessively complex functions, deeply nested logic, unnecessary abstraction and inefficient processing.

Do not introduce shortcuts that compromise maintainability or security.

## 4. Performance and Efficiency

Review code for unnecessary resource consumption.

Consider:
- N+1 database queries.
- Missing or inefficient indexes.
- Repeated API requests.
- Excessive polling.
- Blocking operations in asynchronous code.
- Memory leaks.
- Unbounded queues.
- Inefficient algorithms.
- Excessive frontend rendering.
- Large initial application bundles.
- Unnecessary background processing.

Use profiling and benchmarks when making material performance changes.

Preserve application functionality, monitoring accuracy and security controls.

## 5. Automated Security and Quality Checks

Maintain appropriate automated checks for the languages and technologies used by this project.

Use applicable tools such as:

- CodeQL.
- Semgrep.
- OSV-Scanner.
- Trivy.
- Gitleaks.
- Bandit.
- Ruff.
- ESLint.
- PHPStan.
- Composer audit.
- npm audit.
- govulncheck.
- cargo-audit.
- ShellCheck.
- Language-specific type checkers and linters.

Also validate:
- GitHub Actions security and permissions.
- Dockerfiles and container dependencies.
- Infrastructure configuration.
- Dependency lockfiles.
- Release and update integrity.
- Secret handling.
- Installation and upgrade procedures.

Do not assume every tool applies to every repository. Select the appropriate scanners for the actual technology stack.

Ensure security checks execute successfully. A scanner that fails to execute must never be reported as passing.

## 6. ExploitHound Independent Security Scanning

ExploitHound.com is an independent repository scanning service used alongside this project's own security checks.

When its results or supported integration are available:

- Review its findings.
- Correlate findings with existing scanners.
- Investigate potentially exploitable code.
- Remove duplicate reports while retaining evidence.
- Track confirmed findings through remediation.
- Verify fixes with appropriate regression tests.

Do not assume ExploitHound findings are automatically correct or automatically false positives.

Do not treat ExploitHound as a replacement for dependency audits, static analysis, testing or independent code review.

Never claim an ExploitHound scan completed without actual evidence.

## 7. Testing and Regression Prevention

Every meaningful code change must include appropriate tests.

Depending on the change, verify:

- Unit tests.
- Integration tests.
- Authentication and authorization.
- Customer and tenant isolation.
- Database migrations.
- API compatibility.
- Installation and upgrades.
- Backup and recovery.
- Error handling.
- Concurrency.
- Cross-platform compatibility.
- Existing application functionality.

Security fixes must include regression tests demonstrating that the original vulnerability or failure is prevented.

Do not remove or weaken tests merely to achieve a passing build.

Do not introduce new warnings or failures without documenting and resolving them.

Existing technical debt should be tracked and reduced progressively.

## 8. Continuous Security and Audit Schedule

This project participates in the following independent review processes:

**Every development change**
- Review security implications.
- Run applicable tests and quality checks.
- Check new dependencies.
- Preserve existing security controls.

**Daily**
- Incremental GitHub security and code review by ChatGPT.
- Review recent changes, advisories, alerts and outstanding findings.

**Weekly**
- Comprehensive repository security and code-quality audit.
- Full dependency and CVE review.
- Static analysis and secret scanning.
- Performance and maintainability review.
- Regression and test coverage review.
- ExploitHound findings correlation.
- Comparison with previous audit results.

**Monthly**
- Architecture and technical debt review.
- Dependency lifecycle review.
- Security control and release process review.

These audits are independent. Passing one does not establish that the others passed.

## 9. Vulnerability Severity and Remediation

Use severity, exploitability, exposure and business impact to prioritize findings.

Internal remediation targets:

- Actively exploited vulnerabilities: immediate triage.
- Critical: 48 hours.
- High: 7 days.
- Medium: 30 days.
- Low: 90 days.

Never silently dismiss a finding.

Every retained exception must have:
- A clear justification.
- Supporting evidence.
- An identifiable scope.
- A review date.
- A documented owner or responsible team.

Do not use blanket exclusions to achieve green security dashboards.

## 10. Development and Release Rules

Before completing development work:

1. Review existing implementation and requirements.
2. Identify security and compatibility implications.
3. Implement the change using established project conventions.
4. Add appropriate regression tests.
5. Run relevant static analysis and dependency checks.
6. Run applicable unit and integration tests.
7. Review the final changes for unintended effects.
8. Update relevant documentation and changelog.
9. Report actual verification results.
10. Identify remaining limitations.

Do not deploy to production, alter customer data, rotate live credentials, weaken security policies or publish releases without appropriate authorization.

Use focused commits and preserve unrelated work.

## 11. Reporting Requirements

At the end of each meaningful development task, report:

- What changed.
- Security implications.
- Vulnerabilities discovered and corrected.
- Dependencies added or updated.
- Tests executed and results.
- New warnings or technical debt.
- Performance implications.
- Remaining limitations.

Distinguish confirmed vulnerabilities from potential issues and false positives.

Never claim a test, scan, benchmark or security review was performed unless it actually was.

## 12. Project-Specific Requirements

In addition to these shared standards, follow the security and reliability requirements specific to this product.

Preserve existing architecture and functionality. Identify product-specific risks before making changes.

**Final principle: Security, maintainability, performance and reliability are mandatory characteristics of every feature, not optional improvements to be postponed until release.**

---

# Part 2: How St0r meets the standard

## 2.1 Engineering requirements for every change

All feature work, fixes and dependency updates must meet the following before the work counts as done. A feature
is not complete until its security, performance, maintainability and reliability have been considered, alongside
its behaviour.

**Design and conventions**
- Follow established secure development practice and the existing architecture:
  - Express 5 routes, controllers and services in `backend/src`;
  - pages loaded on demand from `frontend/src/routes/pages.ts`;
  - migrations in `database/migrations`.
- Use supported libraries and frameworks. Check a new dependency's maintenance, licence
  (`.github/license-policy.json`) and advisories before adding it, and prefer the standard library.

**Inputs, access and secrets**
- Validate every input on the server.
- Enforce authorization on the server for every request. Customer accounts see only the endpoints of the
  customers they are assigned to.
- Protect credentials and sensitive data:
  - encrypt secrets at rest (AES-256-GCM, `backend/src/services/secrets.ts`);
  - never log them, and never return them from the API.
- Verify certificates on every outbound TLS connection. Pin a fingerprint where a peer is self-signed. Never
  disable verification.

**Code**
- Keep database work efficient:
  - parameterized queries only;
  - no query inside a loop over rows (N+1);
  - indexes for new lookups.
- Avoid duplication and excessive complexity. The code quality baseline (2.4) fails on new debt.
- Handle errors deliberately: no silent `catch {}` around anything but best-effort cleanup.
- Release every resource you open: file handles, child processes, timers, database connections and temporary
  directories.
- Give every network call, child process and retry loop a timeout and a retry limit.

**Compatibility**
- Keep backward compatibility. Existing installations upgrade in place through the signed updater: migrations
  are forward-only and idempotent, and stored settings keep working.
- Preserve existing functionality. Never remove a feature, a test or a check to make a change pass.

**Tests and documentation**
- Add a regression test with every fix that can have one, and tests with every feature.
- Document significant changes in `CHANGELOG.md`, the roadmap and the user documentation.
- Resolve every new compiler, lint and runtime warning your change introduces. There are no lint warnings
  today, and none may be added.
- Keep builds reproducible: `npm ci` from committed lockfiles, actions pinned to commit SHAs, tools downloaded
  at pinned versions and checked against pinned SHA-256 sums.

## 2.2 St0r-specific requirements

St0r administers backups, so a defect can lose or expose customer data. Changes in these areas need particular
care and tests that exercise the failure cases.

| Area | Requirement | Where it is enforced or tested |
|---|---|---|
| Credentials and encryption | Replication SSH and Proxmox credentials are encrypted at rest. Not yet encrypted: alert channel credentials, two-factor secrets and Pushover keys (SEC-20). `.env` is mode 640 and owned by the service user. No secret appears in logs, API responses, audit details or public files. | `log-redaction`, `privilege-separation`, `replication`, `recovery-boot-drill` tests; Gitleaks |
| Storage integrity | St0r never writes inside UrBackup's backup storage, except for deletions the user confirms, through the helper, at least two levels down. The disk guard prevents retention settings that would fill the disk. | `privilege-separation`, `retention-settings`, `urbackup-maintenance` tests |
| Backup and recovery | UrBackup stays the backup engine: St0r reads its state and changes settings only on request. Successful backups, replication, verified recovery and immutability are separate facts and never imply one another. | Roadmap `capabilities`; [AGENTS.md](../AGENTS.md) |
| Data restoration | Restores and downloads stay inside the client's backup folder, checked on the open file descriptor. Recovery drills restore only into disposable, marked storage and never touch production VMs. | `restore-files`, `access-control`, `recovery-file-drill`, `recovery-boot-drill` tests |
| Access permissions | Administrator-only configuration, including reads. Customer isolation for non-admin users. 2FA. Sessions are revoked on password change. Every change is audit-logged. | `access-control`, `customer-assignments`, `admin-routes`, `auth-hardening`, `session-revocation`, `audit-log` tests |
| Replication reliability | Replication only ever writes to the standby: rsync reads the source, and mirrors with `--delete` on the target. The bytes sent come from rsync's own statistics. Failed runs raise alerts. A copy is never described as a verified restore. | `replication`, `replication-engine`, `rsync-output` tests |
| Update integrity | Releases are signed. Installs and updates refuse unsigned or mismatched releases. The updater runs nothing from the service user's directory. | `release-scripts`, `installer-wrapper`, `production-transport` tests |

All the tests named are in `backend/tests`. Tests use synthetic data only: throwaway MariaDB instances, the mock
UrBackup API and generated disk images. They
never connect to customer systems, real backups or production infrastructure.

## 2.3 Automated checks and when they run

| Standard | Check | Workflow / script |
|---|---|---|
| Static analysis (§1, §5) | CodeQL `security-extended` for JavaScript/TypeScript, and CodeQL for the workflows themselves | `security.yml`, `sarif-gate.mjs` |
| Syntax, types, lint (§5) | `tsc` in every build; ESLint with no warnings | `ci.yml` *Build and test* |
| Secrets (§1, §5) | Gitleaks on pushed and proposed commits, and on the full history weekly; reviewed findings in `.gitleaksignore` | `security.yml`, `gitleaks-ignore-check.mjs` |
| Dependencies and CVEs (§2) | `npm audit` and OSV-Scanner gates per package (runtime, development and build dependencies); Dependency review on pull requests; Dependabot for npm and Actions | `dependency-audit.yml`, `audit-gate.mjs`, `osv-gate.mjs` |
| Supply chain (§2) | Lockfile integrity (registry source and sha512 for every package); licence policy; CycloneDX SBOM per package | `lockfile-check.mjs`, `license-gate.mjs`, `dependency-audit.yml` |
| Deprecated and unsupported components (§2) | Deprecated, outdated or unmaintained direct dependencies; the Node.js support window | `dependency-health.mjs` (weekly) |
| Shell scripts and workflows (§5) | ShellCheck on every shell script; actionlint, with ShellCheck on every workflow `run:` script | `security.yml`, `shellcheck-gate.mjs` |
| Code construction (§3) | Complexity, function length, module size, duplication and polling timers against the baseline | `quality-gate.mjs` in *Build and test* |
| Performance (§4) | Bundle budget; browser performance test (initial JavaScript, duplicate API requests, page timings, backend startup) | `bundle-size.mjs`, `frontend/tests/performance.test.mjs` |
| Tests (§7) | Every `node:test` file, with MariaDB, nginx and Chromium required in CI; test totals; coverage against a floor | `ci.yml`, `test-summary.mjs`, `coverage-summary.mjs` |
| Security evidence | `security/trust-v1.json` follows its contract; public statements re-reviewed when their code changes; no unlisted outside address; links resolve | `scripts/trust.mjs --check` in `dev-status.yml` |
| Source snapshot (not required to merge) | Source bill of materials and attestation; OpenSSF Scorecard; CodeQL for Python (vendored test peer) | `msz-source-evidence.yml`, `scorecard.yml`, `security.yml` |
| Roadmap and status | Roadmap validity, generated files current, commits reconciled | `dev-status.yml` |
| Release and update integrity (§5) | Signed releases; installs and updates refuse unsigned ones | `scripts/sign-release.sh`, `install.sh`, `setup/auto-update.sh` |
| Exceptions (§9) | One finding or package version per entry, with a reason, an owner and an expiry; each gate enforces this | `code-scanning-exceptions.json`, `audit-exceptions.json`, `license-policy.json`, `.gitleaksignore` |

**When they run**

| When | What |
|---|---|
| Every pull request | Everything above except the weekly-only checks. The following are required to merge into `main`: *Build and test*, *Development status*, both CodeQL jobs, Gitleaks, actionlint, Dependency review, ShellCheck and the four `npm audit` jobs. |
| Every push to `main` | The same checks, except Dependency review. Gitleaks scans the pushed range. |
| Daily | The dependency audit (`npm audit`, OSV-Scanner, licences, lockfiles and SBOMs), and the comparison of the security evidence with GitHub's public records (`trust-evidence.yml`). Advisories appear without any change to the code. |
| Weekly, at the weekend, and on demand | `weekly.yml` runs CI, every security job (Gitleaks over the full history) and the dependency audit over the whole tree, plus dependency health. It then writes the audit report (2.8). |
| Every release | [docs/RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) |

The external daily and weekly reviews, and ExploitHound once it is configured (2.10), run outside this repository
and supplement these checks. They do not replace them.

**Not applicable to this stack**
- Python, PHP, Go and Rust tools (Ruff, Bandit, pip-audit, PHPStan, Composer audit, go vet, govulncheck, Clippy,
  cargo-audit): St0r has no code in those languages.
- PSScriptAnalyzer: there are no PowerShell scripts.
- Trivy image scanning and Hadolint: St0r ships no container image. `.oss-scanner/Dockerfile` only builds an
  external scanner's sandbox.

**Not used**
- Semgrep would duplicate CodeQL's JavaScript/TypeScript coverage.
- Syft would duplicate `npm sbom`.

The weekly audit report checks the language list again on every run: if files of one of those kinds appear, the
check becomes NOT RUN instead of NOT APPLICABLE.

## 2.4 Code quality and performance

`.github/scripts/quality-gate.mjs` measures the production source and compares it with
`.github/quality-baseline.json`. The production source is `backend/src`, `frontend/src`, `agent/src` and the
repository scripts; tests and vendored code (see *Vendored code* below) are excluded. Existing debt is recorded; new debt fails *Build and test*.

| Measure | Limit | Baseline (2026-12-17) | Rule |
|---|---|---:|---|
| Functions with cyclomatic complexity above 20 (ESLint `complexity`) | 20 | 53 | No file may gain one |
| Functions longer than 150 lines, blank and comment lines excluded | 150 | 38 | No file may gain one |
| Modules over 800 lines | 800 | 11 | None new; a recorded one may grow at most 10% |
| Duplicated code (significant lines in a repeated 10-line block) | target below 5% | 1.7% | At most 0.25 points above the baseline |
| `setInterval` polling timers | none new | backend 11, frontend 5 | New polling needs a reason and a baseline update |

Rules for the baseline:
- Lock in improvements with `node .github/scripts/quality-gate.mjs --write-baseline`.
- Raise the baseline only with the reason in the commit, as with the bundle budget.
- Never raise the limits to pass.

How the other items in the standard are covered:

| Item | How |
|---|---|
| Dead code, unused imports and variables | ESLint `no-unused-vars` (an error) |
| Compiler warnings | `tsc` in every build |
| Deprecated APIs | ESLint `no-restricted-imports` for known deprecations; dependency health weekly. Runtime deprecation warnings in test output are fixed when seen. |
| Unnecessary dependencies | Reviewed when a dependency is added; dependency health lists unmaintained ones |
| Resource management | Rule in 2.1; the e2e and drill tests check that scratch storage is cleaned up |
| Excessive queries, N+1 | Rule in 2.1; reviewed in code review. Not measured automatically. |
| Excessive network requests and polling | The browser performance test fails when an API endpoint is requested twice during a dashboard load; the polling-timer count above |
| Unbounded background work | Schedulers run one job at a time, with timeouts (replication, drills); new timers are counted above |
| Frontend bundle size | `frontend/bundle-budget.json`; no chunk over Vite's 500 kB warning size |
| Application startup time | `backend_startup_ms` in the performance test results. Recorded, not gated: CI runners vary too much. |

### Vendored code

Third-party source copied into the repository unchanged lives in a `vendor/` directory and is pinned by checksum.
Today that is only `backend/src/vendor/agit8or-connect`, the Agit8or Connect host kit generated for St0r by
upstream's `tools/host_kit.py` at the commit in `backend/src/connect/kit.ts` (roadmap INTG-5). St0r does not
edit it: a change is a new upstream commit and a regenerated kit.

- It is outside the code quality baseline above (St0r cannot pay down another project's debt) and has a scoped
  ESLint override for three style rules (`no-control-regex`, `no-useless-assignment`, `no-useless-escape`) in
  `backend/eslint.config.js`. Every other lint rule, `tsc` with St0r's strict settings, CodeQL, Gitleaks and the
  dependency checks still apply to it.
- It is held to upstream's own standard instead: the *Agit8or Connect kit* workflow regenerates the kit at the
  pinned commit and requires the vendored tree to be identical, and runs upstream's SDK tests.
- At startup St0r checks every vendored file against the kit's `SHA256SUMS.json` and the catalog against the
  pinned digest before Connect can be enabled (`backend/tests/connect-kit.test.mjs`).

Performance changes are justified with measured before-and-after figures from the same machine, such as the
performance test with `ST0R_PERF_OUT`. Never estimate them or carry them over from elsewhere. Avoid rewrites and
cosmetic refactoring that do not bring a measured improvement.

## 2.5 Release quality targets

A release ships only with:
- no unresolved critical vulnerabilities and no high-severity vulnerabilities without an approved, expiring
  exception;
- no confirmed exposed credentials;
- no unexpected failed required tests;
- no new unexplained compiler warnings or lint violations;
- the installation, upgrade and migration tests passing (`installer-wrapper`, `production-transport`,
  `release-scripts`, and the MariaDB tests that apply every migration);
- every required security check passing;
- no unexplained drop in test coverage.

**Coverage.** *Build and test* fails when coverage falls more than 0.5 points below the floor in
`.github/quality-baseline.json`. The floor was measured on `main`, the backend on 2026-12-17 and the repository
scripts on 2026-12-18:

| Project | Lines | Functions | Branches |
|---|---:|---:|---:|
| backend | 56.0% | 64.2% | 66.8% |
| repository scripts | 89.4% | 94.5% | 88.6% |

Test files are not counted as covered code. Until 2026-12-17 the scripts figure under Node.js 22 included the
test files in `.github/scripts`, which inflated it. Measured on source files only, the scripts were at 86.3% of
branches, under the floor; tests were added to bring them back above it rather than lowering the floor. On
2026-12-18 the scripts floor was raised to those new figures (it was 85.0% / 92.2% / 87.9%).

The frontend and the agent are not measured: their tests run through Vite, a browser or a separate process,
which Node's coverage does not see.

**Progressive targets**
- production code at least 80% overall, and 90% in the long term;
- security-sensitive code 95%;
- new code 90%;
- duplicated code below 5%.

They are targets, not gates, until the measured figures reach them. The floor ratchets upward as coverage
improves. Coverage is never raised by excluding untested production files, and functionality and tests are never
removed to meet a target.

## 2.6 Vulnerability management

**Remediation targets** (Part 1 §9) are measured from confirmation:
- actively exploited and applicable: immediate triage and a mitigation plan;
- critical: 48 hours;
- high: 7 days;
- medium: 30 days;
- low: 90 days.

Prioritize by actual exposure, the versions affected, impact and the available fix.

**Sources**
- GitHub code scanning (CodeQL, Gitleaks);
- Dependabot and the dependency gates (npm audit, OSV-Scanner, Dependency review);
- dependency health;
- AI-assisted reviews during development;
- the external daily and weekly audit reports;
- ExploitHound, when configured;
- reports received under [SECURITY.md](../SECURITY.md).

**Tracking.** Confirmed vulnerabilities are tracked in a private GitHub security advisory from report to fix and
verification. Commit messages stay neutral until the advisory is published. Other confirmed findings become
roadmap items or issues.

**Exceptions** need all of the following, enforced by the gates listed in 2.3:
- a specific scope (one finding or one package version);
- a justification;
- supporting evidence;
- an owner;
- a review or expiry date.

Broad suppressions are never used.

## 2.7 GitHub Actions and supply chain

- Every workflow defaults to `permissions: contents: read`. A job gets more only where it needs it
  (`security-events: write` to upload SARIF, `actions: read` for the audit report).
- Every third-party action is pinned to a full commit SHA, with the version in a comment. Dependabot keeps them
  current.
- Every tool is downloaded at a pinned version and checked against a pinned SHA-256 sum.
- Checkouts use `persist-credentials: false`.
- No workflow uses `pull_request_target` or runs untrusted code with secrets. Pull requests from forks get a
  read-only token and no secrets.
- The release signing key is not stored on GitHub. Releases are signed locally (`scripts/sign-release.sh`) and
  verified by the installer and the updater.
- Test workflows use synthetic data and throwaway services, and never connect to customer systems or production
  infrastructure.
- Artifacts carry totals, measurements and SBOMs, never secrets. Gitleaks output is redacted.

## 2.8 Audit reporting

Every workflow writes its results to the job summary. The weekly review also writes `audit-report.json` and
`audit-report.md` to the `audit-report` artifact, which is kept for 90 days. The report contains:
- the repository, version, commit and date;
- every check with its state;
- the tools and their versions;
- the tests passed, failed and skipped;
- coverage, code quality figures, dependency findings and performance figures;
- the checks that did not run, and the known limitations.

| State | Meaning |
|---|---|
| PASS | The check ran and succeeded. |
| FAIL | The check ran and found a problem, or the job failed. |
| WARNING | The check ran and found something to review that does not block, such as an outdated dependency. |
| NOT RUN | The check was skipped or cancelled, or never started. |
| NOT APPLICABLE | Nothing in the repository for the check to examine. |
| UNAVAILABLE | The check's result is missing, for example a step that never reported or an artifact that never arrived. |

An unavailable, skipped, cancelled or incomplete check is never reported as passed.

Detailed findings stay in the workflow results and the Security tab. They never appear in the README or the About
page.

## 2.9 The public statement

The *Security & Code Quality* section appears in three places:
- the README;
- the About page (`frontend/src/components/SecurityQualityCard.tsx`);
- SECURITY.md (in short).

Statements about the product itself, with their evidence, are in [docs/security](security/README.md). They come from
`security/trust-inputs.json`: edit that file and run `node scripts/trust.mjs`.

Each practice it lists is backed by a check or practice described in this document. If one stops, remove the claim.

**Rules for the statement**
- No certifications (SOC 2, ISO 27001 or any other), no penetration testing and no independent audit unless one
  is documented.
- Never call St0r vulnerability-free.
- No scan schedules, internal exceptions, findings or infrastructure.
- No security scores or static "passing" indicators. The README badges are live workflow results.

**ExploitHound** is not configured for this repository yet. When repository scanning is configured and a completed
scan has been verified (a scan report for this repository), add this sentence to the README section and the About
page card (set `EXPLOITHOUND_ACTIVE` in `SecurityQualityCard.tsx`, and update the About card test in
`frontend/tests/components.test.mjs`, which fails on the name until then), and record the evidence in the roadmap:

> Additional repository security analysis is performed using [ExploitHound](https://exploithound.com), providing
> another layer of automated vulnerability detection and code review.

Until then, the weekly report lists ExploitHound as NOT RUN.

## 2.10 Reporting at the end of a task

At the end of each meaningful task, report what Part 1 §11 lists:
- what changed;
- security implications;
- vulnerabilities found and fixed;
- dependencies changed;
- the tests and scans actually run, with their results;
- new warnings or debt;
- performance effects;
- remaining limitations.

Report a check that did not run as not run.
