// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  avoidedTopics,
  handleYskCommand,
  markKnown,
  maybeCheck,
  recordFeedback,
} from "../src/observer.mjs"
import {
  formatPendingCard,
  stripAnsi,
  visualWidth,
} from "../scripts/statusline.mjs"
import {
  loadGlobalState,
  loadSessionRecord,
  readChecking,
  readLatestSession,
  readPendingNote,
  saveSessionRecord,
  saveSettingsPatch,
  writeChecking,
  writePendingNote,
} from "../src/storage.mjs"

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

function runScript(relPath, stdinObj, envOverrides = {}) {
  const scriptPath = path.join(REPO_ROOT, relPath)
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: REPO_ROOT,
      windowsHide: true,
      env: { ...process.env, ...envOverrides },
      stdio: ["pipe", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      stdout += chunk
    })
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk) => {
      stderr += chunk
    })
    child.on("error", reject)
    child.on("close", (code) => {
      resolve({ code, stdout, stderr })
    })
    const input = stdinObj === undefined ? "" : JSON.stringify(stdinObj)
    child.stdin.end(input, "utf8")
  })
}

function makeTempDir(prefix = "ysk-observer-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function makeTranscript(dir, assistantCount, userPrefix = "User turn", assistantPrefix = "Assistant turn") {
  const lines = []
  for (let i = 0; i < assistantCount; i++) {
    lines.push(
      JSON.stringify({
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        step_index: i * 2,
        content: `<USER_REQUEST>${userPrefix} ${i}</USER_REQUEST>`,
      }),
    )
    lines.push(
      JSON.stringify({
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        content: `${assistantPrefix} ${i}`,
      }),
    )
  }
  const file = path.join(dir, `transcript-${assistantCount}.jsonl`)
  fs.writeFileSync(file, `${lines.join("\n")}\n`, "utf8")
  return file
}

test("maybeCheck enforces cadence (minMessages, every, maxChecks) and compaction reset", async () => {
  const dir = makeTempDir()
  try {
    await saveSettingsPatch({ minMessages: 3, every: 2, maxChecks: 2 }, dir)
    let calls = 0
    const runner = async () => {
      calls += 1
      return { text: "learn: none" }
    }

    // Below minMessages (2 < 3)
    const t2 = makeTranscript(dir, 2)
    assert.equal(
      await maybeCheck({
        conversationId: "conv-cadence",
        transcriptPath: t2,
        cwd: dir,
        modelName: "session-m",
        dataDir: dir,
        sideModelRunner: runner,
      }),
      null,
    )
    assert.equal(calls, 0)

    // Reaches minMessages (3 >= 3) -> check #1
    const t3 = makeTranscript(dir, 3)
    await maybeCheck({
      conversationId: "conv-cadence",
      transcriptPath: t3,
      cwd: dir,
      modelName: "session-m",
      dataDir: dir,
      sideModelRunner: runner,
    })
    assert.equal(calls, 1)

    // 4 - 3 < every (2) -> skipped
    const t4 = makeTranscript(dir, 4)
    await maybeCheck({
      conversationId: "conv-cadence",
      transcriptPath: t4,
      cwd: dir,
      modelName: "session-m",
      dataDir: dir,
      sideModelRunner: runner,
    })
    assert.equal(calls, 1)

    // 5 - 3 >= every (2) -> check #2
    const t5 = makeTranscript(dir, 5)
    await maybeCheck({
      conversationId: "conv-cadence",
      transcriptPath: t5,
      cwd: dir,
      modelName: "session-m",
      dataDir: dir,
      sideModelRunner: runner,
    })
    assert.equal(calls, 2)

    // maxChecks = 2 reached -> skipped even at 10 messages
    const t10 = makeTranscript(dir, 10)
    await maybeCheck({
      conversationId: "conv-cadence",
      transcriptPath: t10,
      cwd: dir,
      modelName: "session-m",
      dataDir: dir,
      sideModelRunner: runner,
    })
    assert.equal(calls, 2)

    // Compaction reset: transcript shrinks below lastAssistant (4 < 10 -> lastAssistant resets to 0)
    await saveSettingsPatch({ maxChecks: 5 }, dir)
    await saveSessionRecord("conv-cadence", { lastAssistant: 10, checks: 2, ignored: 0, skip: 0 }, dir)
    await maybeCheck({
      conversationId: "conv-cadence",
      transcriptPath: t4,
      cwd: dir,
      modelName: "session-m",
      dataDir: dir,
      sideModelRunner: runner,
    })
    assert.equal(calls, 3)
    const rec = await loadSessionRecord("conv-cadence", dir)
    assert.equal(rec.lastAssistant, 4)
    assert.equal(rec.checks, 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("maybeCheck skips out-of-scope cwd and existing pending notes, and clears checking marker", async () => {
  const dir = makeTempDir()
  try {
    await saveSettingsPatch(
      { minMessages: 2, projects: ["C:\\Allowed\\Project"], exclude: ["C:\\Allowed\\Project\\Secret"] },
      dir,
    )
    const t = makeTranscript(dir, 3)
    let calls = 0
    const runner = async () => {
      calls += 1
      return { text: "learn: Note one.\ntag: You should know\nexplain:\n**Title**\nDetail." }
    }

    assert.equal(
      await maybeCheck({
        conversationId: "conv-scope",
        transcriptPath: t,
        cwd: "C:\\Other\\Repo",
        modelName: "m",
        dataDir: dir,
        sideModelRunner: runner,
      }),
      null,
    )
    assert.equal(
      await maybeCheck({
        conversationId: "conv-scope",
        transcriptPath: t,
        cwd: "C:\\Allowed\\Project\\Secret",
        modelName: "m",
        dataDir: dir,
        sideModelRunner: runner,
      }),
      null,
    )
    assert.equal(calls, 0)

    const ok = await maybeCheck({
      conversationId: "conv-scope",
      transcriptPath: t,
      cwd: "C:\\Allowed\\Project\\App",
      modelName: "m",
      dataDir: dir,
      sideModelRunner: runner,
    })
    assert.ok(ok?.note)
    assert.equal(calls, 1)
    assert.equal(await readChecking("conv-scope", dir), null)

    // Pending note exists -> skip next non-forced check
    const tMore = makeTranscript(dir, 12)
    assert.equal(
      await maybeCheck({
        conversationId: "conv-scope",
        transcriptPath: tMore,
        cwd: "C:\\Allowed\\Project\\App",
        modelName: "m",
        dataDir: dir,
        sideModelRunner: runner,
      }),
      null,
    )
    assert.equal(calls, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("maybeCheck dedupes against seen/known and does NOT fall back when explicit observerModel fails", async () => {
  const dir = makeTempDir()
  try {
    await saveSettingsPatch({ minMessages: 2, every: 2, observerModel: "explicit-observer-model" }, dir)
    const t = makeTranscript(dir, 4)

    // Explicit observerModel fails -> must NOT retry with session model
    const attemptedModels = []
    const failingRunner = async ({ model }) => {
      attemptedModels.push(model)
      throw new Error("explicit model failed")
    }
    const failedRes = await maybeCheck({
      conversationId: "conv-model",
      transcriptPath: t,
      cwd: dir,
      modelName: "session-fallback-model",
      force: true,
      dataDir: dir,
      sideModelRunner: failingRunner,
    })
    assert.equal(failedRes, null)
    assert.deepEqual(attemptedModels, ["explicit-observer-model"])
    assert.equal(await readChecking("conv-model", dir), null)

    // First note succeeds and is recorded in seen
    const first = await maybeCheck({
      conversationId: "conv-dedupe-1",
      transcriptPath: t,
      cwd: dir,
      modelName: "session-fallback-model",
      force: true,
      dataDir: dir,
      sideModelRunner: async () => ({
        text: "learn: Same topic already surfaced.\ntag: Heads up\nexplain:\n**Title**\nBody.",
      }),
    })
    assert.ok(first?.note)

    // Same topic in another conversation is deduped against seen
    const dupSeen = await maybeCheck({
      conversationId: "conv-dedupe-2",
      transcriptPath: t,
      cwd: dir,
      modelName: "session-fallback-model",
      force: true,
      dataDir: dir,
      sideModelRunner: async () => ({
        text: "learn: same topic already surfaced!\ntag: Heads up\nexplain:\n**Title**\nBody.",
      }),
    })
    assert.equal(dupSeen, null)

    // Mark a different topic known, then verify it is deduped
    await markKnown("User already knows about WAL mode.", undefined, dir)
    const dupKnown = await maybeCheck({
      conversationId: "conv-dedupe-3",
      transcriptPath: t,
      cwd: dir,
      modelName: "session-fallback-model",
      force: true,
      dataDir: dir,
      sideModelRunner: async () => ({
        text: "learn: User already knows about WAL mode\ntag: You should know",
      }),
    })
    assert.equal(dupKnown, null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("recordFeedback and markKnown merge concurrent updates without losing entries", async () => {
  const dir = makeTempDir()
  try {
    await Promise.all([
      recordFeedback("First useful note.", "useful", "Heads up", dir),
      recordFeedback("Second dismissed note.", "not_useful", "You should know", dir),
      markKnown("Known topic A.", undefined, dir),
      markKnown("Known topic B.", undefined, dir),
    ])

    const state = await loadGlobalState(dir)
    assert.equal(state.feedback.length, 2)
    assert.equal(state.known.length, 2)
    const avoided = avoidedTopics(state)
    assert.ok(avoided.includes("Known topic A."))
    assert.ok(avoided.includes("Known topic B."))
    assert.ok(avoided.includes("First useful note."))
    assert.ok(avoided.includes("Second dismissed note."))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("maybeCheck in AFK mode returns { afk: true, prompt } without writing pending note", async () => {
  const dir = makeTempDir()
  try {
    await saveSettingsPatch({ minMessages: 2, afk: true }, dir)
    const t = makeTranscript(dir, 3)
    const res = await maybeCheck({
      conversationId: "conv-afk",
      transcriptPath: t,
      cwd: dir,
      modelName: "m",
      dataDir: dir,
      sideModelRunner: async () => ({
        text: "learn: Migration drops index without concurrently.\ntag: Heads up\nexplain:\n**Blocking lock**\nTable locks during deploy.",
      }),
    })
    assert.equal(res?.afk, true)
    assert.equal(res?.note?.line, "Migration drops index without concurrently.")
    assert.ok(res?.prompt?.includes("you_should_know_mark_known"))
    assert.ok(res?.prompt?.includes("you_should_know_feedback"))
    assert.equal(await readPendingNote("conv-afk", dir), null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("hook-pre-invocation respects YSK_INTERNAL=1, keeps normal prompts clean, and dedupes turns", async () => {
  const dir = makeTempDir()
  try {
    const env = { YSK_DATA_DIR: dir }

    // YSK_INTERNAL=1 guard
    const internalRes = await runScript(
      "scripts/hook-pre-invocation.mjs",
      {
        conversationId: "conv-hook-1",
        lastUserInput: "<USER_REQUEST>/ysk</USER_REQUEST>",
        initialNumSteps: 0,
      },
      { ...env, YSK_INTERNAL: "1" },
    )
    assert.equal(internalRes.code, 0)
    assert.deepEqual(JSON.parse(internalRes.stdout), {})

    // Normal prompt stays clean ({}) even when a pending note exists (shown via statusLine / /ysk read)
    await writePendingNote(
      "conv-hook-1",
      {
        conversationId: "conv-hook-1",
        note: {
          line: "The lockfile pins an older patch.",
          tag: "Heads up",
          explanation: "**Stale lockfile**\nUpdate lockfile before release.",
        },
        createdAt: Date.now(),
        shownAt: 0,
      },
      dir,
    )

    const firstNormal = await runScript(
      "scripts/hook-pre-invocation.mjs",
      {
        conversationId: "conv-hook-1",
        cwd: dir,
        modelName: "m",
        lastUserInput: "<USER_REQUEST>Continue working</USER_REQUEST>",
        initialNumSteps: 2,
      },
      env,
    )
    assert.equal(firstNormal.code, 0)
    assert.deepEqual(JSON.parse(firstNormal.stdout), {})

    const pendingAfter = await readPendingNote("conv-hook-1", dir)
    assert.equal(pendingAfter.shownAt, 0)

    // Same turn fingerprint (initialNumSteps + lastUserInput) is deduped
    const dupTurn = await runScript(
      "scripts/hook-pre-invocation.mjs",
      {
        conversationId: "conv-hook-1",
        cwd: dir,
        modelName: "m",
        lastUserInput: "<USER_REQUEST>Continue working</USER_REQUEST>",
        initialNumSteps: 2,
      },
      env,
    )
    assert.equal(dupTurn.code, 0)
    assert.deepEqual(JSON.parse(dupTurn.stdout), {})

    // latest.json updated
    const latest = await readLatestSession(dir)
    assert.equal(latest?.conversationId, "conv-hook-1")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("hook-pre-invocation handles /ysk status, read, useful, ask, known, not-useful, and dismiss without metadata", async () => {
  const dir = makeTempDir()
  try {
    const env = { YSK_DATA_DIR: dir }
    const conv = "conv-cmds"

    const runCmd = async (step, cmdText) => {
      const res = await runScript(
        "scripts/hook-pre-invocation.mjs",
        {
          conversationId: conv,
          cwd: dir,
          modelName: "m",
          lastUserInput: `<USER_REQUEST>${cmdText}</USER_REQUEST>`,
          initialNumSteps: step,
        },
        env,
      )
      assert.equal(res.code, 0)
      return JSON.parse(res.stdout)
    }

    // status (including namespaced /you-should-know:ysk)
    const statusOut = await runCmd(1, "/you-should-know:ysk")
    assert.equal(statusOut.terminationBehavior, undefined)
    assert.equal(statusOut.injectSteps[0].systemMessage.metadata, undefined)
    assert.ok(statusOut.injectSteps[0].systemMessage.systemMessage.includes("ALREADY been executed"))
    assert.ok(statusOut.injectSteps[0].systemMessage.systemMessage.includes("You should know settings"))

    // Same turn step dedupe for slash command
    const dupCmd = await runCmd(1, "/you-should-know:ysk")
    assert.deepEqual(dupCmd, {})

    // read
    await writePendingNote(
      conv,
      {
        conversationId: conv,
        note: { line: "Note for read.", tag: "You should know", explanation: "Details." },
      },
      dir,
    )
    const readOut = await runCmd(2, "/ysk read")
    assert.equal(readOut.terminationBehavior, undefined)
    assert.equal(readOut.injectSteps[0].systemMessage.metadata, undefined)
    assert.ok(readOut.injectSteps[0].systemMessage.systemMessage.includes("ALREADY been executed"))
    assert.ok(readOut.injectSteps[0].systemMessage.systemMessage.includes("Note for read."))

    // dismiss
    const dismissOut = await runCmd(3, "/ysk dismiss")
    assert.equal(dismissOut.terminationBehavior, undefined)
    assert.equal(dismissOut.injectSteps[0].systemMessage.metadata, undefined)
    assert.ok(dismissOut.injectSteps[0].systemMessage.systemMessage.includes("ALREADY been executed"))
    assert.ok(dismissOut.injectSteps[0].systemMessage.systemMessage.includes("Dismissed: Note for read."))
    assert.equal(await readPendingNote(conv, dir), null)

    // useful
    await writePendingNote(
      conv,
      {
        conversationId: conv,
        note: { line: "Note for useful.", tag: "Heads up", explanation: "Why." },
      },
      dir,
    )
    const usefulOut = await runCmd(4, "/ysk useful explain impact")
    assert.equal(usefulOut.terminationBehavior, undefined)
    assert.equal(usefulOut.injectSteps[0].systemMessage.metadata, undefined)
    assert.ok(usefulOut.injectSteps[0].systemMessage.systemMessage.includes("explain impact"))
    assert.ok(usefulOut.injectSteps[0].systemMessage.systemMessage.includes("Note for useful."))
    assert.equal(await readPendingNote(conv, dir), null)

    // ask
    await writePendingNote(
      conv,
      {
        conversationId: conv,
        note: { line: "Note for ask.", tag: "You should know" },
      },
      dir,
    )
    const askOut = await runCmd(5, "/ysk ask")
    assert.equal(askOut.terminationBehavior, undefined)
    assert.equal(askOut.injectSteps[0].systemMessage.metadata, undefined)
    assert.ok(askOut.injectSteps[0].systemMessage.systemMessage.includes("Note for ask."))
    assert.equal(await readPendingNote(conv, dir), null)

    // known
    await writePendingNote(
      conv,
      {
        conversationId: conv,
        note: { line: "Note for known.", tag: "You should know" },
      },
      dir,
    )
    const knownOut = await runCmd(6, "/ysk known")
    assert.equal(knownOut.terminationBehavior, undefined)
    assert.equal(knownOut.injectSteps[0].systemMessage.metadata, undefined)
    assert.ok(knownOut.injectSteps[0].systemMessage.systemMessage.includes("ALREADY been executed"))
    assert.ok(knownOut.injectSteps[0].systemMessage.systemMessage.includes("Marked as known: Note for known."))
    assert.equal(await readPendingNote(conv, dir), null)

    // not-useful
    await writePendingNote(
      conv,
      {
        conversationId: conv,
        note: { line: "Note for noise.", tag: "Heads up" },
      },
      dir,
    )
    const notUsefulOut = await runCmd(7, "/ysk not-useful")
    assert.equal(notUsefulOut.terminationBehavior, undefined)
    assert.equal(notUsefulOut.injectSteps[0].systemMessage.metadata, undefined)
    assert.ok(notUsefulOut.injectSteps[0].systemMessage.systemMessage.includes("ALREADY been executed"))
    assert.ok(
      notUsefulOut.injectSteps[0].systemMessage.systemMessage.includes(
        "Recorded as not useful and dismissed: Note for noise.",
      ),
    )
    assert.equal(await readPendingNote(conv, dir), null)

    const globalState = await loadGlobalState(dir)
    assert.ok(globalState.feedback.some((f) => f.verdict === "useful" && f.entry.includes("Note for useful.")))
    assert.ok(globalState.feedback.some((f) => f.verdict === "not_useful" && f.entry.includes("Note for noise.")))
    assert.ok(globalState.known.some((k) => k.line === "Note for known."))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("hook-stop respects YSK_INTERNAL=1, skips non-NO_TOOL_CALL, and runs even when fullyIdle is false", async () => {
  const dir = makeTempDir()
  try {
    const env = { YSK_DATA_DIR: dir }
    const t = makeTranscript(dir, 2)
    await saveSettingsPatch({ minMessages: 50 }, dir)

    const internalRes = await runScript(
      "scripts/hook-stop.mjs",
      {
        conversationId: "conv-stop",
        transcriptPath: t,
        cwd: dir,
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: true,
      },
      { ...env, YSK_INTERNAL: "1" },
    )
    assert.equal(internalRes.code, 0)
    assert.deepEqual(JSON.parse(internalRes.stdout), {})

    const skipRes = await runScript(
      "scripts/hook-stop.mjs",
      {
        conversationId: "conv-stop",
        transcriptPath: t,
        cwd: dir,
        terminationReason: "TOOL_CALL",
        fullyIdle: false,
      },
      env,
    )
    assert.equal(skipRes.code, 0)
    assert.deepEqual(JSON.parse(skipRes.stdout), {})

    const start = Date.now()
    const spawnRes = await runScript(
      "scripts/hook-stop.mjs",
      {
        conversationId: "conv-stop-fast",
        transcriptPath: t,
        workspacePaths: [dir],
        modelName: "m",
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: false,
        continuationActive: false,
      },
      env,
    )
    const elapsed = Date.now() - start
    assert.equal(spawnRes.code, 0)
    assert.deepEqual(JSON.parse(spawnRes.stdout), {})
    assert.ok(elapsed < 5000, `hook-stop took too long: ${elapsed}ms`)

    const latest = await readLatestSession(dir)
    assert.equal(latest?.conversationId, "conv-stop-fast")
    assert.equal(latest?.cwd, dir)

    // Brief wait so detached worker finishes logging skip reason before temp dir cleanup
    await new Promise((r) => setTimeout(r, 350))
    const logText = fs.readFileSync(path.join(dir, "observer.log"), "utf8")
    assert.ok(logText.includes("skip: minMessages"))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("statusline outputs left-aligned idle/checking states and rounded multi-line ANSI note cards", async () => {
  const dir = makeTempDir()
  try {
    const env = { YSK_DATA_DIR: dir }

    const watching = await runScript(
      "scripts/statusline.mjs",
      { conversation_id: "conv-sl", terminal_width: 100 },
      env,
    )
    assert.equal(watching.code, 0)
    assert.equal(watching.stdout, "\x1b[2m○ ysk · watching · \x1b[0m\x1b[38;5;75m/ysk\x1b[0m\n")

    await saveSessionRecord("conv-sl", { lastAssistant: 12, checks: 3, ignored: 0, skip: 0 }, dir)
    const checked = await runScript(
      "scripts/statusline.mjs",
      { conversation_id: "conv-sl", terminal_width: 100 },
      env,
    )
    assert.equal(checked.code, 0)
    assert.equal(checked.stdout, "\x1b[2m○ ysk · 3 checks · \x1b[0m\x1b[38;5;75m/ysk\x1b[0m\n")

    await saveSettingsPatch({ enabled: false }, dir)
    const disabled = await runScript(
      "scripts/statusline.mjs",
      { conversation_id: "conv-sl", terminal_width: 100 },
      env,
    )
    assert.equal(disabled.code, 0)
    assert.equal(disabled.stdout, "\x1b[2m○ ysk · off · \x1b[0m\x1b[38;5;75m/ysk enabled on\x1b[0m\n")
    await saveSettingsPatch({ enabled: true }, dir)

    await writeChecking("conv-sl", { conversationId: "conv-sl", startedAt: Date.now() }, dir)
    const checking = await runScript(
      "scripts/statusline.mjs",
      { session_id: "conv-sl", terminal_width: 100 },
      env,
    )
    assert.equal(checking.code, 0)
    assert.equal(checking.stdout, "\x1b[38;5;81m◐\x1b[0m \x1b[2mysk · checking…\x1b[0m\n")

    await writePendingNote(
      "conv-sl",
      {
        conversationId: "conv-sl",
        note: {
          line: "Watch out for silent fallback.",
          tag: "Heads up",
          explanation: "**Silent fallback**\n- Returns stale data when upstream times out.",
        },
      },
      dir,
    )
    const headsUp = await runScript(
      "scripts/statusline.mjs",
      { conversation_id: "conv-sl", terminal_width: 120 },
      env,
    )
    assert.equal(headsUp.code, 0)
    const headsRows = headsUp.stdout.trimEnd().split("\n")
    assert.ok(headsRows[0].includes("╭"))
    assert.ok(headsRows[headsRows.length - 1].includes("╰"))
    assert.ok(headsUp.stdout.includes("\x1b[1m\x1b[38;5;214m● Heads up\x1b[0m"))
    assert.ok(headsUp.stdout.includes("Watch out for silent fallback."))
    assert.ok(headsUp.stdout.includes("\x1b[1mSilent fallback\x1b[0m"))
    assert.ok(headsUp.stdout.includes("\x1b[38;5;75m/ysk useful\x1b[0m"))
    for (const row of headsRows) {
      assert.equal(visualWidth(row), 104)
    }

    await writePendingNote(
      "conv-sl",
      {
        conversationId: "conv-sl",
        note: { line: "Session state uses hashed filenames.", tag: "You should know" },
      },
      dir,
    )
    const ysk = await runScript(
      "scripts/statusline.mjs",
      { conversation_id: "conv-sl", terminal_width: 120 },
      env,
    )
    assert.equal(ysk.code, 0)
    const yskRows = ysk.stdout.trimEnd().split("\n")
    assert.ok(ysk.stdout.includes("\x1b[1m\x1b[38;5;81m● You should know\x1b[0m"))
    assert.ok(ysk.stdout.includes("Session state uses hashed filenames."))
    for (const row of yskRows) {
      assert.equal(visualWidth(row), 104)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("formatPendingCard aligns box geometry across narrow widths, emojis, and truncated explanations", () => {
  const narrow = formatPendingCard(
    {
      line: "Retry loop re-queues failed jobs with zero backoff 🚀 across workers.",
      tag: "Heads up",
      explanation: [
        "**Thundering herd**",
        "- Rapid retries trip rate limits across all workers simultaneously.",
      ].join("\n"),
    },
    68,
    { sample: true },
  )
  const narrowRows = narrow.split("\n")
  assert.ok(narrowRows[1].includes("preview"))
  assert.ok(stripAnsi(narrow).includes("🚀"))
  for (const row of narrowRows) {
    assert.equal(visualWidth(row), 68)
  }

  const longExplain = formatPendingCard(
    {
      line: "Prepared statement cache exceeds server limit.",
      tag: "You should know",
      explanation: [
        "**Plan cache churn**",
        "- Line one of details.",
        "- Line two of details.",
        "- Line three of details.",
        "- Line four of details.",
        "- Line five of details.",
        "- Line six of details.",
        "- Line seven of details.",
      ].join("\n"),
    },
    100,
  )
  const longRows = longExplain.split("\n")
  const plainLong = stripAnsi(longExplain)
  assert.ok(plainLong.includes("… /ysk read"))
  assert.equal(plainLong.includes("Line seven of details."), false)
  for (const row of longRows) {
    assert.equal(visualWidth(row), 100)
  }
})

test("/ysk preview seeds a sample note whose actions leave memory, checks, and ignored untouched", async () => {
  const dir = makeTempDir()
  try {
    const env = { YSK_DATA_DIR: dir }
    const conv = "conv-preview"

    const runCmd = async (step, cmdText) => {
      const res = await runScript(
        "scripts/hook-pre-invocation.mjs",
        {
          conversationId: conv,
          cwd: dir,
          modelName: "m",
          lastUserInput: `<USER_REQUEST>${cmdText}</USER_REQUEST>`,
          initialNumSteps: step,
        },
        env,
      )
      assert.equal(res.code, 0)
      return JSON.parse(res.stdout)
    }

    // Default /ysk preview -> Heads up with sample: true
    const preview1 = await runCmd(1, "/ysk preview")
    assert.ok(preview1.injectSteps[0].systemMessage.systemMessage.includes("Preview note ready (Heads up"))
    const pending1 = await readPendingNote(conv, dir)
    assert.equal(pending1?.sample, true)
    assert.equal(pending1?.note?.tag, "Heads up")

    // statusLine renders preview badge and card
    const sl = await runScript(
      "scripts/statusline.mjs",
      { conversation_id: conv, terminal_width: 100 },
      env,
    )
    assert.equal(sl.code, 0)
    assert.ok(stripAnsi(sl.stdout).includes("● Heads up · preview"))

    // /ysk read keeps sample: true and displays note
    const readOut = await runCmd(2, "/ysk read")
    assert.ok(readOut.injectSteps[0].systemMessage.systemMessage.includes("Role cache keys omit tenant id"))
    assert.equal((await readPendingNote(conv, dir))?.sample, true)

    // /ysk known clears sample note WITHOUT recording in known
    const knownOut = await runCmd(3, "/ysk known")
    assert.ok(knownOut.injectSteps[0].systemMessage.systemMessage.includes("memory unchanged"))
    assert.equal(await readPendingNote(conv, dir), null)

    // /ysk preview ysk -> You should know, then /ysk not-useful leaves feedback & ignored untouched
    const preview2 = await runCmd(4, "/ysk preview ysk")
    assert.ok(preview2.injectSteps[0].systemMessage.systemMessage.includes("Preview note ready (You should know"))
    assert.equal((await readPendingNote(conv, dir))?.note?.tag, "You should know")
    const notUsefulOut = await runCmd(5, "/ysk not-useful")
    assert.ok(notUsefulOut.injectSteps[0].systemMessage.systemMessage.includes("memory unchanged"))
    assert.equal(await readPendingNote(conv, dir), null)

    // /ysk preview + /ysk useful returns agent_prompt without recording feedback
    await runCmd(6, "/ysk preview")
    const usefulOut = await runCmd(7, "/ysk useful how do we fix this?")
    assert.ok(usefulOut.injectSteps[0].systemMessage.systemMessage.includes("how do we fix this?"))
    assert.equal(await readPendingNote(conv, dir), null)

    // /ysk preview + /ysk ask returns agent_prompt
    await runCmd(8, "/ysk preview")
    const askOut = await runCmd(9, "/ysk ask")
    assert.ok(askOut.injectSteps[0].systemMessage.systemMessage.includes("Role cache keys omit tenant id"))
    assert.equal(await readPendingNote(conv, dir), null)

    // /ysk preview + /ysk dismiss clears cleanly
    await runCmd(10, "/ysk preview")
    const dismissOut = await runCmd(11, "/ysk dismiss")
    assert.ok(dismissOut.injectSteps[0].systemMessage.systemMessage.includes("Dismissed preview note"))
    assert.equal(await readPendingNote(conv, dir), null)

    const globalState = await loadGlobalState(dir)
    assert.equal(globalState.seen.length, 0)
    assert.equal(globalState.known.length, 0)
    assert.equal(globalState.feedback.length, 0)

    const sessionRec = await loadSessionRecord(conv, dir)
    assert.equal(sessionRec.checks, 0)
    assert.equal(sessionRec.ignored, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("/ysk preview refuses without overwriting an existing real pending note", async () => {
  const dir = makeTempDir()
  try {
    const conv = "conv-preview-real"
    await writePendingNote(
      conv,
      {
        conversationId: conv,
        note: {
          line: "Real pending warning.",
          tag: "Heads up",
          explanation: "Original explanation.",
        },
        createdAt: 1234567890,
        shownAt: 42,
      },
      dir,
    )

    const resDefault = await handleYskCommand({
      rawArgs: "preview",
      conversationId: conv,
      dataDir: dir,
    })
    assert.equal(resDefault.kind, "reply")
    assert.ok(resDefault.markdown.includes("A real note is already pending"))

    const resYsk = await handleYskCommand({
      rawArgs: "preview ysk",
      conversationId: conv,
      dataDir: dir,
    })
    assert.equal(resYsk.kind, "reply")
    assert.ok(resYsk.markdown.includes("A real note is already pending"))

    const pending = await readPendingNote(conv, dir)
    assert.equal(pending?.sample, undefined)
    assert.equal(pending?.note?.sample, undefined)
    assert.equal(pending?.note?.line, "Real pending warning.")
    assert.equal(pending?.note?.tag, "Heads up")
    assert.equal(pending?.note?.explanation, "Original explanation.")
    assert.equal(pending?.createdAt, 1234567890)
    assert.equal(pending?.shownAt, 42)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("/ysk preview ysk replaces an existing sample preview note", async () => {
  const dir = makeTempDir()
  try {
    const conv = "conv-preview-replace"

    const first = await handleYskCommand({
      rawArgs: "preview",
      conversationId: conv,
      dataDir: dir,
    })
    assert.equal(first.kind, "reply")
    assert.ok(first.markdown.includes("Preview note ready (Heads up"))
    assert.equal((await readPendingNote(conv, dir))?.note?.tag, "Heads up")

    const second = await handleYskCommand({
      rawArgs: "preview ysk",
      conversationId: conv,
      dataDir: dir,
    })
    assert.equal(second.kind, "reply")
    assert.ok(second.markdown.includes("Preview note ready (You should know"))

    const pending = await readPendingNote(conv, dir)
    assert.equal(pending?.sample, true)
    assert.equal(pending?.note?.sample, true)
    assert.equal(pending?.note?.tag, "You should know")
    assert.ok(pending?.note?.line.includes("SQLite WAL checkpoints"))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
