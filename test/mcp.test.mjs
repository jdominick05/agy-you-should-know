// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { loadGlobalState, readPendingNote, writeLatestSession, writePendingNote } from "../src/storage.mjs"

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const MCP_SCRIPT = path.join(REPO_ROOT, "scripts", "mcp-server.mjs")

function createMcpClient(dataDir) {
  const child = spawn(process.execPath, [MCP_SCRIPT], {
    cwd: REPO_ROOT,
    windowsHide: true,
    env: { ...process.env, YSK_DATA_DIR: dataDir },
    stdio: ["pipe", "pipe", "pipe"],
  })

  let stdoutBuffer = ""
  let stderr = ""
  const waiters = new Map()
  const unexpected = []

  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk
    let idx
    while ((idx = stdoutBuffer.indexOf("\n")) !== -1) {
      const line = stdoutBuffer.slice(0, idx).trim()
      stdoutBuffer = stdoutBuffer.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.id !== undefined && waiters.has(msg.id)) {
        const resolve = waiters.get(msg.id)
        waiters.delete(msg.id)
        resolve(msg)
      } else {
        unexpected.push(msg)
      }
    }
  })

  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk) => {
    stderr += chunk
  })

  let nextId = 1
  const request = (method, params) => {
    const id = nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(id)
        reject(new Error(`MCP request ${method} timed out; stderr=${stderr}`))
      }, 5000)
      waiters.set(id, (msg) => {
        clearTimeout(timer)
        resolve(msg)
      })
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
    })
  }

  const notify = (method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`)
  }

  const close = () =>
    new Promise((resolve) => {
      if (child.exitCode !== null) return resolve({ code: child.exitCode, stderr, unexpected })
      child.once("close", (code) => resolve({ code, stderr, unexpected }))
      child.stdin.end()
    })

  const forceKill = () => {
    try {
      if (child.exitCode === null) child.kill("SIGKILL")
    } catch {}
  }

  return { request, notify, close, forceKill }
}

test("mcp-server handles initialize, notifications/initialized, tools/list, and tools/call", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ysk-mcp-test-"))
  const client = createMcpClient(dir)
  try {
    await writeLatestSession(
      {
        conversationId: "conv-mcp-1",
        transcriptPath: "",
        cwd: dir,
        modelName: "gemini-4-hydrogen-low",
      },
      dir,
    )
    await writePendingNote(
      "conv-mcp-1",
      {
        conversationId: "conv-mcp-1",
        note: {
          line: "Retries share the same request ID.",
          tag: "Heads up",
          explanation: "**Duplicate charge risk**\nServer deduplicates by ID.",
        },
      },
      dir,
    )

    const init = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    })
    assert.equal(init.result.protocolVersion, "2024-11-05")
    assert.deepEqual(init.result.capabilities, { tools: {} })
    assert.equal(init.result.serverInfo.name, "you-should-know")

    client.notify("notifications/initialized", {})

    const list = await client.request("tools/list", {})
    const names = list.result.tools.map((t) => t.name)
    assert.deepEqual(names, [
      "you_should_know_check",
      "you_should_know_mark_known",
      "you_should_know_feedback",
      "you_should_know_command",
    ])

    const feedbackRes = await client.request("tools/call", {
      name: "you_should_know_feedback",
      arguments: {
        line: "Cache omits tenant key.",
        verdict: "useful",
        tag: "You should know",
      },
    })
    assert.equal(feedbackRes.result.isError, undefined)
    assert.equal(feedbackRes.result.content[0].text, "Recorded feedback: useful.")

    const knownRes = await client.request("tools/call", {
      name: "you_should_know_mark_known",
      arguments: {
        line: "Retries share the same request ID.",
      },
    })
    assert.equal(knownRes.result.isError, undefined)
    assert.equal(knownRes.result.content[0].text, "Marked note as known.")
    assert.equal(await readPendingNote("conv-mcp-1", dir), null)

    const globalState = await loadGlobalState(dir)
    assert.ok(globalState.feedback.some((f) => f.entry.includes("Cache omits tenant key.")))
    assert.ok(globalState.known.some((k) => k.line === "Retries share the same request ID."))

    const cmdStatus = await client.request("tools/call", {
      name: "you_should_know_command",
      arguments: { args: "" },
    })
    assert.ok(cmdStatus.result.content[0].text.includes("You should know settings"))

    const cmdSet = await client.request("tools/call", {
      name: "you_should_know_command",
      arguments: { args: "every 12" },
    })
    assert.ok(cmdSet.result.content[0].text.includes("every set to 12 (override)."))

    const { code, unexpected } = await client.close()
    assert.equal(code, 0)
    assert.deepEqual(unexpected, [])
  } finally {
    client.forceKill()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
