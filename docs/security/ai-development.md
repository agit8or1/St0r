# How AI is used in development

**In the product:** St0r has no AI feature and sends nothing to an AI service. See
[what St0r connects to](outbound.md).

**In development:** much of St0r's code, tests and documentation is written with AI tools (Claude Code and others).
Commits made with them often name the tool. An assistant reads the repository and may read public records; do not
put customer data in issues or pull requests.

## What checks the code

| Step | What happens | What it is not |
|---|---|---|
| Automated checks | Build, lint, tests, CodeQL, secret and dependency checks run on every pull request. Most must pass before a merge | Proof that there are no defects |
| AI review | AI tools also look for defects | An independent review |
| Human review | The maintainer decides what is merged and released. There is no record of a second person reviewing changes: Scorecard rates code review 0 of 10 | A line-by-line review of every change |
| Release | The maintainer signs each release with a key that is not on GitHub | A check by an outside party |

Rules for AI-written changes are in [AGENTS.md](../../AGENTS.md) and [SECURITY-ASSURANCE.md](../../SECURITY-ASSURANCE.md):
they count as untrusted until tested, must not weaken a check, and must not claim a test that did not run.

## Upkeep

Dependencies are checked every day against published advisories. Only the latest release gets security fixes. There is
no promised maintenance window and no paid tier for security features.
