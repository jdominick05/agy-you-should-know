// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import { maybeCheck } from "../src/observer.mjs"
import { appendLog } from "../src/storage.mjs"

async function main() {
  if (process.env.YSK_INTERNAL === "1") return

  const raw = process.env.YSK_WORKER_PAYLOAD
  if (!raw) {
    await appendLog("worker: missing YSK_WORKER_PAYLOAD")
    return
  }

  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    await appendLog("worker: invalid JSON in YSK_WORKER_PAYLOAD")
    return
  }

  const conversationId = typeof payload?.conversationId === "string" ? payload.conversationId : ""
  const transcriptPath = typeof payload?.transcriptPath === "string" ? payload.transcriptPath : ""
  const cwd = typeof payload?.cwd === "string" ? payload.cwd : ""
  const modelName = typeof payload?.modelName === "string" ? payload.modelName : ""

  if (!conversationId || !transcriptPath) {
    await appendLog("worker: payload missing conversationId or transcriptPath")
    return
  }

  const result = await maybeCheck({
    conversationId,
    transcriptPath,
    cwd,
    modelName,
  })

  if (result?.note) {
    await appendLog(`worker: note ready (${result.note.tag}, afk=${Boolean(result.afk)})`)
  } else {
    await appendLog("worker: check completed (no note)")
  }
}

main()
  .catch(async (error) => {
    const label = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    try {
      await appendLog(`worker: error (${label})`)
    } catch {}
  })
  .finally(() => {
    process.exit(0)
  })
