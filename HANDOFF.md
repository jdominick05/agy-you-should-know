# Handoff

## Current state

- **Repository**: `jdominick05/agy-you-should-know` (`main`), version `0.1.0`, `AGPL-3.0-or-later`.
- **Installed locally**: `you-should-know` synced to `~/.gemini/config/plugins/you-should-know` with stacked `statusLine` in `~/.gemini/antigravity-cli/settings.json`.
- **Workflow adoption**: `agent-workflow` playbook adopted (head-bound `tools/pr-ready.mjs`, `tools/privacy-scan.mjs`, `tools/validate-plugin.mjs`, `scripts/demo.mjs`, CI workflow, `main` ruleset, issue/PR templates, and `.agents/` contributor profile/skills).
- **Local gate status**:
  - `npm test`: 29 tests passing
  - `node scripts/demo.mjs`: `RESULT demo ok`
  - `node tools/validate-plugin.mjs`: `RESULT PASS`
  - `node tools/pr-ready.mjs --self-test`: `RESULT PASS`
  - `node tools/privacy-scan.mjs --self-test`: `RESULT PASS`
  - `node tools/privacy-scan.mjs .`: clean

## Active issues / PRs

- None currently open after bootstrap.

## Next step

- Pick the next slice as a GitHub issue (`slice` label), branch from `main`,
  implement with tests + demo proof, and merge through `tools/pr-ready.mjs`.
