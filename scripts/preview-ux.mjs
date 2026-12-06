// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Renders all CLI statusLine UX states under a faithful mock of agy's composer
// and bottom status bar for visual verification.

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import {
  BLUE,
  BORDER,
  DIM,
  RESET,
  formatCheckingStatus,
  formatIdleStatus,
  formatPendingCard,
  visualWidth,
} from "./statusline.mjs"

const GREEN = "\x1b[38;5;42m"
const TEAL_RULE = "\x1b[38;5;36m"

function mockAgyChrome(width = 104, { includeSwarm = false } = {}) {
  const rule = `${TEAL_RULE}${"─".repeat(width)}${RESET}`
  const divider = `${BORDER}${"─".repeat(width)}${RESET}`
  const left = `${DIM}esc to cancel${RESET}`
  const right = `${DIM}auto · Gemini 4 Neon · high · /tasks${RESET}`
  const gap = Math.max(2, width - visualWidth(left) - visualWidth(right))
  const lines = [rule, `${BLUE}>${RESET} `, rule]
  if (includeSwarm) {
    lines.push(
      ` ${GREEN}●${RESET} Swarm(agy-you-should-know)  Done ${DIM}· 13 posts ·${RESET} ${BLUE}alt+s${RESET} ${DIM}board ·${RESET} ${BLUE}alt+x${RESET} ${DIM}dismiss${RESET}`,
      divider,
    )
  }
  lines.push(`${left}${" ".repeat(gap)}${right}`)
  return lines.join("\n")
}

export function renderAllStates() {
  const sections = [
    {
      title: "1. Idle — watching (0 checks)",
      width: 104,
      chrome: true,
      includeSwarm: true,
      body: formatIdleStatus({ enabled: true, checks: 0 }),
    },
    {
      title: "2. Idle — N checks",
      width: 104,
      chrome: false,
      body: formatIdleStatus({ enabled: true, checks: 8 }),
    },
    {
      title: "3. Idle — disabled (off)",
      width: 104,
      chrome: false,
      body: formatIdleStatus({ enabled: false, checks: 0 }),
    },
    {
      title: "4. Checking",
      width: 104,
      chrome: false,
      body: formatCheckingStatus(),
    },
    {
      title: "5. Pending card — Heads up (104 cols, preview)",
      width: 104,
      chrome: true,
      body: formatPendingCard(
        {
          line: "Role cache keys omit tenant id across workspaces.",
          tag: "Heads up",
          explanation: [
            "**Cross-tenant cache collision**",
            "- Cache lookups key only on `userId`, so workspace B can inherit workspace A's roles.",
            "- Prefix keys with `tenantId` before wiring the shared cache store.",
          ].join("\n"),
        },
        104,
        { sample: true },
      ),
    },
    {
      title: "6. Pending card — You should know (104 cols)",
      width: 104,
      chrome: false,
      body: formatPendingCard(
        {
          line: "SQLite WAL checkpoints wait on the oldest open read snapshot.",
          tag: "You should know",
          explanation: [
            "**Unbounded WAL growth under long reads**",
            "- Keeping a read transaction open across requests blocks `PASSIVE` checkpoints from reusing earlier frames.",
            "- Close read snapshots promptly or use a short-lived connection for background reads.",
          ].join("\n"),
        },
        104,
      ),
    },
    {
      title: "7. Narrow terminal card (68 cols)",
      width: 68,
      chrome: true,
      body: formatPendingCard(
        {
          line: "Retry loop re-queues failed jobs with the same idempotency key and zero backoff.",
          tag: "Heads up",
          explanation: [
            "**Thundering herd on downstream API**",
            "- Rapid retries trip rate limits across all workers simultaneously.",
          ].join("\n"),
        },
        68,
      ),
    },
    {
      title: "8. Long explanation truncation (104 cols)",
      width: 104,
      chrome: false,
      body: formatPendingCard(
        {
          line: "Prepared statement cache exceeds server limit when dynamic IN-lists vary in arity.",
          tag: "You should know",
          explanation: [
            "**Plan cache churn per query shape**",
            "- Each distinct parameter count compiles and caches a separate prepared statement slot.",
            "- Under burst traffic with 1..500 ids, server memory climbs until eviction storms start.",
            "- Batch into fixed power-of-two bucket sizes or pass a single array parameter via `ANY($1)`.",
            "- Also check connection pooler mode: transaction pooling requires disabling client-side prepare.",
            "- Monitor `pg_prepared_statements` count before rollout to verify steady-state footprint.",
            "- Otherwise latency spikes appear only under production cardinality.",
          ].join("\n"),
        },
        104,
      ),
    },
  ]

  const out = []
  for (const s of sections) {
    out.push(`${DIM}── ${s.title} ──${RESET}`)
    if (s.chrome) {
      out.push(mockAgyChrome(s.width, { includeSwarm: Boolean(s.includeSwarm) }))
    }
    out.push(s.body)
    out.push("")
  }
  return out.join("\n")
}

const isMain = (() => {
  if (!process.argv[1]) return false
  try {
    return (
      fs.realpathSync(path.resolve(process.argv[1])) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    )
  } catch {
    return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
  }
})()

if (isMain) {
  process.stdout.write(`${renderAllStates()}\n`)
}
