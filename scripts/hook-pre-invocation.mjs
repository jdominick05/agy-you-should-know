// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import { formatUserCard, unwrapUserRequest } from "../src/lib.mjs"
import { handleYskCommand } from "../src/observer.mjs"
import {
  loadSessionRecord,
  readPendingNote,
  saveSessionRecord,
  writeLatestSession,
  writePendingNote,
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
              metadata: { user_markdown: result.userMarkdown },
            },
          },
        ],
      })
    }

    return respond({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: "",
            metadata: { user_markdown: result?.markdown ?? "" },
          },
        },
      ],
      terminationBehavior: "terminate",
    })
  }

  if (!sessionId) return respond({})

  const pending = await readPendingNote(sessionId)
  if (pending && !pending.shownAt && pending.note) {
    await writePendingNote(sessionId, {
      ...pending,
      shownAt: Date.now(),
    })
    return respond({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: "",
            metadata: { user_markdown: formatUserCard(pending.note) },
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
