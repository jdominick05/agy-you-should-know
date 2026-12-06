// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test"
import assert from "node:assert/strict"
import {
  MAX_EXPLANATION_CHARS,
  MAX_LINE_CHARS,
  MEMORY_ENTRY_CHARS,
  TAG_HEADS_UP,
  TAG_YOU_SHOULD_KNOW,
  YSK_MARKER_PREFIX,
  buildTranscriptFromJsonl,
  inScope,
  memoryEntry,
  memoryEntryKey,
  noteKey,
  parseNote,
  parseTranscriptJsonl,
  unwrapUserRequest,
} from "../src/lib.mjs"

test("parseNote handles none, empty, unparsable, and punctuation-only inputs", () => {
  assert.equal(parseNote(""), null)
  assert.equal(parseNote("   \n  "), null)
  assert.equal(parseNote("learn: none"), null)
  assert.equal(parseNote("learn: None."), null)
  assert.equal(parseNote("learn: n/a"), null)
  assert.equal(parseNote("learn: nothing to report"), null)
  assert.equal(parseNote("just some random commentary"), null)
  assert.equal(parseNote("learn: ..."), null)
  assert.equal(parseNote("learn: ---!!!???"), null)
  assert.equal(parseNote('learn: ""'), null)
})

test("parseNote parses valid Form 2 notes, inline tags, fences, and quotes", () => {
  const standard = parseNote([
    "learn: The mock hides a missing null check in auth",
    "tag: Heads up",
    "explain:",
    "**Mock masks null check**",
    "- The test stubs validateToken.",
    "- Real callers pass undefined.",
  ].join("\n"))
  assert.deepEqual(standard, {
    line: "The mock hides a missing null check in auth.",
    tag: TAG_HEADS_UP,
    explanation: "**Mock masks null check**\n- The test stubs validateToken.\n- Real callers pass undefined.",
  })

  const inline = parseNote(
    'learn: "Cache keys omit tenant id" tag: heads-up explain: **Shared cache key** Requests collide.',
  )
  assert.deepEqual(inline, {
    line: "Cache keys omit tenant id.",
    tag: TAG_HEADS_UP,
    explanation: "**Shared cache key** Requests collide.",
  })

  const fenced = parseNote([
    "```markdown",
    "\x1b[31mlearn: Migrations run in autocommit mode.\x1b[0m",
    "tag: You should know",
    "explain:",
    "**No rollback on partial migration**",
    "A failed second statement leaves the first applied.",
    "```",
  ].join("\n"))
  assert.deepEqual(fenced, {
    line: "Migrations run in autocommit mode.",
    tag: TAG_YOU_SHOULD_KNOW,
    explanation:
      "**No rollback on partial migration**\nA failed second statement leaves the first applied.",
  })

  const defaultTag = parseNote("learn: Retries reuse the same idempotency key.")
  assert.deepEqual(defaultTag, {
    line: "Retries reuse the same idempotency key.",
    tag: TAG_YOU_SHOULD_KNOW,
  })
})

test("parseNote bounds long lines and explanations", () => {
  const longLearn = "word ".repeat(80)
  const longExplain = "x".repeat(MAX_EXPLANATION_CHARS + 200)
  const parsed = parseNote(`learn: ${longLearn}\ntag: You should know\nexplain:\n${longExplain}`)
  assert.ok(parsed)
  assert.ok(parsed.line.length <= MAX_LINE_CHARS)
  assert.ok(parsed.line.endsWith("\u2026"))
  assert.equal(parsed.explanation.length, MAX_EXPLANATION_CHARS)
  assert.ok(parsed.explanation.endsWith("\u2026"))
})

test("noteKey normalizes case, whitespace, and trailing punctuation", () => {
  assert.equal(
    noteKey("  Cache   Keys Omit Tenant Id..."),
    "cache keys omit tenant id",
  )
  assert.equal(noteKey("Same topic?!"), noteKey("same   topic\u2026"))
})

test("memoryEntry and memoryEntryKey format and cap entries", () => {
  assert.equal(memoryEntry(null), "")
  assert.equal(memoryEntry({ line: "   " }), "")
  assert.equal(
    memoryEntry({ tag: TAG_HEADS_UP, line: "First   line" }),
    "Heads up: First line",
  )
  const longLine = "a".repeat(200)
  const entry = memoryEntry({ tag: TAG_YOU_SHOULD_KNOW, line: longLine })
  assert.equal([...entry].length, MEMORY_ENTRY_CHARS)
  assert.ok(entry.startsWith("You should know: "))
  assert.ok(entry.endsWith("\u2026"))
  assert.equal(memoryEntryKey("Heads up: Cache key omits tenant!"), "cache key omits tenant")
})

test("inScope handles Windows paths, allowlist, and exclude rules", () => {
  assert.equal(inScope(undefined, { projects: [], exclude: [] }), true)
  assert.equal(inScope(undefined, { projects: ["C:\\Work"], exclude: [] }), false)

  assert.equal(
    inScope("C:\\Users\\Dev\\Project\\sub", {
      projects: ["c:/users/dev/project/"],
      exclude: [],
    }),
    true,
  )
  assert.equal(
    inScope("C:\\Users\\Dev\\ProjectTwo", {
      projects: ["C:\\Users\\Dev\\Project"],
      exclude: [],
    }),
    false,
  )
  assert.equal(
    inScope("C:\\Users\\Dev\\Project\\secret", {
      projects: ["C:\\Users\\Dev\\Project"],
      exclude: ["c:/users/dev/project/secret"],
    }),
    false,
  )
  assert.equal(
    inScope("D:\\Other\\Repo", {
      projects: [],
      exclude: ["D:\\Blocked"],
    }),
    true,
  )
  assert.equal(
    inScope("D:\\Blocked\\Repo", {
      projects: [],
      exclude: ["D:\\Blocked"],
    }),
    false,
  )
})

test("unwrapUserRequest extracts USER_REQUEST and strips metadata blocks", () => {
  const wrapped = [
    "<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>",
    "<USER_REQUEST>",
    "  /ysk status  ",
    "</USER_REQUEST>",
  ].join("\n")
  assert.equal(unwrapUserRequest(wrapped), "/ysk status")

  const metadataOnly = [
    "<ADDITIONAL_METADATA>meta</ADDITIONAL_METADATA>",
    "<USER_SETTINGS_CHANGE>change</USER_SETTINGS_CHANGE>",
    "Fix the bug",
  ].join("\n")
  assert.equal(unwrapUserRequest(metadataOnly), "Fix the bug")
})

test("parseTranscriptJsonl parses entries, counts assistant turns, and tracks last user step", () => {
  const jsonl = [
    "",
    "not-json",
    JSON.stringify({ source: "USER_EXPLICIT", type: "USER_INPUT", step_index: 0, content: "Hi" }),
    JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", content: "   " }),
    JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", content: "Hello!" }),
    JSON.stringify({ source: "MODEL", type: "GENERIC", content: "Internal generic" }),
    JSON.stringify({ source: "USER_EXPLICIT", type: "USER_INPUT", step_index: 4, content: "Next" }),
    JSON.stringify({
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      content: "",
      tool_calls: [{ name: "read_file", args: { path: "a.js" } }],
    }),
  ].join("\n")

  const parsed = parseTranscriptJsonl(jsonl)
  assert.equal(parsed.entries.length, 6)
  assert.equal(parsed.assistantCount, 2)
  assert.equal(parsed.lastUserStepIndex, 4)
})

test("buildTranscriptFromJsonl includes tool calls, skips YSK markers and MODEL|GENERIC, and truncates", () => {
  const jsonl = [
    JSON.stringify({
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      content: "<USER_REQUEST>Check auth</USER_REQUEST>",
    }),
    JSON.stringify({
      source: "SYSTEM",
      type: "SYSTEM_MESSAGE",
      content: `${YSK_MARKER_PREFIX}abc-->\nPrevious note`,
    }),
    JSON.stringify({
      source: "SYSTEM",
      type: "SYSTEM_MESSAGE",
      content: "Compaction summary kept",
    }),
    JSON.stringify({
      source: "MODEL",
      type: "GENERIC",
      content: "Should be skipped",
    }),
    JSON.stringify({
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      content: "Reading file now.",
      tool_calls: [{ name: "read_file", args: { path: "src/auth.js", detail: "x".repeat(500) } }],
    }),
  ].join("\n")

  const text = buildTranscriptFromJsonl(jsonl)
  assert.match(text, /^USER:\nCheck auth/)
  assert.match(text, /SESSION NOTE:\nCompaction summary kept/)
  assert.match(text, /ASSISTANT:\nReading file now\.\n\[tool read_file\]/)
  assert.doesNotMatch(text, /Previous note/)
  assert.doesNotMatch(text, /Should be skipped/)
  assert.ok(text.includes("\u2026"))

  const bigJsonl = Array.from({ length: 40 }, (_, i) =>
    JSON.stringify({
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      content: `Turn ${i}: ` + "z".repeat(400),
    }),
  ).join("\n")
  const truncated = buildTranscriptFromJsonl(bigJsonl, { maxChars: 2000 })
  assert.ok(truncated.includes("[... middle of session omitted ...]"))
  assert.ok(truncated.includes("Turn 0:"))
  assert.ok(truncated.includes("Turn 39:"))
})
