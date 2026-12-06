// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test"
import assert from "node:assert/strict"
import {
  DEFAULT_OPTIONS,
  applyListChange,
  applyOverrides,
  formatChange,
  formatStatus,
  mergeSettings,
  normalizeModelSlug,
  parseCommand,
} from "../src/settings.mjs"

test("parseCommand handles empty, note actions, resets, and settings", () => {
  assert.deepEqual(parseCommand(""), { kind: "status" })
  assert.deepEqual(parseCommand("   "), { kind: "status" })
  assert.deepEqual(parseCommand("help"), { kind: "help" })
  assert.deepEqual(parseCommand("memory"), { kind: "memory" })
  assert.deepEqual(parseCommand("read"), { kind: "note_action", action: "read" })
  assert.deepEqual(parseCommand("show"), { kind: "note_action", action: "read" })
  assert.deepEqual(parseCommand("check"), { kind: "note_action", action: "check" })
  assert.deepEqual(parseCommand("useful"), { kind: "note_action", action: "useful" })
  assert.deepEqual(parseCommand("useful why does this happen?"), {
    kind: "note_action",
    action: "useful",
    extra: "why does this happen?",
  })
  assert.deepEqual(parseCommand("ask"), { kind: "note_action", action: "ask" })
  assert.deepEqual(parseCommand("ask check edge cases"), {
    kind: "note_action",
    action: "ask",
    extra: "check edge cases",
  })
  assert.deepEqual(parseCommand("known"), { kind: "note_action", action: "known" })
  assert.deepEqual(parseCommand("knew"), { kind: "note_action", action: "known" })
  assert.deepEqual(parseCommand("not-useful"), { kind: "note_action", action: "not_useful" })
  assert.deepEqual(parseCommand("not_useful"), { kind: "note_action", action: "not_useful" })
  assert.deepEqual(parseCommand("noise"), { kind: "note_action", action: "not_useful" })
  assert.deepEqual(parseCommand("dismiss"), { kind: "note_action", action: "dismiss" })
  assert.deepEqual(parseCommand("preview"), {
    kind: "note_action",
    action: "preview",
    variant: "heads-up",
  })
  assert.deepEqual(parseCommand("preview heads-up"), {
    kind: "note_action",
    action: "preview",
    variant: "heads-up",
  })
  assert.deepEqual(parseCommand("preview ysk"), {
    kind: "note_action",
    action: "preview",
    variant: "ysk",
  })

  assert.deepEqual(parseCommand("reset"), { kind: "reset", all: true })
  assert.deepEqual(parseCommand("reset all"), { kind: "reset", all: true })
  assert.deepEqual(parseCommand("reset memory"), { kind: "reset", all: false, memory: true })
  assert.deepEqual(parseCommand("reset model"), { kind: "reset", all: false, key: "observerModel" })
  assert.deepEqual(parseCommand("reset transcript"), {
    kind: "reset",
    all: false,
    key: "maxTranscriptChars",
  })

  assert.deepEqual(parseCommand("enabled off"), { kind: "set", key: "enabled", value: false })
  assert.deepEqual(parseCommand("afk on"), { kind: "set", key: "afk", value: true })
  assert.deepEqual(parseCommand("observerModel gemini-4-hydrogen-high"), {
    kind: "set",
    key: "observerModel",
    value: "gemini-4-hydrogen-high",
  })
  assert.deepEqual(parseCommand("model same"), {
    kind: "set",
    key: "observerModel",
    value: "session",
  })
  assert.deepEqual(parseCommand("every 10"), { kind: "set", key: "every", value: 10 })
  assert.deepEqual(parseCommand("minMessages 4"), { kind: "set", key: "minMessages", value: 4 })
  assert.deepEqual(parseCommand("maxChecks 0"), { kind: "set", key: "maxChecks", value: 0 })
  assert.deepEqual(parseCommand("transcript 16000"), {
    kind: "set",
    key: "maxTranscriptChars",
    value: 16000,
  })
  assert.deepEqual(parseCommand('projects add "C:\\Work\\My Repo"'), {
    kind: "list",
    key: "projects",
    op: "add",
    path: "C:\\Work\\My Repo",
  })
  assert.deepEqual(parseCommand("exclude set /srv/dev/private"), {
    kind: "list",
    key: "exclude",
    op: "set",
    path: "/srv/dev/private",
  })
  assert.deepEqual(parseCommand("projects remove \\\\server\\share\\repo"), {
    kind: "list",
    key: "projects",
    op: "remove",
    path: "\\\\server\\share\\repo",
  })
})

test("parseCommand rejects invalid arguments and unknown subcommands", () => {
  assert.equal(parseCommand("help extra").kind, "error")
  assert.equal(parseCommand("memory extra").kind, "error")
  assert.equal(parseCommand("read extra").kind, "error")
  assert.equal(parseCommand("check extra").kind, "error")
  assert.equal(parseCommand("known extra").kind, "error")
  assert.equal(parseCommand("not-useful extra").kind, "error")
  assert.equal(parseCommand("dismiss extra").kind, "error")
  assert.equal(parseCommand("preview bogus").kind, "error")
  assert.equal(parseCommand("reset bogus").kind, "error")
  assert.equal(parseCommand("reset memory extra").kind, "error")
  assert.equal(parseCommand("unknown").kind, "error")
  assert.equal(parseCommand("enabled maybe").kind, "error")
  assert.equal(parseCommand("every 1").kind, "error")
  assert.equal(parseCommand("every 101").kind, "error")
  assert.equal(parseCommand("every abc").kind, "error")
  assert.equal(parseCommand("transcript 100").kind, "error")
  assert.equal(parseCommand("observerModel bad model").kind, "error")
  assert.equal(parseCommand("projects add relative/path").kind, "error")
  assert.equal(parseCommand("projects clear /abs").kind, "error")
})

test("normalizeModelSlug, applyOverrides, mergeSettings, and applyListChange", () => {
  assert.equal(normalizeModelSlug("gemini-4-hydrogen-low"), "gemini-4-hydrogen-low")
  assert.equal(normalizeModelSlug("same"), "session")
  assert.equal(normalizeModelSlug("SESSION"), "session")
  assert.equal(normalizeModelSlug("has spaces"), undefined)
  assert.equal(normalizeModelSlug("bad$slug"), undefined)
  assert.equal(normalizeModelSlug(123), undefined)

  const applied = applyOverrides(DEFAULT_OPTIONS, {
    enabled: false,
    every: 12,
    projects: ["C:\\Work\\A", "c:/work/a"],
    maxChecks: 999, // invalid, ignored
  })
  assert.equal(applied.enabled, false)
  assert.equal(applied.every, 12)
  assert.deepEqual(applied.projects, ["C:\\Work\\A"])
  assert.equal(applied.maxChecks, DEFAULT_OPTIONS.maxChecks)

  const merged1 = mergeSettings(undefined, { afk: true, every: 8 })
  assert.equal(merged1.overrides.afk, true)
  assert.equal(merged1.overrides.every, 8)
  const merged2 = mergeSettings(merged1, { afk: null, observerModel: "session" })
  assert.equal("afk" in merged2.overrides, false)
  assert.equal(merged2.overrides.every, 8)
  assert.equal(merged2.overrides.observerModel, "session")
  assert.ok(merged2.updatedAt > merged1.updatedAt)

  const added = applyListChange(["C:\\Work\\One"], { op: "add", path: "c:/work/one" })
  assert.equal(added.changed, false)
  const removed = applyListChange(["C:\\Work\\One", "C:\\Work\\Two"], {
    op: "remove",
    path: "c:\\work\\one",
  })
  assert.equal(removed.changed, true)
  assert.deepEqual(removed.list, ["C:\\Work\\Two"])
})

test("formatStatus and formatChange never leak machine paths", () => {
  const secretProject = "C:\\Work\\PrivateOrg\\private-repo"
  const secretExclude = "/srv/private-org/secret-folder"
  const options = applyOverrides(DEFAULT_OPTIONS, {
    projects: [secretProject],
    exclude: [secretExclude],
    afk: true,
    observerModel: "session",
  })
  const overrides = {
    projects: [secretProject],
    exclude: [secretExclude],
    afk: true,
    observerModel: "session",
  }

  const statusText = formatStatus({
    options,
    overrides,
    checks: 2,
    pendingNote: { tag: "Heads up", line: "Watch out." },
  })
  assert.ok(statusText.includes("projects allowlist: 1 entry (override)"))
  assert.ok(statusText.includes("exclude: 1 entry (override)"))
  assert.ok(statusText.includes("observer model: same as session (override)"))
  assert.equal(statusText.includes("AliceSecret"), false)
  assert.equal(statusText.includes("private-repo"), false)
  assert.equal(statusText.includes("secret-folder"), false)

  const changeText = formatChange(
    { kind: "list", key: "projects", op: "add", path: secretProject },
    { options },
  )
  assert.ok(changeText.includes("Added to the projects allowlist: 1 entry (override)."))
  assert.equal(changeText.includes("AliceSecret"), false)
  assert.equal(changeText.includes("private-repo"), false)

  const emptyProjectsChange = formatChange(
    { kind: "list", key: "projects", op: "remove", path: secretProject },
    { options: { ...options, projects: [] } },
  )
  assert.ok(emptyProjectsChange.includes("The allowlist is empty, so every project is allowed."))
})
