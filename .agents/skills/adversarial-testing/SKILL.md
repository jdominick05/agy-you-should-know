---
name: adversarial-testing
description: >-
  Use when writing tests that try to break a component on purpose — not to
  confirm the shapes it already handles. Finds panics, wrong results, and
  silent fallbacks, then adds a regression test and fixes or refuses the shape.
---

# Try to break it

A normal test confirms a shape the code handles. An adversarial test asks:
**what shape does this component accept and then get wrong?** The output is a
minimised case that fails the oracle, a regression test, and a fix (or a named
refusal).

## Method

1. **Pick the component and its invariants.** For `agy-you-should-know`:
   - `hook-pre-invocation.mjs` never emits `metadata` fields that crash `agy`
     proto scrubbing, and never re-runs the same turn twice.
   - `hook-stop.mjs` always exits `0` cleanly without hanging on Windows, and
     never recurses when `YSK_INTERNAL=1`.
   - `parseNote` / `buildTranscriptFromJsonl` never crash on truncated JSONL,
     malformed UTF-8/ANSI escapes, or wrapped labels, and always respect
     `maxTranscriptChars`.
   - `storage.mjs` / `lease.mjs` never drop concurrent feedback or `known`
     entries under contention.
2. **Enumerate the boundary.** Empty, zero, one, last, truncated, malformed JSON,
   BOM-prefixed JSON, concurrent writes, Windows paths vs POSIX paths, explicit
   model failure.
3. **Construct each case by hand.** Zero private data or real transcripts.
4. **Use a real oracle.** `agy plugin validate`, subprocess exit codes/stdout,
   schema invariants, or explicit error messages.
5. **Minimise, add a regression test, and fix or refuse cleanly.** Never leave
   a failing or skipped test.

## Scope

- One component per issue, labelled `adversarial`.
- Deterministic boundary cases first.
- All test cases reproducible offline from the repository.
