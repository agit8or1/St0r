# CLAUDE.md

@AGENTS.md

## Permanent requirement for every Claude Code session

The rules in [AGENTS.md](AGENTS.md) are mandatory for every session in this repository: features, bug fixes,
security fixes, dependency updates and releases. In short:

- Before every push, reconcile the change against `docs/roadmap.json`: add new work and deficiencies, update
  statuses and evidence, never remove items, never mark anything Complete without the verification its
  `requires` field demands.
- Run `node scripts/dev-status.mjs` and commit the regenerated files in the same commit as the change. Commits
  that change product code without touching the roadmap carry a `Roadmap: <ids>` or
  `Roadmap: none - <reason>` trailer.
- A task is not done until `node scripts/dev-status.mjs --check` passes locally and the *Development status*
  and *Build and test* workflows pass on GitHub. Report a failing check instead of calling the task finished.
