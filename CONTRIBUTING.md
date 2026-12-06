# Contributing

Read [AGENTS.md](AGENTS.md) first. Work is one issue per slice and one PR per
issue; direct pushes to `main` are blocked by the branch ruleset.

## Issues and pull requests

- **Bug reports** with a minimal reproduction are welcome. Include your `agy`
  and plugin versions, `node -v`, sanitized `/ysk` settings, and the smallest
  reproduction input or log excerpt (with any secrets or machine paths removed).
- **Pull requests** should reference an issue (`Closes #N` in plain text) and
  keep one issue per branch and PR.

## Versioning

While the package is pre-1.0:

- a feature release bumps the minor (`0.1.0` -> `0.2.0`);
- a fix or docs-only release bumps the patch (`0.1.0` -> `0.1.1`);
- a major release is `1.0.0` and later `x.0.0`.

Do not ship a feature in a patch release. Keep `package.json` and `plugin.json`
versions in sync.

## Before opening a PR

Run the full local gate:

```text
npm test
node scripts/demo.mjs
node tools/validate-plugin.mjs
node tools/pr-ready.mjs --self-test
node tools/privacy-scan.mjs --self-test
node tools/privacy-scan.mjs .
```

Open the PR with plain `Closes #N`, a `Demo:` line (`<command> -> <observed result>`),
and `Reuses:` / `Removes:` when additions exceed deletions. Request a review on
the head by commenting `@codex review` (`chatgpt-codex-connector`) and merge only
when `node tools/pr-ready.mjs <n> --wait 1800` prints `RESULT PASS`.

## Scope of a slice

Keep one issue, one branch, one PR. Do not commit local plugin-data files,
transcripts, machine paths, or secrets. Keep contributor-only `.agents/` and
`tools/` files out of the runtime plugin bundle (`plugin.json`, `hooks.json`,
`mcp_config.json`, `agents/`, `skills/`, `src/`, `scripts/`).
