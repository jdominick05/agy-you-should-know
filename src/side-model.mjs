// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Side-model invocation over agy CLI stream-json stdio protocol.

import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

import { SIDE_CALL_TIMEOUT_MS, SideCallTimeout, callWithTimeout } from "./lease.mjs"
import { getDataDir } from "./storage.mjs"

const UNKNOWN_AGENT_RE =
  /unknown\s+agent|agent\s+["'`]?ysk-observer["'`]?\s+not\s+found|not\s+found.*ysk-observer|invalid\s+agent/i
const MAX_STDERR_BYTES = 16 * 1024

function buildArgs({ model, timeoutMs, useAgent }) {
  const timeoutSeconds = Math.max(5, Math.ceil(timeoutMs / 1000))
  const args = [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--disable-slash-commands",
    "--print-timeout",
    `${timeoutSeconds}s`,
  ]
  if (useAgent) {
    args.push("--agent", "ysk-observer")
  }
  if (model && model !== "session") {
    args.push("--model", model)
  }
  return args
}

function runOnce({ prompt, model, timeoutMs, agyBin, useAgent, observerCwd }) {
  const args = buildArgs({ model, timeoutMs, useAgent })

  return callWithTimeout((signal) => {
    return new Promise((resolve, reject) => {
      let settled = false
      let child
      let stderrText = ""
      let stdoutBuffer = ""
      let resultEvent = null
      let errorEvent = null

      const finish = (err, value) => {
        if (settled) return
        settled = true
        signal.removeEventListener("abort", onAbort)
        if (err) {
          if (typeof err === "object" && err !== null && stderrText && !err.stderr) {
            err.stderr = stderrText
          }
          reject(err)
        } else {
          resolve(value)
        }
      }

      const killChild = () => {
        if (!child || child.killed) return
        try {
          child.kill("SIGTERM")
        } catch {}
      }

      const onAbort = () => {
        killChild()
        finish(new SideCallTimeout())
      }

      if (signal.aborted) {
        finish(new SideCallTimeout())
        return
      }
      signal.addEventListener("abort", onAbort, { once: true })

      try {
        child = spawn(agyBin, args, {
          shell: false,
          windowsHide: true,
          cwd: observerCwd,
          env: { ...process.env, YSK_INTERNAL: "1" },
          stdio: ["pipe", "pipe", "pipe"],
        })
      } catch (err) {
        finish(err)
        return
      }

      const handleLine = (rawLine) => {
        const line = rawLine.trim()
        if (!line) return
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          return
        }
        if (!msg || typeof msg !== "object") return
        if (msg.event === "result") {
          resultEvent = msg.result && typeof msg.result === "object" ? msg.result : msg
        } else if (msg.event === "error" || msg.type === "error") {
          errorEvent = msg.error && typeof msg.error === "object" ? msg.error : msg
        }
      }

      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (chunk) => {
        stdoutBuffer += chunk
        let idx
        while ((idx = stdoutBuffer.indexOf("\n")) >= 0) {
          const line = stdoutBuffer.slice(0, idx)
          stdoutBuffer = stdoutBuffer.slice(idx + 1)
          handleLine(line)
        }
      })

      child.stderr.setEncoding("utf8")
      child.stderr.on("data", (chunk) => {
        if (stderrText.length < MAX_STDERR_BYTES) {
          stderrText += chunk.slice(0, MAX_STDERR_BYTES - stderrText.length)
        }
      })

      child.stdin.on("error", () => {})
      child.on("error", (err) => {
        finish(err)
      })

      child.on("close", (code) => {
        if (stdoutBuffer) {
          handleLine(stdoutBuffer)
          stdoutBuffer = ""
        }
        if (signal.aborted) {
          finish(new SideCallTimeout())
          return
        }
        if (resultEvent) {
          if (resultEvent.status === "SUCCESS") {
            finish(null, {
              text: String(resultEvent.response ?? ""),
              conversationId: resultEvent.conversation_id,
            })
            return
          }
          const detail =
            resultEvent.error ||
            resultEvent.message ||
            stderrText.trim() ||
            `agy side-model returned status ${resultEvent.status ?? "unknown"}`
          finish(new Error(String(detail)))
          return
        }

        const detail =
          errorEvent?.error ||
          errorEvent?.message ||
          stderrText.trim() ||
          `agy side-model exited with code ${code ?? "unknown"}`
        finish(new Error(String(detail)))
      })

      try {
        const inputLine = `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`
        child.stdin.end(inputLine, "utf8")
      } catch (err) {
        killChild()
        finish(err)
      }
    })
  }, timeoutMs)
}

export async function callAgySideModel({
  prompt,
  model,
  timeoutMs = SIDE_CALL_TIMEOUT_MS,
  agyBin = "agy",
  useAgent = true,
  dataDir,
}) {
  const dir = dataDir || getDataDir()
  const observerCwd = path.join(dir, "observer-cwd")
  await fs.promises.mkdir(observerCwd, { recursive: true, mode: 0o700 })

  const effectiveTimeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? Number(timeoutMs) : SIDE_CALL_TIMEOUT_MS

  try {
    return await runOnce({
      prompt,
      model,
      timeoutMs: effectiveTimeout,
      agyBin,
      useAgent,
      observerCwd,
    })
  } catch (err) {
    const combined = `${err?.message ?? ""}\n${err?.stderr ?? ""}`
    if (useAgent && !(err instanceof SideCallTimeout) && UNKNOWN_AGENT_RE.test(combined)) {
      return await runOnce({
        prompt,
        model,
        timeoutMs: effectiveTimeout,
        agyBin,
        useAgent: false,
        observerCwd,
      })
    }
    throw err
  }
}
