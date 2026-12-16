# CLAUDE.md

@AGENTS.md

## Permanent requirement for every Claude Code session

The rules in [AGENTS.md](AGENTS.md) are mandatory for every session in this repository: features, bug fixes,
security fixes, dependency updates and releases. In short:

- Progress is three separate indicators: **development completion** (from each item's `implementation` level:
  100/75/50/25/0%), **testing & validation** and **production readiness**. Only current-release items count;
  `future` items are excluded. Untested but implemented work is `complete`; missing tests lower the other two
  indicators, never development completion. Never invent evidence.
- Before every push, reconcile the change against `docs/roadmap.json`: add new work and deficiencies, update
  implementation levels and evidence, and never delete items. Lowering a level, moving work to `future`, losing
  validation, or raising a level without a code change needs a `history` entry with the reason.
- Run `node scripts/dev-status.mjs` and commit the regenerated files in the same commit as the change. Commits
  that change product code without touching the roadmap carry a `Roadmap: <ids>` or
  `Roadmap: none - <reason>` trailer.
- Follow [docs/engineering-standards.md](docs/engineering-standards.md) on every change (how St0r applies it:
  *Engineering standards* in AGENTS.md), and end each meaningful task with the report its section 11 asks for.
- A task is not done until `node scripts/dev-status.mjs --check` passes locally and the *Development status*
  and *Build and test* workflows pass on GitHub. Report a failing check instead of calling the task finished.
