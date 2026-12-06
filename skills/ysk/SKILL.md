---
name: ysk
description: >-
  View or change You should know side-observer settings, or act on pending
  notes (read, useful, ask, known, not-useful, dismiss, check).
disable-model-invocation: true
---

# You should know (`/ysk`)

Normally `/ysk` commands are handled directly by the `you-should-know` plugin's
`PreInvocation` hook without consuming model tokens.

If this skill invocation reached the model directly:

1. Call the `you_should_know_command` MCP tool (server `you-should-know_ysk`)
   with `args` set to everything the user typed after `/ysk` (empty string `""`
   if none).
2. Return the tool's output verbatim to the user without adding extra commentary,
   unless the tool returns a prompt asking you to explain or triage a note.
