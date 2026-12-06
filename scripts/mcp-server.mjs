// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import { formatNote } from "../src/lib.mjs"
import { handleYskCommand, markKnown, maybeCheck, recordFeedback } from "../src/observer.mjs"
import { appendLog, readLatestSession } from "../src/storage.mjs"

const SERVER_INFO = { name: "you-should-know", version: "0.1.0" }
const DEFAULT_PROTOCOL_VERSION = "2024-11-05"

const TOOLS = [
  {
    name: "you_should_know_check",
    description: "Run an immediate side-observer check for the active or specified session.",
    inputSchema: {
      type: "object",
      properties: {
        conversationId: {
          type: "string",
          description: "Optional conversation ID (defaults to latest active session).",
        },
        transcriptPath: {
          type: "string",
          description: "Optional path to transcript.jsonl (defaults to latest active session).",
        },
        cwd: {
          type: "string",
          description: "Optional working directory (defaults to latest active session).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "you_should_know_mark_known",
    description: "Mark a side-observer note line as already known so it is not offered again.",
    inputSchema: {
      type: "object",
      properties: {
        line: {
          type: "string",
          description: "The exact note line to mark as known.",
        },
        conversationId: {
          type: "string",
          description: "Optional conversation ID (defaults to latest active session).",
        },
      },
      required: ["line"],
      additionalProperties: false,
    },
  },
  {
    name: "you_should_know_feedback",
    description: "Record useful or not_useful feedback for a side-observer note.",
    inputSchema: {
      type: "object",
      properties: {
        line: {
          type: "string",
          description: "The exact note line.",
        },
        verdict: {
          type: "string",
          enum: ["useful", "not_useful"],
          description: "Whether the note was useful or not_useful.",
        },
        tag: {
          type: "string",
          description: "Optional tag (You should know or Heads up).",
        },
      },
      required: ["line", "verdict"],
      additionalProperties: false,
    },
  },
  {
    name: "you_should_know_command",
    description: "Execute a /ysk subcommand (status, help, preview, read, check, useful, ask, known, not-useful, dismiss, or settings).",
    inputSchema: {
      type: "object",
      properties: {
        args: {
          type: "string",
          description: "Arguments after /ysk (empty string for status).",
        },
        conversationId: {
          type: "string",
          description: "Optional conversation ID (defaults to latest active session).",
        },
      },
      additionalProperties: false,
    },
  },
]

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function sendResult(id, result) {
  send({ jsonrpc: "2.0", id, result })
}

function sendError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } })
}

function textResult(text, isError = false) {
  return {
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  }
}

async function resolveSessionContext(args = {}) {
  const hasId = typeof args.conversationId === "string" && args.conversationId.trim()
  const hasTranscript = typeof args.transcriptPath === "string" && args.transcriptPath.trim()
  const hasCwd = typeof args.cwd === "string" && args.cwd.trim()

  const latest =
    !hasId || !hasTranscript || !hasCwd ? await readLatestSession().catch(() => null) : null

  return {
    conversationId: hasId ? args.conversationId.trim() : latest?.conversationId || "",
    transcriptPath: hasTranscript ? args.transcriptPath.trim() : latest?.transcriptPath || "",
    cwd: hasCwd ? args.cwd.trim() : latest?.cwd || "",
    modelName: latest?.modelName || "",
  }
}

async function callTool(name, rawArgs) {
  const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {}

  if (name === "you_should_know_check") {
    const ctx = await resolveSessionContext(args)
    if (!ctx.conversationId || !ctx.transcriptPath) {
      return textResult("No active session transcript available to check.", true)
    }
    const result = await maybeCheck({ ...ctx, force: true })
    if (result?.note) {
      return textResult(formatNote(result.note))
    }
    return textResult("No new note for this session.")
  }

  if (name === "you_should_know_mark_known") {
    const line = typeof args.line === "string" ? args.line.trim() : ""
    if (!line) {
      return textResult("Parameter 'line' must be a non-empty string.", true)
    }
    const ctx = await resolveSessionContext({ conversationId: args.conversationId })
    const res = await markKnown(line, ctx.conversationId || undefined)
    if (!res?.ok) {
      return textResult("Could not mark note as known.", true)
    }
    return textResult("Marked note as known.")
  }

  if (name === "you_should_know_feedback") {
    const line = typeof args.line === "string" ? args.line.trim() : ""
    const verdict = args.verdict
    const tag = typeof args.tag === "string" ? args.tag : undefined
    if (!line) {
      return textResult("Parameter 'line' must be a non-empty string.", true)
    }
    if (verdict !== "useful" && verdict !== "not_useful") {
      return textResult("Parameter 'verdict' must be 'useful' or 'not_useful'.", true)
    }
    const res = await recordFeedback(line, verdict, tag)
    if (!res?.ok) {
      return textResult("Could not record feedback.", true)
    }
    return textResult(`Recorded feedback: ${verdict}.`)
  }

  if (name === "you_should_know_command") {
    const ctx = await resolveSessionContext({ conversationId: args.conversationId })
    const rawCmdArgs = typeof args.args === "string" ? args.args : ""
    const result = await handleYskCommand({
      rawArgs: rawCmdArgs,
      conversationId: ctx.conversationId,
      transcriptPath: ctx.transcriptPath,
      cwd: ctx.cwd,
      modelName: ctx.modelName,
    })
    if (result?.kind === "agent_prompt") {
      return textResult(result.systemMessage || result.userMarkdown || "")
    }
    return textResult(result?.markdown ?? "")
  }

  return null
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    if (msg && Object.prototype.hasOwnProperty.call(msg, "id")) {
      sendError(msg.id ?? null, -32600, "Invalid Request")
    }
    return
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined
  const id = msg.id
  const method = msg.method
  const params = msg.params ?? {}

  if (!hasId) {
    // Notification (e.g. notifications/initialized, notifications/cancelled) - ignore silently.
    return
  }

  try {
    if (method === "initialize") {
      const protocolVersion =
        typeof params?.protocolVersion === "string" && params.protocolVersion
          ? params.protocolVersion
          : DEFAULT_PROTOCOL_VERSION
      return sendResult(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      })
    }

    if (method === "ping") {
      return sendResult(id, {})
    }

    if (method === "tools/list") {
      return sendResult(id, { tools: TOOLS })
    }

    if (method === "tools/call") {
      const toolName = typeof params?.name === "string" ? params.name : ""
      if (!TOOLS.some((t) => t.name === toolName)) {
        return sendError(id, -32602, `Unknown tool: ${toolName}`)
      }
      const toolResult = await callTool(toolName, params?.arguments)
      return sendResult(id, toolResult)
    }

    return sendError(id, -32601, `Method not found: ${method}`)
  } catch (error) {
    const label = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    process.stderr.write(`mcp-server error: ${label}\n`)
    try {
      await appendLog(`mcp-server error: ${label}`)
    } catch {}
    return sendError(id, -32603, "Internal error")
  }
}

let buffer = ""
let queue = Promise.resolve()

function processLine(rawLine) {
  const line = rawLine.trim()
  if (!line) return

  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    sendError(null, -32700, "Parse error")
    return
  }

  queue = queue.then(() => handleMessage(msg))
}

process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  buffer += chunk
  let idx
  while ((idx = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, idx)
    buffer = buffer.slice(idx + 1)
    processLine(line)
  }
})

process.stdin.on("end", () => {
  if (buffer.trim()) {
    processLine(buffer)
    buffer = ""
  }
  queue.finally(() => process.exit(0))
})
