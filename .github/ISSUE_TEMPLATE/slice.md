---
name: Slice
about: One agent-sized slice with acceptance, verification and evidence
title: ""
labels: slice
---

## Goal

<!-- One paragraph: what becomes true. -->

## Acceptance

- [ ] The behaviour is implemented, or the shape is refused with a named error.
- [ ] A test or demo proves it by readback (not "probably right").
- [ ] Any new end-to-end demo step is exercised in `scripts/demo.mjs` and CI in the same PR.
- [ ] `AGENTS.md`, `HANDOFF.md`, and the test count are updated if they changed.

## Design slice?

<!-- If this changes an invariant, introduces a new cross-cutting mechanism,
or has already gone three review rounds without converging, stop and write a
short RFC first: problem, invariants, chosen design, rejected alternatives,
refusal cases. Merge the RFC before the code. -->

## Verification

<!-- Exact commands and the expected output. -->

```text
npm test
node scripts/demo.mjs
node tools/validate-plugin.mjs
node tools/privacy-scan.mjs .
```

## Out of scope

<!-- What this issue deliberately does not do, so the next one is clear. -->

## Notes

<!-- Traps, decisions, or anything the next issue should know. -->
