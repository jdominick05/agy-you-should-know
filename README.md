# You should know, for Antigravity CLI

[![license](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)
[![CI](https://github.com/jdominick05/agy-you-should-know/actions/workflows/ci.yml/badge.svg)](https://github.com/jdominick05/agy-you-should-know/actions/workflows/ci.yml)

A side observer plugin for the Antigravity CLI (`agy`). While you work, it
quietly watches the session in the background and occasionally surfaces **one
thing you might have missed**: a hidden tradeoff, a result that looks right but
isn't, or a consequence that is easy to lose in a long run.

Pending notes sit in local storage and surface in your stacked `statusLine` bar,
staying out of the main agent's context until you read or act on one with
`/ysk read`, `/ysk useful`, or `/ysk ask`.

> CLI port of [jdominick05/opencode-you-should-know](https://github.com/jdominick05/opencode-you-should-know),
> adapted for `agy` hooks, `statusLine`, and stdio MCP with zero external npm
> dependencies. This plugin is installed from GitHub (not hosted on npm).

## Early access (pre-1.0)

> **Early access (pre-1.0).** This is pre-release software: options, persisted
> state, and behavior may change without notice between `0.x` releases. There is
> no compatibility, support, or response-time guarantee.

See [Not available until 1.0.0](#not-available-until-100) for what is
deliberately deferred.

## Quick start

**Requirements:**
- Node.js `>= 20` (zero external npm dependencies)
- Antigravity CLI (`agy`), already authenticated

Clone from GitHub and run the installer:

```bash
git clone https://github.com/jdominick05/agy-you-should-know.git
cd agy-you-should-know
node scripts/install.mjs
```

`node scripts/install.mjs` validates the plugin bundle, installs it into
`~/.gemini/config/plugins/you-should-know` via `agy plugin install`, and adds a
stacked `statusLine` entry to `~/.gemini/antigravity-cli/settings.json`
(preserving all existing settings).

Installer options:
- `node scripts/install.mjs --dry-run` — validate and preview changes without installing or editing `settings.json`.
- `node scripts/install.mjs --no-statusline` — install the plugin only without configuring `statusLine`.

Prefer installing directly with `agy`? You can run `agy plugin install https://github.com/jdominick05/agy-you-should-know` and add the `statusLine` block yourself (see [Stacked status bar](#stacked-status-bar)).

The first background check runs at the end of a turn after `8` assistant
messages, then every `6` assistant messages.

### Recommended setup

Once installed, scope the observer in any `agy` chat using `/ysk`:

```text
/ysk projects add /path/to/your/repo
/ysk transcript 20000
/ysk observerModel gemini-4-hydrogen-low
```

- `projects` is an allowlist: sessions outside it are skipped before the
  transcript is read. Leave it empty to observe every workspace.
- `transcript` (`maxTranscriptChars`) caps how many characters of the flattened
  transcript are sent to the observer.
- `observerModel` defaults to `gemini-4-hydrogen-low` so a frontier coding
  session uses a lightweight model for background checks. Set it to `session`
  to inherit each conversation's active model instead.

## What you get

### Stacked status bar

When `statusLine` is enabled, a compact bar stacks beneath `agy`'s built-in
status bar:

- `○ ysk · watching · /ysk` — idle, waiting for the `minMessages` threshold.
- `○ ysk · 3 checks · /ysk` — checks have run and returned `learn: none`.
- `○ ysk · off · /ysk enabled on` — observer paused via `/ysk enabled off`.
- `◐ ysk · checking…` — a background observer check is currently running with a soft cyan indicator.
- Rounded multi-line card (`● Heads up` in warm amber or `● You should know` in cool cyan) — displays the full wrapped headline, formatted explanation (capped gracefully with `… /ysk read` if long), and scannable `/ysk` action hints right beneath the prompt.

To configure `statusLine` manually in `~/.gemini/antigravity-cli/settings.json`:

```json
"statusLine": {
  "type": "command",
  "command": "node ~/.gemini/config/plugins/you-should-know/scripts/statusline.mjs",
  "stack_with_default": true
}
```

### Note actions and context safety

Pending notes stay out of the main conversation context while sitting in local
plugin storage (visible via the stacked `statusLine`). **Sending unrelated
prompts does not inject or clear a pending note.** Full note content only enters
main-agent context when you run `/ysk read`, `/ysk useful`, or `/ysk ask` (or
when `/ysk check` surfaces a new note). Commands that manage a note without
opening it (`/ysk known`, `/ysk not-useful`, and `/ysk dismiss`) still inject a
short verbatim confirmation line in the `PreInvocation` hook so the CLI echoes
the result, without injecting the full explanation.

When the status bar shows a note, you choose what happens next:

- `/ysk read` — print the full note and plain-language explanation via a verbatim `PreInvocation` `systemMessage` (enters main-agent context; leaves the note pending).
- `/ysk useful [question]` — clear the note, record a positive feedback example, and inject the note for the main agent to explain or act on.
- `/ysk ask [question]` — clear the note and inject the note for the main agent **neutrally** (records no feedback, useful when verifying a suspect note).
- `/ysk known` — record the topic as already known so the observer stops offering it (echoes a short one-line confirmation via `PreInvocation`).
- `/ysk not-useful` — clear the note and record a negative example (echoes a short one-line confirmation via `PreInvocation`).
- `/ysk dismiss` — clear the note **neutrally** without recording feedback (echoes a short one-line confirmation via `PreInvocation`).
- `/ysk preview [heads-up|ysk]` — seed a sample pending note card (`sample: true`) for the current conversation so you can see and test the card immediately without recording anything in `seen`, `known`, `feedback`, `checks`, or `ignored`.
- `/ysk check` — force an observer check on the current session right now (injects the note card via `PreInvocation` if one is surfaced).

### Bounded feedback memory

The observer learns only from explicit verdicts (`/ysk useful`, `/ysk not-useful`,
and AFK tool calls)—never from neutral actions (`/ysk ask`, `/ysk dismiss`).
It stores up to `12` useful and `12` not-useful examples (`tag: line`, capped at
`120` characters), plus up to `50` `known` and `50` `seen` topics. Those bounded
examples are included in future observer prompts under "prefer similar" and
"avoid similar". Nothing is trained or sent to any external memory service; clear
the examples anytime with `/ysk reset memory`.

## How it decides

1. At the end of a turn (`Stop` hook with `terminationReason: "NO_TOOL_CALL"` and
   `!continuationActive`), the hook spawns a detached background worker
   (`scripts/worker.mjs`) and exits immediately so your `agy` prompt stays
   responsive. Checks still run when swarms or background tasks are active.
2. The worker skips the session if:
   - the observer is disabled (`enabled: false`),
   - the workspace is outside `projects` or inside `exclude`,
   - a check lease for the conversation is already held,
   - a pending note is already waiting,
   - fewer than `minMessages` assistant messages exist (default `8`),
   - fewer than `every` new assistant messages arrived since the last check (default `6`),
   - a positive `maxChecks` cap has been reached (default `0` = unlimited), or
   - ignored-note backoff is active (after more than `2` `not-useful` verdicts).
   If context compaction shrinks the transcript below the stored `lastAssistant`
   count, the cadence mark resets to `0`.
3. It flattens `transcript.jsonl` (`USER_INPUT`, `PLANNER_RESPONSE` with tool
   names/args, and non-YSK `SYSTEM_MESSAGE` steps, skipping raw `MODEL|GENERIC`
   tool blobs) up to `maxTranscriptChars`, keeping the opening task and the
   most recent turns.
4. It runs a stateless, tool-free `agy` call (`--agent ysk-observer`,
   `--input-format stream-json`, `--disable-slash-commands`, `YSK_INTERNAL=1`)
   in an isolated working directory (`observer-cwd`) so project rules and tools
   never load and hooks never recurse.
5. It parses `learn: none` (silent) or `learn:` / `tag:` / `explain:` (one note),
   dedupes against `seen` and `known`, and stores the pending note.

## Configuration

| Option | Default | What it does |
|---|---:|---|
| `enabled` | `true` | Turn background checks on or off. |
| `afk` | `false` | Hand each new note synchronously to the main agent to triage while you are away. |
| `observerModel` | `"gemini-4-hydrogen-low"` | Model slug for the side call, or `"session"` to inherit the active conversation's model. |
| `every` | `6` | New assistant messages between checks (`2`–`100`). |
| `minMessages` | `8` | Assistant messages before the first check (`2`–`100`). |
| `maxChecks` | `0` | Optional safety cap per session (`0` = unlimited, max `200`). |
| `maxTranscriptChars` | `60000` | Maximum transcript characters sent to the side model (`8000`–`200000`). |
| `projects` | `[]` | Absolute directory prefixes where checks may run. Empty allows all projects. |
| `exclude` | `[]` | Absolute directory prefixes to skip even when allowed. |

### `/ysk` command reference

```text
/ysk                                       show effective settings, checks used, and pending note
/ysk help                                  list all commands
/ysk memory                                show useful, dismissed, known, and seen counts

/ysk read                                  show the pending note for this conversation
/ysk preview [heads-up|ysk]                seed a sample note card without changing memory
/ysk check                                 run an observer check right now
/ysk useful [question]                     attach note to prompt, ask agent, record positive feedback
/ysk ask [question]                        attach note to prompt and ask agent (neutral)
/ysk known                                 mark pending note topic as known
/ysk not-useful                            clear pending note and record negative feedback
/ysk dismiss                               clear pending note neutrally

/ysk enabled on|off                        enable or disable background checks
/ysk afk on|off                            toggle AFK auto-triage mode
/ysk observerModel <model-slug|session>    set observer model slug or inherit session model
/ysk every <2-100>                         set check interval after minMessages
/ysk minMessages <2-100>                   set assistant-message threshold for first check
/ysk maxChecks <0-200>                     set per-session check cap (0 = unlimited)
/ysk transcript <8000-200000>              set max transcript characters
/ysk projects add|remove|set <abs path>    manage workspace allowlist
/ysk exclude add|remove|set <abs path>     manage workspace denylist
/ysk reset [key|all]                       reset one setting or all overrides to defaults
/ysk reset memory                          clear useful and dismissed examples (keeps known and seen)
```

Settings changes are stored locally in plugin data and override built-in
defaults immediately across sessions.

### AFK mode

Run `/ysk afk on` when stepping away. Instead of spawning a background worker
and holding a pending note for your return, the `Stop` hook runs the observer
synchronously when a turn ends and—if a note clears the bar—returns
`{"decision": "continue", "reason": ...}` so the main agent immediately triages
the note using the bundled MCP tools (`you_should_know_mark_known` and
`you_should_know_feedback`). Run `/ysk afk off` when you are back.

## Privacy

- Each check sends up to `maxTranscriptChars` of the flattened transcript plus
  bounded `seen`, `known`, `useful`, and `dismissed` lists to `agy` using
  `observerModel` (`gemini-4-hydrogen-low` by default, or `session`).
- `projects` and `exclude` are checked **before** `transcript.jsonl` is read.
- If an explicit `observerModel` fails, the check logs the error and exits
  without falling back to the session model.
- State and logs live locally under `~/.gemini/antigravity-cli/plugin-data/you-should-know`
  (override with `YSK_DATA_DIR`). `/ysk` status output never prints machine
  paths, and `observer.log` records concise status/skip entries only—never
  transcripts or secrets.

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `Statusline disabled after 30 consecutive failures` | Run `/statusline enable` in `agy` after updating. On Windows, paths without spaces should be unquoted in `statusLine.command` (`node C:/.../statusline.mjs`). |
| No notes showing up | Fewer than `8` assistant messages, `every` interval not reached, workspace excluded by `projects`/`exclude`, a note is already pending, `maxChecks` reached, or checks returned `learn: none`. Check `~/.gemini/antigravity-cli/plugin-data/you-should-know/observer.log`. |
| `agy plugin install` fails on Windows with file-in-use error | An open `agy` session locks the running MCP server directory. Run `node scripts/install.mjs` instead—it falls back to syncing updated files directly. |
| The agent modified files while you were away | `afk` mode is `on`. Run `/ysk afk off` when you return. |
| Feedback memory drifts | Run `/ysk memory` to check counts, or `/ysk reset memory` to clear `useful` and `dismissed` examples without losing `known` or `seen`. |

## Not available until 1.0.0

- **Changelog and GitHub Releases.** `HANDOFF.md` tracks the current state before `1.0.0`.
- **SemVer compatibility guarantees.** `0.x` releases may change options or storage formats.
- **Public roadmap or localization.** English only; fixes and updates are best effort.

## Development

```bash
npm test
node scripts/demo.mjs
node tools/validate-plugin.mjs
node tools/pr-ready.mjs --self-test
node tools/privacy-scan.mjs --self-test
node tools/privacy-scan.mjs .
```

Contributor workflow, PR gates, and current project state live in
[AGENTS.md](AGENTS.md), [CONTRIBUTING.md](CONTRIBUTING.md), and
[HANDOFF.md](HANDOFF.md).

## License

`AGPL-3.0-or-later`. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Ported from [jdominick05/opencode-you-should-know](https://github.com/jdominick05/opencode-you-should-know).
