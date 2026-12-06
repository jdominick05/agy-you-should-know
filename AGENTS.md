# AGENTS.md

## Project

`agy-you-should-know` is a CLI-only side observer plugin for Antigravity (`agy`).
It runs background checks via `agy --input-format stream-json` (`--agent ysk-observer`),
surfaces findings in a stacked `statusLine`, handles `/ysk` commands in `PreInvocation`,
and exposes feedback/check tools over a stdio MCP server.

- Runtime: Node.js `>= 20` (zero external npm dependencies, ESM `.mjs`).
- Tests: `npm test` (31 tests).
- Demo: `node scripts/demo.mjs` -> `RESULT demo ok`.
- Plugin validation: `node tools/validate-plugin.mjs` -> `RESULT PASS`.
- Gate self-tests: `node tools/pr-ready.mjs --self-test` and
  `node tools/privacy-scan.mjs --self-test` -> `RESULT PASS`.
- Privacy scan: `node tools/privacy-scan.mjs .` and, before visibility changes,
  `node tools/privacy-scan.mjs --refs`.
- License: `AGPL-3.0-or-later`. Do not add code under another license.

## Issues, workers and pull requests

Work is tracked as GitHub issues on `jdominick05/agy-you-should-know`, one per
slice. The orchestrator creates the issue with a goal, acceptance criteria,
verification commands, and out-of-scope notes, then assigns `slice-worker` to
the issue number.

A worker owns exactly one issue:

1. Create `<type>/<issue>-<slug>` from `main` (`feat/`, `fix/`, `docs/`, `test/`).
2. Implement, add the test or demo that proves it, and run the local gate:
   `npm test`, `node scripts/demo.mjs`, `node tools/validate-plugin.mjs`,
   `node tools/pr-ready.mjs --self-test`, `node tools/privacy-scan.mjs --self-test`,
   and `node tools/privacy-scan.mjs .`.
3. Open a PR with plain `Closes #N`, the `Demo:` / `Reuses:` / `Removes:`
   evidence lines, and the verification summary. Request a review by commenting
   `@codex review` on the PR.
4. Report back ("PR up, review requested") and stop. The orchestrator
   re-engages the worker when the review lands. Fix every finding with a test,
   resolve the thread, push, and request a new review for the new head SHA.
5. When the review is clean on the head and
   `node tools/pr-ready.mjs <n> --wait 1800` prints `RESULT PASS`, squash-merge
   with `gh pr merge <n> --squash --delete-branch` (unless the owner reserves
   the merge).

The orchestrator creates issues, spawns one worker per issue, checks that
branches do not collide on hot files, and does not implement the slice itself.
A worker never spawns another worker, never touches another PR, and never
pushes directly to `main`.

## Review contract

Reviews are requested by commenting `@codex review` on the PR and evaluated
against `chatgpt-codex-connector` (stripping `[bot]`, overridable via `REVIEWER`
env). `tools/pr-ready.mjs` checks the newest `codex-review-state:v1` JSON
payload (`code_review` / `security_review` / root -> `commit_sha`, `status`,
`has_unresolved_findings`) with fallback to `Reviewed commit: <sha>`:

```text
<!-- codex-review-state:v1 {"code_review":{"commit_sha":"<head SHA>","status":"completed","has_unresolved_findings":false}} -->
```

Pending statuses (`queued`, `in_progress`, `pending`) wait under `--wait`. A
stale `commit_sha`, `has_unresolved_findings: true`, non-success status, or
malformed newest marker fails the gate. The gate never writes the marker;
`chatgpt-codex-connector` does.

## PR readiness and evidence

`tools/pr-ready.mjs` is the merge gate for the current head commit:

```text
node tools/pr-ready.mjs <pr> --metadata     # base, evidence, size, close, text
node tools/pr-ready.mjs <pr> --wait 1800    # also ci, review, threads
```

`RESULT PASS` is the only merge signal. A PR that changes source must include a
`Demo:` line (`<command> -> <observed result>`) and, when net-additive, non-empty
`Reuses:` and `Removes:` lines (`Reuses: nothing existing` must name the search
terms and paths searched). Backticked `Closes #N` fails the gate.

## Model and effort routing

Default routing for `agy` sessions (see `.agents/skills/model-routing/SKILL.md`;
update only from measured billing/quota records):

| Role | Model | Effort | Notes |
|---|---|---|---|
| Orchestrator / RFC author | `gemini-4-neon-high` | `high` | Owner's choice; strong tier prevents compounding slice errors |
| Routine slice worker | `gemini-4-hydrogen-high` | `high` | Cheap/fast tier; head-bound gate catches mistakes |
| Read-only reviewer | `gemini-4-hydrogen-xhigh` | `xhigh` | Independent read-only session; verdict bound to head SHA |
| Escalation | `gemini-4-neon-high` | `high` | For stalled workers or multi-round slices |
| Background side observer (`observerModel`) | `gemini-4-hydrogen-low` | `low` | Default in `src/settings.mjs` |

Measured metrics (`costPerSlice`, `avgReviewRounds`) remain unmeasured until
recorded from slice billing/quota logs.

## Anti-entropy

- Search existing helpers (`src/lib.mjs`, `src/storage.mjs`, `src/observer.mjs`,
  `src/settings.mjs`) before adding new ones.
- Never copy code from unrelated repositories or commit local user paths,
  session IDs, transcripts, or credentials.
- Update `README.md`, `AGENTS.md`, and `HANDOFF.md` whenever commands, test
  counts, or architecture change.
