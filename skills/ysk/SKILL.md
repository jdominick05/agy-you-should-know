---
name: ysk
description: >-
  View or change You should know side-observer settings, or act on pending
  notes (preview, read, useful, ask, known, not-useful, dismiss, check).
disable-model-invocation: true
---

# You should know (`/ysk`)

The `you-should-know` plugin's `PreInvocation` hook normally executes `/ysk`
commands before the model is invoked and injects the result as a system message.

Follow these rules in order:

1. If a system message in this turn already states that `/ysk` was executed by
   the plugin hook, **do NOT call any tools** — reply with the provided output
   verbatim and nothing else.
2. Otherwise (if no pre-executed output is present), call the
   `you_should_know_command` MCP tool (server `you-should-know_ysk`) with `args`
   set to everything the user typed after `/ysk` (empty string `""` if none),
   and return the tool's output verbatim without extra commentary (unless it asks
   you to explain or triage a note).
