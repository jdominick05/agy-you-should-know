// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import { unwrapUserRequest } from "../src/lib.mjs"
import { handleYskCommand } from "../src/observer.mjs"
import {
  loadSessionRecord,
  saveSessionRecord,
  writeLatestSession,
} from "../src/storage.mjs"

const YSK_COMMAND_RE = /^\/(?:you-should-know:)?ysk(?:\s+([\s\S]*))?$/i

function respond(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`, () => process.exit(0))
}

async function readStdin() {
  if (process.stdin.isTTY) return ""
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString("utf8")
}

async function main() {
  const raw = await readStdin()
  if (!raw.trim()) return respond({})

  const input = JSON.parse(raw)
  const {
    conversationId,
    transcriptPath,
    cwd,
    workspacePaths,
    modelName,
    lastUserInput,
    initialNumSteps,
  } = input ?? {}

  const resolvedCwd =
    typeof cwd === "string" && cwd.trim()
      ? cwd.trim()
      : Array.isArray(workspacePaths) && typeof workspacePaths[0] === "string"
        ? workspacePaths[0].trim()
        : ""

  const sessionId = typeof conversationId === "string" ? conversationId.trim() : ""

  if (sessionId) {
    try {
      await writeLatestSession({
        conversationId: sessionId,
        transcriptPath: typeof transcriptPath === "string" ? transcriptPath : "",
        cwd: resolvedCwd,
        modelName: typeof modelName === "string" ? modelName : "",
        updatedAt: Date.now(),
      })
    } catch {}
  }

  const rawText = unwrapUserRequest(lastUserInput)
  if (!rawText) return respond({})

  const fingerprint = `${initialNumSteps ?? ""}:${rawText}`
  if (sessionId) {
    const record = await loadSessionRecord(sessionId)
    if (record.lastHandledTurn === fingerprint) {
      return respond({})
    }
    await saveSessionRecord(sessionId, {
      ...record,
      lastHandledTurn: fingerprint,
    })
  }

  const match = YSK_COMMAND_RE.exec(rawText)
  if (match) {
    const result = await handleYskCommand({
      rawArgs: match[1] ?? "",
      conversationId: sessionId,
      transcriptPath,
      cwd: resolvedCwd,
      modelName,
    })

    if (result?.kind === "agent_prompt") {
      return respond({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: result.systemMessage,
            },
          },
        ],
      })
    }

    return respond({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: [
              "The `/ysk` command has ALREADY been executed by the plugin hook.",
              "Do NOT call any tools (do NOT call `you_should_know_command`).",
              "Reply to the user with the following output verbatim and nothing else:",
              "",
              result?.markdown ?? "",
            ].join("\n"),
          },
        },
      ],
    })
  }

  return respond({})
}

if (process.env.YSK_INTERNAL === "1") {
  respond({})
} else {
  main().catch(() => {
    respond({})
  })
}
