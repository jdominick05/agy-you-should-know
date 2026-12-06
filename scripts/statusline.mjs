// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import { clipText, collapse, TAG_HEADS_UP, TAG_YOU_SHOULD_KNOW } from "../src/lib.mjs"
import { getEffectiveOptions } from "../src/observer.mjs"
import { loadSessionRecord, readChecking, readPendingNote } from "../src/storage.mjs"

const AMBER = "\x1b[33m"
const CYAN = "\x1b[36m"
const DIM = "\x1b[2m"
const RESET = "\x1b[0m"

const FULL_HINTS = " (/ysk read|useful|ask|known|dismiss)"
const SHORT_HINTS = " (/ysk)"

async function readStdin() {
  if (process.stdin.isTTY) return ""
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString("utf8")
}

function formatPendingLine(note, rawWidth) {
  const width = Math.max(40, Number.isFinite(Number(rawWidth)) && Number(rawWidth) > 0 ? Math.floor(Number(rawWidth)) : 100)
  const tag = note?.tag === TAG_HEADS_UP ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
  const color = tag === TAG_HEADS_UP ? AMBER : CYAN
  const cleanLine = collapse(note?.line)
  if (!cleanLine) return ""

  const prefixText = `● ${tag} · `
  const prefixLen = [...prefixText].length
  const fullHintsLen = [...FULL_HINTS].length
  const shortHintsLen = [...SHORT_HINTS].length

  let suffix = ""
  let lineBudget = Math.max(8, width - prefixLen)

  if (width >= prefixLen + fullHintsLen + 12) {
    suffix = `${DIM}${FULL_HINTS.slice(1)}${RESET}`
    suffix = ` ${suffix}`
    lineBudget = width - prefixLen - fullHintsLen
  } else if (width >= prefixLen + shortHintsLen + 12) {
    suffix = ` ${DIM}${SHORT_HINTS.slice(1)}${RESET}`
    lineBudget = width - prefixLen - shortHintsLen
  }

  const clipped = clipText(cleanLine, lineBudget)
  return `${color}● ${tag}${RESET} · ${clipped}${suffix}`
}

async function main() {
  const raw = await readStdin()
  if (!raw.trim()) return

  const input = JSON.parse(raw)
  const id =
    typeof input?.conversation_id === "string" && input.conversation_id.trim()
      ? input.conversation_id.trim()
      : typeof input?.session_id === "string" && input.session_id.trim()
        ? input.session_id.trim()
        : ""

  if (!id) return

  const pending = await readPendingNote(id)
  if (pending?.note) {
    const out = formatPendingLine(pending.note, input?.terminal_width)
    if (out) process.stdout.write(`${out}\n`)
    return
  }

  const checking = await readChecking(id)
  if (checking) {
    process.stdout.write(`${DIM}◌ YSK · checking…${RESET}\n`)
    return
  }

  const [{ options }, record] = await Promise.all([
    getEffectiveOptions(),
    loadSessionRecord(id),
  ])

  if (!options.enabled) {
    process.stdout.write(`${DIM}◌ YSK · off (/ysk enabled on)${RESET}\n`)
    return
  }

  const checks = Number.isFinite(record?.checks) ? record.checks : 0
  if (checks > 0) {
    const noun = checks === 1 ? "check" : "checks"
    process.stdout.write(`${DIM}◌ YSK · ${checks} ${noun} (no note) · /ysk${RESET}\n`)
    return
  }

  process.stdout.write(`${DIM}◌ YSK · watching · /ysk${RESET}\n`)
}

main()
  .catch(() => {})
  .finally(() => {
    process.exit(0)
  })
