Closes #

## What changed

<!-- One paragraph. -->

## Evidence

```text
Demo:
Reuses:
Removes:
```

`Demo:` is the command and the observed result, for example
`node scripts/demo.mjs -> RESULT demo ok`. If additions exceed deletions,
`Reuses:` and `Removes:` are required; `Reuses: nothing existing` must name the
terms and paths searched. `Coverage:` is optional because this project does not
measure coverage.

## Verification

- [ ] `npm test` passes (27 tests)
- [ ] `node scripts/demo.mjs` prints `RESULT demo ok`
- [ ] `node tools/validate-plugin.mjs` prints `RESULT PASS`
- [ ] `node tools/privacy-scan.mjs .` is clean
- [ ] `node tools/pr-ready.mjs --self-test` prints `RESULT PASS`
- [ ] `node tools/privacy-scan.mjs --self-test` prints `RESULT PASS`

## Review

- [ ] `@codex review` (`chatgpt-codex-connector`) completed on the head (`codex-review-state:v1` or `Reviewed commit: <head SHA>`, `has_unresolved_findings: false`)
- [ ] Every finding is fixed with a test, or refused with a reason
- [ ] A `Reuses: nothing existing` claim names the search terms and paths
- [ ] Every review thread is resolved
- [ ] `node tools/pr-ready.mjs <n> --wait 1800` printed `RESULT PASS`
