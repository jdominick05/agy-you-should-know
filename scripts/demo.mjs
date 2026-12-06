// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Zero-network end-to-end demo exercising transcript flattening, observer
// check, statusline rendering, PreInvocation /ysk hooks, stdio MCP server,
// and Stop hook (both non-AFK and AFK modes).

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { maybeCheck } from "../src/observer.mjs"
import {
  loadGlobalState,
  readChecking,
  readPendingNote,
  saveSettingsPatch,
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
    child.on("close", (code) => resolve({ code, stdout, stderr }))
    if (stdinObj !== undefined) {
      child.stdin.write(typeof stdinObj === "string" ? stdinObj : JSON.stringify(stdinObj))
    }
    child.stdin.end()
  })
}

async function runMcpDemo(env, convId) {
  const serverPath = path.join(REPO_ROOT, "scripts", "mcp-server.mjs")
  const child = spawn(process.execPath, [serverPath], {
    cwd: REPO_ROOT,
    windowsHide: true,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  })

  const responses = new Map()
  let buffer = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk) => {
    buffer += chunk
    let idx
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.id !== undefined) responses.set(msg.id, msg)
    }
  })

  const call = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000
      const check = () => {
        if (responses.has(id)) {
          resolve(responses.get(id))
          return
        }
        if (Date.now() > deadline) {
          reject(new Error(`MCP timeout waiting for ${method}`))
          return
        }
        setTimeout(check, 15)
      }
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
      check()
    })

  try {
    const init = await call(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "demo", version: "1.0.0" },
    })
    assert.equal(init.result?.serverInfo?.name, "you-should-know")
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`)

    const list = await call(2, "tools/list", {})
    assert.ok(list.result?.tools?.some((t) => t.name === "you_should_know_feedback"))

    const known = await call(3, "tools/call", {
      name: "you_should_know_mark_known",
      arguments: { line: "Demo known topic.", conversationId: convId },
    })
    assert.ok(known.result?.content?.[0]?.text.includes("Marked note as known"))

    const fb = await call(4, "tools/call", {
      name: "you_should_know_feedback",
      arguments: { line: "Demo feedback topic.", verdict: "useful", tag: "Heads up" },
    })
    assert.ok(fb.result?.content?.[0]?.text.includes("Recorded feedback: useful"))
  } finally {
    child.stdin.end()
    await new Promise((resolve) => child.on("close", resolve))
  }
}

function writeDemoTranscript(dir, assistantCount) {
  const transcriptPath = path.join(dir, "transcript.jsonl")
  const lines = [
    JSON.stringify({
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      content: "<USER_REQUEST>Add cache invalidation for user roles.</USER_REQUEST>",
    }),
  ]
  for (let i = 1; i <= assistantCount; i++) {
    lines.push(
      JSON.stringify({
        step_index: i * 2 - 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        content: `Checked step ${i}.`,
        tool_calls: [{ name: "view_file", args: { Path: `src/step${i}.mjs` } }],
      }),
      JSON.stringify({
        step_index: i * 2,
        source: "MODEL",
        type: "GENERIC",
        content: "raw output ignored",
      }),
    )
  }
  fs.writeFileSync(transcriptPath, `${lines.join("\n")}\n`, "utf8")
  return transcriptPath
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-demo-"))
  try {
    const env = { YSK_DATA_DIR: dir }
    const convId = "demo-conv-1"
    const transcriptPath = writeDemoTranscript(dir, 8)

    // 1. Observer check produces a pending Heads up note and clears checking marker.
    const checked = await maybeCheck({
      conversationId: convId,
      transcriptPath,
      cwd: REPO_ROOT,
      modelName: "gemini-4-hydrogen-low",
      dataDir: dir,
      sideModelRunner: async () => ({
        text: [
          "learn: Role cache keys omit tenant id across workspaces.",
          "tag: Heads up",
          "explain:",
          "**Cross-tenant cache collision**",
          "Two workspaces sharing the same cache store will read each other's role entries.",
        ].join("\n"),
      }),
    })
    assert.equal(checked?.afk, false)
    assert.equal(checked?.note?.tag, "Heads up")
    assert.equal(await readChecking(convId, dir), null)
    assert.ok(await readPendingNote(convId, dir))

    // 2. Statusline renders the rounded multi-line ANSI Heads up card.
    const sl = await runScript(
      "scripts/statusline.mjs",
      { conversation_id: convId, terminal_width: 120 },
      env,
    )
    assert.equal(sl.code, 0)
    assert.ok(sl.stdout.includes("╭"))
    assert.ok(sl.stdout.includes("Heads up"))
    assert.ok(sl.stdout.includes("Role cache keys omit tenant id"))
    assert.ok(sl.stdout.includes("Cross-tenant cache collision"))
    assert.ok(sl.stdout.includes("╰"))

    // 3. PreInvocation /ysk read & /ysk useful work without metadata.
    const readRes = await runScript(
      "scripts/hook-pre-invocation.mjs",
      {
        conversationId: convId,
        transcriptPath,
        cwd: REPO_ROOT,
        modelName: "gemini-4-neon-high",
        lastUserInput: "<USER_REQUEST>/ysk read</USER_REQUEST>",
        initialNumSteps: 1,
      },
      env,
    )
    assert.equal(readRes.code, 0)
    const readJson = JSON.parse(readRes.stdout)
    assert.equal(readJson.injectSteps[0].systemMessage.metadata, undefined)
    assert.ok(readJson.injectSteps[0].systemMessage.systemMessage.includes("Role cache keys omit tenant id"))

    const usefulRes = await runScript(
      "scripts/hook-pre-invocation.mjs",
      {
        conversationId: convId,
        transcriptPath,
        cwd: REPO_ROOT,
        modelName: "gemini-4-neon-high",
        lastUserInput: "<USER_REQUEST>/ysk useful fix the cache key</USER_REQUEST>",
        initialNumSteps: 2,
      },
      env,
    )
    assert.equal(usefulRes.code, 0)
    const usefulJson = JSON.parse(usefulRes.stdout)
    assert.ok(usefulJson.injectSteps[0].systemMessage.systemMessage.includes("fix the cache key"))
    assert.equal(await readPendingNote(convId, dir), null)

    // 4. MCP server records known & feedback state.
    await runMcpDemo(env, convId)
    const globalState = await loadGlobalState(dir)
    assert.ok(globalState.known.some((k) => k.line === "Demo known topic."))
    assert.ok(globalState.feedback.some((f) => f.entry.includes("Demo feedback topic.")))

    // 5. AFK mode produces a continuation prompt without writing a pending note.
    await saveSettingsPatch({ minMessages: 2, afk: true }, dir)
    const afkRes = await maybeCheck({
      conversationId: "demo-afk-conv",
      transcriptPath,
      cwd: REPO_ROOT,
      modelName: "gemini-4-hydrogen-low",
      dataDir: dir,
      sideModelRunner: async () => ({
        text: "learn: Missing rollback in migration script.\ntag: Heads up\nexplain:\n**No down migration**\nAdd rollback steps before deploying.",
      }),
    })
    assert.equal(afkRes?.afk, true)
    assert.ok(afkRes?.prompt?.includes("you_should_know_mark_known"))
    assert.equal(await readPendingNote("demo-afk-conv", dir), null)

    // 6. Stop hook exits quickly in non-AFK mode even with fullyIdle: false.
    await saveSettingsPatch({ afk: false, minMessages: 50 }, dir)
    const stopRes = await runScript(
      "scripts/hook-stop.mjs",
      {
        conversationId: convId,
        transcriptPath,
        cwd: REPO_ROOT,
        modelName: "gemini-4-neon-high",
        terminationReason: "NO_TOOL_CALL",
        fullyIdle: false,
        continuationActive: false,
      },
      env,
    )
    assert.equal(stopRes.code, 0)
    assert.deepEqual(JSON.parse(stopRes.stdout), {})

    // 7. /ysk preview seeds a sample note for statusline without mutating global memory.
    const previewRes = await runScript(
      "scripts/hook-pre-invocation.mjs",
      {
        conversationId: "demo-preview-conv",
        transcriptPath,
        cwd: REPO_ROOT,
        modelName: "gemini-4-neon-high",
        lastUserInput: "<USER_REQUEST>/ysk preview ysk</USER_REQUEST>",
        initialNumSteps: 1,
      },
      env,
    )
    assert.equal(previewRes.code, 0)
    const previewSl = await runScript(
      "scripts/statusline.mjs",
      { conversation_id: "demo-preview-conv", terminal_width: 104 },
      env,
    )
    assert.equal(previewSl.code, 0)
    assert.ok(previewSl.stdout.includes("You should know"))
    assert.ok(previewSl.stdout.includes("preview"))

    const dismissPreviewRes = await runScript(
      "scripts/hook-pre-invocation.mjs",
      {
        conversationId: "demo-preview-conv",
        transcriptPath,
        cwd: REPO_ROOT,
        modelName: "gemini-4-neon-high",
        lastUserInput: "<USER_REQUEST>/ysk dismiss</USER_REQUEST>",
        initialNumSteps: 2,
      },
      env,
    )
    assert.equal(dismissPreviewRes.code, 0)
    assert.equal(await readPendingNote("demo-preview-conv", dir), null)

    // Brief wait for detached worker to finish before removing temp dir.
    await new Promise((r) => setTimeout(r, 300))

    console.log("RESULT demo ok")
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

await main()
