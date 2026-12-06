// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { TAG_HEADS_UP, TAG_YOU_SHOULD_KNOW, collapse, stripControl } from "../src/lib.mjs"
import { getEffectiveOptions } from "../src/observer.mjs"
import { loadSessionRecord, readChecking, readPendingNote } from "../src/storage.mjs"

export const AMBER = "\x1b[38;5;214m"
export const CYAN = "\x1b[38;5;81m"
export const BLUE = "\x1b[38;5;75m"
export const BORDER = "\x1b[38;5;240m"
export const BOLD = "\x1b[1m"
export const DIM = "\x1b[2m"
export const BRIGHT = "\x1b[97m"
export const RESET = "\x1b[0m"

const MAX_EXPLAIN_LINES = 6
const MIN_CARD_WIDTH = 40
const MAX_CARD_WIDTH = 104
const DEFAULT_TERM_WIDTH = 100

const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g
const GRAPHEME_SEGMENTER = new Intl.Segmenter("en", { granularity: "grapheme" })

const CARD_ACTIONS = [
  ["/ysk useful", "act"],
  ["/ysk ask", "ask"],
  ["/ysk known", "got it"],
  ["/ysk not-useful", "noise"],
  ["/ysk dismiss", "clear"],
]

export function stripAnsi(value) {
  return String(value ?? "").replace(ANSI_RE, "")
}

function isZeroWidthGrapheme(grapheme) {
  return /^[\p{Mn}\p{Me}\p{Cf}\p{Cc}]+$/u.test(grapheme)
}

function isWideCodePoint(cp) {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3040 && cp <= 0xa4cf && cp !== 0x303f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  )
}

export function graphemeWidth(grapheme) {
  if (!grapheme || isZeroWidthGrapheme(grapheme)) return 0
  if (/\p{Extended_Pictographic}/u.test(grapheme)) return 2
  for (const ch of grapheme) {
    const cp = ch.codePointAt(0)
    if (isWideCodePoint(cp)) return 2
  }
  return 1
}

export function visualWidth(value) {
  const plain = stripAnsi(value)
  let total = 0
  for (const { segment } of GRAPHEME_SEGMENTER.segment(plain)) {
    total += graphemeWidth(segment)
  }
  return total
}

function updateActiveSgr(active, code) {
  if (code === "\x1b[0m" || code === "\x1b[m") {
    active.length = 0
    return
  }
  if (code.endsWith("m")) {
    active.push(code)
  }
}

function tokenizeStyledText(text) {
  const tokens = []
  const input = String(text ?? "")
  let index = 0
  let currentWord = null
  let currentSpace = null

  const flushWord = () => {
    if (currentWord) {
      tokens.push(currentWord)
      currentWord = null
    }
  }
  const flushSpace = () => {
    if (currentSpace) {
      tokens.push(currentSpace)
      currentSpace = null
    }
  }

  while (index < input.length) {
    ANSI_RE.lastIndex = index
    const ansiMatch = ANSI_RE.exec(input)
    if (ansiMatch && ansiMatch.index === index) {
      const code = ansiMatch[0]
      if (currentWord) {
        currentWord.items.push({ kind: "ansi", raw: code })
      } else {
        flushSpace()
        tokens.push({ kind: "ansi", raw: code })
      }
      index += code.length
      continue
    }

    const nextAnsi = ansiMatch ? ansiMatch.index : input.length
    const chunk = input.slice(index, nextAnsi)
    for (const { segment } of GRAPHEME_SEGMENTER.segment(chunk)) {
      if (/^\s+$/.test(segment)) {
        flushWord()
        if (!currentSpace) {
          currentSpace = { kind: "space", raw: "", width: 0 }
        }
        currentSpace.raw += segment
        currentSpace.width += segment.length
      } else {
        flushSpace()
        if (!currentWord) {
          currentWord = { kind: "word", items: [], width: 0 }
        }
        const w = graphemeWidth(segment)
        currentWord.items.push({ kind: "grapheme", raw: segment, width: w })
        currentWord.width += w
      }
    }
    index = nextAnsi
  }

  flushWord()
  flushSpace()
  return tokens
}

export function wrapAnsiText(text, maxWidth) {
  const budget = Math.max(4, Math.floor(maxWidth))
  const tokens = tokenizeStyledText(text)
  const lines = []
  const activeSgr = []

  let line = ""
  let lineWidth = 0
  let pendingSpace = null

  const commitLine = () => {
    const suffix = activeSgr.length > 0 ? RESET : ""
    lines.push(`${line}${suffix}`)
    line = activeSgr.join("")
    lineWidth = 0
    pendingSpace = null
  }

  const pushHardWrappedWord = (word) => {
    for (const item of word.items) {
      if (item.kind === "ansi") {
        line += item.raw
        updateActiveSgr(activeSgr, item.raw)
        continue
      }
      if (lineWidth > 0 && lineWidth + item.width > budget) {
        commitLine()
      }
      line += item.raw
      lineWidth += item.width
    }
  }

  for (const token of tokens) {
    if (token.kind === "ansi") {
      line += token.raw
      updateActiveSgr(activeSgr, token.raw)
      continue
    }
    if (token.kind === "space") {
      if (lineWidth > 0) {
        pendingSpace = token
      }
      continue
    }
    const spaceWidth = pendingSpace ? pendingSpace.width : 0
    if (lineWidth > 0 && lineWidth + spaceWidth + token.width <= budget) {
      if (pendingSpace) {
        line += pendingSpace.raw
        lineWidth += pendingSpace.width
        pendingSpace = null
      }
      for (const item of token.items) {
        line += item.raw
        if (item.kind === "ansi") updateActiveSgr(activeSgr, item.raw)
      }
      lineWidth += token.width
      continue
    }

    if (lineWidth > 0) {
      commitLine()
    }
    pendingSpace = null

    if (token.width <= budget) {
      for (const item of token.items) {
        line += item.raw
        if (item.kind === "ansi") updateActiveSgr(activeSgr, item.raw)
      }
      lineWidth += token.width
    } else {
      pushHardWrappedWord(token)
    }
  }

  if (lineWidth > 0 || lines.length === 0) {
    const suffix = activeSgr.length > 0 ? RESET : ""
    lines.push(`${line}${suffix}`)
  }

  return lines
}

export function resolveCardWidth(rawWidth) {
  const parsed = Number(rawWidth)
  const termWidth = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_TERM_WIDTH
  return Math.max(MIN_CARD_WIDTH, Math.min(MAX_CARD_WIDTH, termWidth))
}

function renderBoldInline(text) {
  return String(text ?? "").replace(/\*\*([^*]+)\*\*/g, (_, inner) => `${BOLD}${inner}${RESET}`)
}

function formatExplanationLines(explanation, innerWidth) {
  const clean = stripControl(explanation).replace(/\r\n?/g, "\n").replace(/\t/g, "  ").trim()
  if (!clean) return []

  const rawLines = clean.replace(/\n{3,}/g, "\n\n").split("\n")
  const wrapped = []

  for (const rawLine of rawLines) {
    if (!rawLine.trim()) {
      if (wrapped.length > 0 && wrapped[wrapped.length - 1] !== "") {
        wrapped.push("")
      }
      continue
    }

    const bulletMatch = /^(\s*)[-*•]\s+(.*)$/.exec(rawLine)
    if (bulletMatch) {
      const indent = bulletMatch[1].slice(0, 4)
      const prefix = `${indent}• `
      const contIndent = `${indent}  `
      const bodyWidth = Math.max(8, innerWidth - visualWidth(prefix))
      const bodyLines = wrapAnsiText(renderBoldInline(bulletMatch[2].trim()), bodyWidth)
      bodyLines.forEach((part, idx) => {
        wrapped.push(`${idx === 0 ? prefix : contIndent}${part}`)
      })
      continue
    }

    const formatted = renderBoldInline(rawLine.trim())
    for (const part of wrapAnsiText(formatted, innerWidth)) {
      wrapped.push(part)
    }
  }

  while (wrapped.length > 0 && wrapped[wrapped.length - 1] === "") {
    wrapped.pop()
  }

  if (wrapped.length <= MAX_EXPLAIN_LINES) {
    return wrapped
  }

  const kept = wrapped.slice(0, MAX_EXPLAIN_LINES - 1)
  while (kept.length > 0 && kept[kept.length - 1] === "") {
    kept.pop()
  }
  kept.push(`${DIM}…${RESET} ${BLUE}/ysk read${RESET}`)
  return kept
}

function formatActionFooter(innerWidth) {
  const sep = ` ${DIM}·${RESET} `
  const sepWidth = 3
  const lines = []
  let current = ""
  let currentWidth = 0

  for (const [cmd, label] of CARD_ACTIONS) {
    const rendered = `${BLUE}${cmd}${RESET} ${DIM}${label}${RESET}`
    const itemWidth = visualWidth(rendered)
    if (currentWidth === 0) {
      current = rendered
      currentWidth = itemWidth
    } else if (currentWidth + sepWidth + itemWidth <= innerWidth) {
      current += `${sep}${rendered}`
      currentWidth += sepWidth + itemWidth
    } else {
      lines.push(current)
      current = rendered
      currentWidth = itemWidth
    }
  }

  if (current) lines.push(current)
  return lines
}

function frameCardRow(content, innerWidth) {
  const used = visualWidth(content)
  const pad = Math.max(0, innerWidth - used)
  return `${BORDER}│${RESET} ${content}${" ".repeat(pad)} ${BORDER}│${RESET}`
}

export function formatPendingCard(note, rawWidth, { sample = false } = {}) {
  const cleanLine = collapse(stripControl(note?.line))
  if (!cleanLine) return ""

  const boxWidth = resolveCardWidth(rawWidth)
  const innerWidth = boxWidth - 4
  const tag = note?.tag === TAG_HEADS_UP ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW
  const headerColor = tag === TAG_HEADS_UP ? AMBER : CYAN
  const isSample = Boolean(sample || note?.sample)

  const header =
    `${BOLD}${headerColor}● ${tag}${RESET}` + (isSample ? `${DIM} · preview${RESET}` : "")

  const headlineLines = wrapAnsiText(`${BRIGHT}${cleanLine}${RESET}`, innerWidth)
  const explainLines = formatExplanationLines(note?.explanation, innerWidth)
  const footerLines = formatActionFooter(innerWidth)

  const rows = [
    `${BORDER}╭${"─".repeat(boxWidth - 2)}╮${RESET}`,
    frameCardRow(header, innerWidth),
    ...headlineLines.map((line) => frameCardRow(line, innerWidth)),
  ]

  if (explainLines.length > 0) {
    rows.push(frameCardRow("", innerWidth))
    for (const line of explainLines) {
      rows.push(frameCardRow(line, innerWidth))
    }
  }

  rows.push(frameCardRow("", innerWidth))
  for (const line of footerLines) {
    rows.push(frameCardRow(line, innerWidth))
  }
  rows.push(`${BORDER}╰${"─".repeat(boxWidth - 2)}╯${RESET}`)

  return rows.join("\n")
}

export function formatIdleStatus({ enabled = true, checks = 0 } = {}) {
  if (!enabled) {
    return `${DIM}○ ysk · off · ${RESET}${BLUE}/ysk enabled on${RESET}`
  }
  const count = Number.isFinite(checks) && checks > 0 ? Math.floor(checks) : 0
  if (count > 0) {
    const noun = count === 1 ? "check" : "checks"
    return `${DIM}○ ysk · ${count} ${noun} · ${RESET}${BLUE}/ysk${RESET}`
  }
  return `${DIM}○ ysk · watching · ${RESET}${BLUE}/ysk${RESET}`
}

export function formatCheckingStatus() {
  return `${CYAN}◐${RESET} ${DIM}ysk · checking…${RESET}`
}

export async function renderStatusline(input, dataDir) {
  const id =
    typeof input?.conversation_id === "string" && input.conversation_id.trim()
      ? input.conversation_id.trim()
      : typeof input?.session_id === "string" && input.session_id.trim()
        ? input.session_id.trim()
        : ""

  if (!id) return ""

  const pending = await readPendingNote(id, dataDir)
  if (pending?.note) {
    return formatPendingCard(pending.note, input?.terminal_width, {
      sample: Boolean(pending.sample || pending.note.sample),
    })
  }

  const checking = await readChecking(id, dataDir)
  if (checking) {
    return formatCheckingStatus()
  }

  const [{ options }, record] = await Promise.all([
    getEffectiveOptions(dataDir),
    loadSessionRecord(id, dataDir),
  ])

  return formatIdleStatus({
    enabled: options.enabled,
    checks: Number.isFinite(record?.checks) ? record.checks : 0,
  })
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
  if (!raw.trim()) return
  const input = JSON.parse(raw)
  const out = await renderStatusline(input)
  if (out) process.stdout.write(`${out}\n`)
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
  main()
    .catch(() => {})
    .finally(() => {
      process.exit(0)
    })
}
