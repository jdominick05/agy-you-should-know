# agy-you-should-know

A CLI side observer plugin for Antigravity (`agy`) that quietly watches your coding sessions and surfaces **one thing you might have missed** — a hidden tradeoff, a questionable claim, a subtle bug, or a state dependency — without interrupting your flow.

Most checks say `learn: none`. When a check finds something worth knowing, it appears in your stacked `statusLine` and can be viewed with `/ysk read`.

## Quickstart

Requirements:
- Node.js `>= 20` (zero external npm dependencies)
- Antigravity CLI (`agy`)

Validate and install the plugin:

```bash
npm run validate
npm run install:plugin
```

`npm run install:plugin` runs:
1. `agy plugin validate --strict .`
2. `agy plugin install .`
3. Configures a stacked `statusLine` entry in `~/.gemini/antigravity-cli/settings.json` pointing to `scripts/statusline.mjs` (preserving all existing keys).

Installer flags:
- `node scripts/install.mjs --dry-run` — validate and preview changes without installing or modifying `settings.json`.
- `node scripts/install.mjs --no-statusline` — install the plugin without touching `settings.json`.

## `/ysk` Commands

`/ysk` commands are executed immediately in the `PreInvocation` hook and printed verbatim (while `/ysk useful` and `/ysk ask` hand the note to the main agent):

### Note actions
- `/ysk read` — show the pending note for the current conversation
- `/ysk check` — run an immediate observer check right now
- `/ysk useful [question]` — record positive feedback, clear the pending note, and ask the main agent to explain/apply it
- `/ysk ask [question]` — clear the pending note and ask the main agent about it (neutral feedback)
- `/ysk known` — mark the topic as already known so it is not offered again
- `/ysk not-useful` — clear the pending note and record a negative example
- `/ysk dismiss` — clear the pending note neutrally without recording feedback

### Settings & status
- `/ysk` — show effective settings, checks used, and any pending note
- `/ysk help` — list all `/ysk` commands
- `/ysk memory` — show counts for `useful`, `dismissed`, `known`, and `seen`
- `/ysk enabled on|off` — enable or disable background observer checks
- `/ysk afk on|off` — toggle AFK mode
- `/ysk observerModel <model-slug|session>` — set the side observer model (default `gemini-4-hydrogen-low`, or `session` to use the active conversation's model)
- `/ysk every <2-100>` — assistant-message interval between checks after `minMessages` (default `6`)
- `/ysk minMessages <2-100>` — minimum assistant messages before the first check (default `8`)
- `/ysk maxChecks <0-200>` — maximum checks per session (`0` = unlimited, default `0`)
- `/ysk transcript <8000-200000>` — max transcript characters sent to the observer (default `60000`)
- `/ysk projects add|remove|set <absolute path>` — restrict checks to specific project roots
- `/ysk exclude add|remove|set <absolute path>` — exclude specific project roots
- `/ysk reset [key|all]` — reset one setting or all setting overrides to built-in defaults
- `/ysk reset memory` — clear `useful` and `dismissed` feedback examples (`known` and `seen` remain)

## Stacked `statusLine` Setup

By default, `scripts/install.mjs` configures `~/.gemini/antigravity-cli/settings.json` with:

```json
"statusLine": {
  "type": "command",
  "command": "node <installed-plugin-path>/scripts/statusline.mjs",
  "stack_with_default": true
}
```

When idle, `statusline.mjs` shows a subtle dim indicator (`◌ YSK · watching · /ysk` or `◌ YSK · N checks (no note) · /ysk`). While a background check is running it shows `◌ YSK · checking…`, and when a note is ready it shows a single-line colored indicator (`Heads up` in amber, `You should know` in cyan) with quick `/ysk` hints (use `/ysk read` to view the full explanation).

## AFK Mode

Enable AFK mode with `/ysk afk on`. Instead of spawning a detached background worker and waiting for your next prompt, the `Stop` hook runs the observer check synchronously when a turn finishes (`NO_TOOL_CALL`, `fullyIdle: true`) and, if a note is found, returns `{ decision: "continue", reason: ... }` so the main agent immediately triages the note using the `you_should_know_mark_known` and `you_should_know_feedback` MCP tools.

## Privacy & Cost Notes

- **Local-only state**: Settings, session cadence, pending notes, and feedback memory live locally under `~/.gemini/antigravity-cli/plugin-data/you-should-know` (override with `YSK_DATA_DIR`). Nothing is uploaded or used for training.
- **No leaked paths or secrets**: `/ysk` status output never exposes machine paths, and `observer.log` records only concise operational events (never transcripts or secrets).
- **Model cost & recursion guard**: Background checks default to the lightweight `gemini-4-hydrogen-low` model via `agy --agent ysk-observer` (stateless, tool-free) with `YSK_INTERNAL=1` set so hooks and nested checks never recurse. If an explicit `observerModel` fails, the check fails closed without silently falling back to an expensive session model.

## Running Tests

```bash
npm test
```

Runs the `node:test` suite covering pure helpers, cross-process leases, settings parsing, observer cadence/dedupe, hook & statusline subprocesses, and the stdio MCP server.
