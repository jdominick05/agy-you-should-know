// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { inScope } from "../src/lib.mjs"
import { getEffectiveOptions, maybeCheck } from "../src/observer.mjs"
import { writeLatestSession } from "../src/storage.mjs"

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
    terminationReason,
    fullyIdle,
    continuationActive,
  } = input ?? {}

  const resolvedCwd =
    typeof cwd === "string" && cwd.trim()
      ? cwd.trim()
      : Array.isArray(workspacePaths) && typeof workspacePaths[0] === "string"
        ? workspacePaths[0].trim()
        : ""

  if (typeof conversationId === "string" && conversationId.trim()) {
    try {
      await writeLatestSession({
        conversationId: conversationId.trim(),
        transcriptPath: typeof transcriptPath === "string" ? transcriptPath : "",
        cwd: resolvedCwd,
        modelName: typeof modelName === "string" ? modelName : "",
        updatedAt: Date.now(),
      })
    } catch {}
  }

  if (
    !conversationId ||
    terminationReason !== "NO_TOOL_CALL" ||
    fullyIdle !== true ||
    continuationActive === true ||
    !transcriptPath
  ) {
    return respond({})
  }

  const { options } = await getEffectiveOptions()
  if (!options.enabled || !inScope(resolvedCwd, options)) {
    return respond({})
  }

  if (options.afk) {
    const result = await maybeCheck({
      conversationId,
      transcriptPath,
      cwd: resolvedCwd,
      modelName,
    })
    if (result?.afk && result?.prompt) {
      return respond({ decision: "continue", reason: result.prompt })
    }
    return respond({})
  }

  const workerPath = fileURLToPath(new URL("./worker.mjs", import.meta.url))
  const payload = {
    conversationId,
    transcriptPath,
    cwd: resolvedCwd,
    modelName: typeof modelName === "string" ? modelName : "",
  }

  const child = spawn(process.execPath, [workerPath], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      YSK_WORKER_PAYLOAD: JSON.stringify(payload),
    },
  })
  child.on("error", () => {})
  child.unref()

  return respond({})
}

if (process.env.YSK_INTERNAL === "1") {
  respond({})
} else {
  main().catch(() => {
    respond({})
  })
}
