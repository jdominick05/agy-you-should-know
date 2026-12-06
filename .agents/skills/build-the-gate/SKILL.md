---
name: build-the-gate
description: >-
  Contract and self-test requirements for the head-bound PR gate
  (tools/pr-ready.mjs) and privacy scan (tools/privacy-scan.mjs).
---

# Build the gate

`tools/pr-ready.mjs` answers "is this pull request ready to merge?" for the
**current head commit**.

## Interface

```text
node tools/pr-ready.mjs <pr-number> [--wait SECONDS] [--metadata] [-R OWNER/REPO] [--self-test]
```

- `--metadata` runs only the text/body checks (`base`, `evidence`, `size`,
  `close`, `text`) so CI can check PR metadata before a review exists.
- `--wait` polls while only `ci` and `review` are pending, every 30 seconds,
  never past the bound, and never on a failure.
- Read-only against GitHub (`gh` CLI); exits `0` pass, `1` fail, `2` error.

## A pass means all of these

1. **Base:** Open PR targeting `main`, not draft, no merge conflict.
2. **CI on the head:** Every required check (`test`, `pr-metadata`, `privacy`)
   completed with `success` on the current head SHA.
3. **Review on the head:** Latest `codex-review-state:v1` comment/review from
   `chatgpt-codex-connector` (stripping `[bot]`, overridable via `REVIEWER`;
   with `Reviewed commit: <sha>` fallback) names the exact head SHA with a
   success status (`completed` / `success`) and `has_unresolved_findings: false`.
4. **Threads:** Zero unresolved review threads.
5. **Evidence:** Non-empty `Demo: <command> -> <observed result>`.
6. **Size:** When additions exceed deletions, non-empty `Reuses:` and
   `Removes:` lines (`Reuses: nothing existing` must name the search terms and
   paths searched).
7. **Close:** Plain-text `Closes #N` (never backticked).
8. **Text:** No secrets, machine paths, session links/IDs, or private terms in
   PR title, body, or commit headlines.

## Required self-test (mandatory)

`node tools/pr-ready.mjs --self-test` must reproduce all nine core cases offline:

| Case | Expected result |
|---|---|
| Clean PR, review on head, all checks green, threads resolved | `RESULT PASS` |
| Review names an older commit | `RESULT FAIL review: ...` |
| Pending review status (`queued` / `in_progress` / `pending`) | `RESULT FAIL review: ...` (`PENDING` under `--wait`) |
| Unresolved findings (`has_unresolved_findings: true`) | `RESULT FAIL review: ...` |
| One unresolved review thread | `RESULT FAIL threads: 1 unresolved` |
| Missing `Demo:` line | `RESULT FAIL evidence: missing Demo` |
| Net-additive PR without `Reuses:`/`Removes:` | `RESULT FAIL size: ...` |
| `Closes #N` in backticks | `RESULT FAIL close: ...` |
| A required check missing on the head | `RESULT FAIL ci: missing <check>` |

## Privacy scan (`tools/privacy-scan.mjs`)

```text
node tools/privacy-scan.mjs [DIR]
node tools/privacy-scan.mjs --refs
node tools/privacy-scan.mjs --digest TERM
node tools/privacy-scan.mjs --self-test
```

Reports `path:line category` (never the matched value). Exits `0` clean, `1`
hit, `2` error. Run `--refs` before any visibility change.
