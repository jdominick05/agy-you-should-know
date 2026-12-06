---
name: pr-ready
description: >-
  Use before calling a pull request ready or merging it, after every push, and
  instead of polling CI or the reviewer by hand. Binds CI and the review
  verdict to the head commit and checks unresolved threads.
---

# Is this pull request ready?

A pull request is ready when `node tools/pr-ready.mjs N --wait 1800` prints
`RESULT PASS` for its **current head commit**. The script only reads GitHub;
it changes and posts nothing.

## Steps

1. Before the first push, run the local gate (`npm test`, `node scripts/demo.mjs`,
   `node tools/validate-plugin.mjs`, `node tools/privacy-scan.mjs .`) on the
   branch tip.
2. After opening the PR and after every push:

   ```text
   node tools/pr-ready.mjs N
   ```

3. Clear each `FAIL` line, then run it again.

   | Line | Meaning | Next |
   |---|---|---|
   | `ci` | a check failed on the head | read the failing job's log, fix, push |
   | `review: last reviewed commit X, head is Y` | the reviewer saw an older commit | request a new `agent-review:v1` review on head `Y` |
   | `review: findings open` | a finding stands on the head | fix it or answer in its thread, then ask again |
   | `threads: N unresolved` | the branch rules refuse the merge | reply with the fixing commit or the reason, then resolve |
   | `evidence` | no `Demo:` line with observed result | add `<command> -> <observed result>` |
   | `size` | net-additive without `Reuses:`/`Removes:` | say what it extends and what it removed; "nothing existing" must name the search terms and paths |
   | `close` | missing or backticked `Closes #N` | use plain text `Closes #N` |
   | `text` | a machine path, session link, or private term | reword it |
   | `base` | wrong target, draft, or conflict | fix the target or rebase |

4. Wait with a bound:

   ```text
   node tools/pr-ready.mjs N --wait 1800
   ```

   It returns as soon as nothing is pending, on the first failure, or at the
   bound. Done when it prints `RESULT PASS`.

5. Merge only on `RESULT PASS`:
   `gh pr merge N --squash --delete-branch`.

## Configuration

`tools/pr-ready.mjs` checks:

- `ALLOWED_BASES`: `["main"]`
- `REQUIRED_CHECKS`: `["test", "pr-metadata", "privacy"]`
- `REVIEW_MARKER`: `"agent-review:v1"` (or native GitHub `APPROVED` on the head)

`--metadata` runs only `base`, `evidence`, `size`, `close`, and `text`; CI runs
it on every pull request.
