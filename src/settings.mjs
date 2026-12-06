// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Settings overrides and `/ysk` command parser/formatter for agy CLI.

import { SIDE_CALL_TIMEOUT_MS } from "./lease.mjs"

export const SETTINGS_VERSION = 1

export const DEFAULT_OPTIONS = Object.freeze({
  enabled: true,
  afk: false,
  observerModel: "gemini-4-hydrogen-low",
  every: 6,
  minMessages: 8,
  maxChecks: 0,
  maxTranscriptChars: 60_000,
  sideCallTimeoutMs: SIDE_CALL_TIMEOUT_MS,
  projects: [],
  exclude: [],
})

export const SETTING_LIMITS = {
  every: { min: 2, max: 100 },
  minMessages: { min: 2, max: 100 },
  maxChecks: { min: 0, max: 200 },
  maxTranscriptChars: { min: 8_000, max: 200_000 },
}

export const SETTING_KEYS = [
  "enabled",
  "afk",
  "observerModel",
  "every",
  "minMessages",
  "maxChecks",
  "maxTranscriptChars",
  "projects",
  "exclude",
]

const BOOLEAN_KEYS = new Set(["enabled", "afk"])
const INTEGER_KEYS = new Set(["every", "minMessages", "maxChecks", "maxTranscriptChars"])
const LIST_KEYS = new Set(["projects", "exclude"])
const MODEL_KEYS = new Set(["observerModel"])

const COMMAND_ALIASES = {
  maxchecks: "maxChecks",
  transcript: "maxTranscriptChars",
  maxtranscriptchars: "maxTranscriptChars",
  every: "every",
  minmessages: "minMessages",
  afk: "afk",
  observermodel: "observerModel",
  model: "observerModel",
  enabled: "enabled",
  projects: "projects",
  exclude: "exclude",
}

const LABELS = {
  enabled: "enabled",
  afk: "afk",
  observerModel: "observer model",
  every: "every",
  minMessages: "minMessages",
  maxChecks: "maxChecks",
  maxTranscriptChars: "transcript",
  projects: "projects allowlist",
  exclude: "exclude",
}

const USAGE = {
  enabled: "/ysk enabled on|off",
  afk: "/ysk afk on|off",
  observerModel: "/ysk observerModel <model-slug|session>",
  every: "/ysk every <2-100>",
  minMessages: "/ysk minMessages <2-100>",
  maxChecks: "/ysk maxChecks <0-200> (0 = unlimited)",
  maxTranscriptChars: "/ysk transcript <8000-200000>",
  projects: "/ysk projects add|remove|set <absolute path>",
  exclude: "/ysk exclude add|remove|set <absolute path>",
  preview: "/ysk preview [heads-up|ysk]",
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

/**
 * Normalize an agy model slug (e.g. `gemini-4-hydrogen-low`) or `"session"` /
 * `"same"` (meaning inherit the active session model).
 *
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function normalizeModelSlug(value) {
  if (typeof value !== "string") return undefined
  const text = value.trim()
  if (!text) return undefined
  if (/[\s\x00-\x1f\x7f]/.test(text)) return undefined
  if (!/^[A-Za-z0-9._:@/-]+$/.test(text)) return undefined
  const lower = text.toLowerCase()
  if (lower === "session" || lower === "same") return "session"
  return text
}

/**
 * Format a model slug for status and confirmation messages.
 *
 * @param {string | undefined} value
 */
export function formatModelRef(value) {
  if (typeof value !== "string" || !value.trim()) return "same as session"
  const trimmed = value.trim()
  return trimmed === "session" ? "same as session" : trimmed
}

export function boundedInteger(value, limit) {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined
  if (!Number.isSafeInteger(value)) return undefined
  if (value < limit.min || value > limit.max) return undefined
  return value
}

/**
 * An absolute POSIX, drive-letter, or UNC path.
 *
 * @param {string} value
 */
export function isAbsolutePath(value) {
  const text = typeof value === "string" ? value.trim() : ""
  if (!text) return false
  if (/[\x00-\x1f\x7f]/.test(text)) return false
  if (text.startsWith("/")) return true
  if (/^[A-Za-z]:[\\/]/.test(text)) return true
  if (/^\\\\[^\\]/.test(text)) return true
  return false
}

function normalizePathEntry(value) {
  if (typeof value !== "string") return undefined
  let text = value.trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      text = text.slice(1, -1).trim()
    }
  }
  return isAbsolutePath(text) ? text : undefined
}

export function normalizeOverride(key, value) {
  if (BOOLEAN_KEYS.has(key)) {
    return typeof value === "boolean" ? value : undefined
  }
  if (INTEGER_KEYS.has(key)) {
    return boundedInteger(value, SETTING_LIMITS[key])
  }
  if (LIST_KEYS.has(key)) {
    if (!Array.isArray(value)) return undefined
    const seen = new Set()
    const list = []
    for (const item of value) {
      const p = normalizePathEntry(item)
      if (!p) return undefined
      const folded = p.replace(/\\/g, "/").toLowerCase()
      if (seen.has(folded)) continue
      seen.add(folded)
      list.push(p)
    }
    return list
  }
  if (MODEL_KEYS.has(key)) {
    return normalizeModelSlug(value)
  }
  return undefined
}

export function readSettings(raw) {
  const empty = { version: SETTINGS_VERSION, updatedAt: 0, overrides: {} }
  if (!isPlainObject(raw) || raw.version !== SETTINGS_VERSION) return empty
  const updatedAt =
    typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0
      ? Math.floor(raw.updatedAt)
      : 0
  const overrides = {}
  if (isPlainObject(raw.overrides)) {
    for (const key of SETTING_KEYS) {
      if (!hasOwn(raw.overrides, key)) continue
      const value = normalizeOverride(key, raw.overrides[key])
      if (value !== undefined) overrides[key] = value
    }
  }
  return { version: SETTINGS_VERSION, updatedAt, overrides }
}

export function applyOverrides(base, overrides) {
  const result = { ...base }
  for (const key of SETTING_KEYS) {
    if (!hasOwn(overrides, key)) continue
    const value = normalizeOverride(key, overrides[key])
    if (value === undefined) continue
    result[key] = Array.isArray(value) ? [...value] : value
  }
  return result
}

export function mergeSettings(latest, patch) {
  const current = readSettings({
    version: SETTINGS_VERSION,
    updatedAt: latest?.updatedAt ?? 0,
    overrides: latest?.overrides ?? {},
  })
  const overrides = { ...current.overrides }
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (!SETTING_KEYS.includes(key)) continue
    if (value === null || value === undefined) {
      delete overrides[key]
      continue
    }
    const normalized = normalizeOverride(key, value)
    if (normalized !== undefined) overrides[key] = normalized
  }
  const now = Date.now()
  return {
    version: SETTINGS_VERSION,
    updatedAt: Math.max(now, current.updatedAt + 1),
    overrides,
  }
}

function splitFirst(text, count) {
  const parts = []
  let rest = text
  for (let index = 0; index < count; index++) {
    const at = rest.search(/\s/)
    if (at < 0) {
      parts.push(rest)
      rest = ""
      break
    }
    parts.push(rest.slice(0, at))
    rest = rest.slice(at).trimStart()
  }
  return { parts, rest }
}

function commandKey(token) {
  if (!token) return undefined
  return COMMAND_ALIASES[token.toLowerCase()]
}

function usageFor(key) {
  return USAGE[key] ?? "/ysk help"
}

function error(message, key) {
  return { kind: "error", message, usage: usageFor(key) }
}

function parseInteger(key, value) {
  if (!/^-?\d+$/.test(value)) {
    return error(`${LABELS[key]} must be an integer from ${SETTING_LIMITS[key].min} to ${SETTING_LIMITS[key].max}.`, key)
  }
  const number = Number(value)
  if (boundedInteger(number, SETTING_LIMITS[key]) === undefined) {
    return error(`${LABELS[key]} must be an integer from ${SETTING_LIMITS[key].min} to ${SETTING_LIMITS[key].max}.`, key)
  }
  return { kind: "set", key, value: number }
}

function parseBoolean(key, value) {
  const text = String(value ?? "").toLowerCase()
  if (text !== "on" && text !== "off") {
    return error(`${LABELS[key]} must be on or off.`, key)
  }
  return { kind: "set", key, value: text === "on" }
}

function parseList(key, action, p) {
  const op = String(action ?? "").toLowerCase()
  if (op !== "add" && op !== "remove" && op !== "set") {
    return error(`${LABELS[key]} needs add, remove or set.`, key)
  }
  const value = normalizePathEntry(p)
  if (!value) return error("Path must be absolute.", key)
  return { kind: "list", key, op, path: value }
}

/**
 * Parse the text after `/ysk`. Empty text is status.
 *
 * @param {string} text
 */
export function parseCommand(text) {
  const raw = String(text ?? "").trim()
  if (!raw) return { kind: "status" }

  const { parts, rest } = splitFirst(raw, 1)
  const head = parts[0] ?? ""
  const lower = head.toLowerCase()

  if (lower === "help") {
    if (rest) return error("help takes no arguments.")
    return { kind: "help" }
  }

  if (lower === "memory") {
    if (rest) return error("memory takes no arguments.")
    return { kind: "memory" }
  }

  if (lower === "read" || lower === "show") {
    if (rest) return error(`${lower} takes no arguments.`)
    return { kind: "note_action", action: "read" }
  }

  if (lower === "check") {
    if (rest) return error("check takes no arguments.")
    return { kind: "note_action", action: "check" }
  }

  if (lower === "useful") {
    return { kind: "note_action", action: "useful", ...(rest ? { extra: rest } : {}) }
  }

  if (lower === "ask") {
    return { kind: "note_action", action: "ask", ...(rest ? { extra: rest } : {}) }
  }

  if (lower === "known" || lower === "knew") {
    if (rest) return error(`${lower} takes no arguments.`)
    return { kind: "note_action", action: "known" }
  }

  if (lower === "not-useful" || lower === "not_useful" || lower === "noise") {
    if (rest) return error(`${lower} takes no arguments.`)
    return { kind: "note_action", action: "not_useful" }
  }

  if (lower === "dismiss") {
    if (rest) return error("dismiss takes no arguments.")
    return { kind: "note_action", action: "dismiss" }
  }

  if (lower === "preview") {
    const arg = rest.trim().toLowerCase()
    if (!arg || arg === "heads-up" || arg === "heads_up" || arg === "headsup") {
      return { kind: "note_action", action: "preview", variant: "heads-up" }
    }
    if (arg === "ysk" || arg === "you-should-know" || arg === "you_should_know") {
      return { kind: "note_action", action: "preview", variant: "ysk" }
    }
    return error("preview takes optional 'heads-up' or 'ysk'.", "preview")
  }

  if (lower === "reset") {
    const target = rest.trim()
    if (!target) return { kind: "reset", all: true }
    if (target.toLowerCase() === "all") {
      return /\s/.test(target) ? error("reset all takes no more arguments.") : { kind: "reset", all: true }
    }
    if (/^memory\b/i.test(target)) {
      return target.toLowerCase() === "memory"
        ? { kind: "reset", all: false, memory: true }
        : error("reset memory takes no more arguments.")
    }
    if (/\s/.test(target)) return error("reset takes one setting name or all.")
    const key = commandKey(target)
    if (!key) return error("Unknown setting to reset.", "reset")
    return { kind: "reset", all: false, key }
  }

  const key = commandKey(head)
  if (!key) return error("Unknown setting or subcommand.", "help")

  if (INTEGER_KEYS.has(key)) {
    if (!rest || /\s/.test(rest)) return error(`Usage: ${usageFor(key)}`, key)
    return parseInteger(key, rest)
  }

  if (BOOLEAN_KEYS.has(key)) {
    if (!rest || /\s/.test(rest)) return error(`Usage: ${usageFor(key)}`, key)
    return parseBoolean(key, rest)
  }

  if (LIST_KEYS.has(key)) {
    const split = splitFirst(rest, 1)
    const action = split.parts[0] ?? ""
    const listPath = split.rest.trim()
    if (!action) return error(`Usage: ${usageFor(key)}`, key)
    if (!listPath) return error("Path must be absolute.", key)
    return parseList(key, action, listPath)
  }

  if (MODEL_KEYS.has(key)) {
    if (!rest || /\s/.test(rest)) return error(`Usage: ${usageFor(key)}`, key)
    const model = normalizeModelSlug(rest)
    if (!model) {
      return error("Observer model must be a valid agy model slug (or `session`) with no spaces.", key)
    }
    return { kind: "set", key, value: model }
  }

  return error("Unknown setting or subcommand.", "help")
}

export function formatStatus(input) {
  const { options, overrides, checks, pendingNote } = input
  const keys = SETTING_KEYS.filter((key) => hasOwn(overrides, key))
  const mark = (key) => (hasOwn(overrides, key) ? " (override)" : "")
  const count = (value) => {
    const number = Array.isArray(value) ? value.length : 0
    return `${number} ${number === 1 ? "entry" : "entries"}`
  }
  const observer = formatModelRef(options.observerModel)
  return [
    "You should know settings",
    "",
    `enabled: ${options.enabled ? "on" : "off"}${mark("enabled")}`,
    options.maxChecks > 0 ? `checks: ${checks} / ${options.maxChecks}` : `checks: ${checks}`,
    `cadence: first at ${options.minMessages}, then every ${options.every} assistant messages`,
    `transcript: ${options.maxTranscriptChars} characters${mark("maxTranscriptChars")}`,
    `afk: ${options.afk ? "on" : "off"}${mark("afk")}`,
    `observer model: ${observer}${mark("observerModel")}`,
    `projects allowlist: ${count(options.projects)}${mark("projects")}`,
    `exclude: ${count(options.exclude)}${mark("exclude")}`,
    `overrides: ${keys.length ? keys.map((key) => LABELS[key]).join(", ") : "none"}`,
    `pending note: ${pendingNote ? `${pendingNote.tag} (${pendingNote.line})` : "none"}`,
    "",
    "Defaults are built in; /ysk reset falls back to them.",
  ].join("\n")
}

export function formatMemoryStatus(input) {
  const count = (value) => (Array.isArray(value) ? value.length : 0)
  return [
    "You should know memory",
    "",
    `useful: ${count(input?.useful)}`,
    `dismissed: ${count(input?.dismissed)}`,
    `known: ${count(input?.known)}`,
    `seen: ${count(input?.seen)}`,
    "",
    "The useful and dismissed examples are sent in the observer prompt. Nothing is trained or uploaded.",
    "Use /ysk reset memory to clear useful and dismissed; known and seen are unchanged.",
  ].join("\n")
}

export function formatHelp() {
  return [
    "You should know (agy CLI)",
    "",
    "Note actions:",
        "/ysk read — show the pending note for this conversation",
    "/ysk preview [heads-up|ysk] — seed a sample note card without changing memory",
    "/ysk check — run an observer check right now",
    "/ysk useful [question] — attach note to prompt, ask agent, record positive example",
    "/ysk ask [question] — attach note to prompt and ask agent (neutral)",
    "/ysk known — mark topic as known so it is not offered again",
    "/ysk not-useful — clear note and record negative example",
    "/ysk dismiss — clear note neutrally without feedback",
    "",
    "Settings:",
    "/ysk — show effective settings, checks used, and pending note",
    "/ysk help — show this list",
    "/ysk memory — show useful, dismissed, known and seen counts",
    "/ysk enabled on|off",
    "/ysk afk on|off",
    "/ysk observerModel <model-slug|session>",
    "/ysk every <2-100>",
    "/ysk minMessages <2-100>",
    "/ysk maxChecks <0-200> (0 = unlimited)",
    "/ysk transcript <8000-200000>",
    "/ysk projects add|remove|set <absolute path>",
    "/ysk exclude add|remove|set <absolute path>",
    "/ysk reset [key|all]",
    "/ysk reset memory",
    "",
    "Changes are stored in plugin data; reset falls back to defaults.",
    "reset all clears settings overrides only; reset memory clears useful/dismissed learning.",
  ].join("\n")
}

function foldPath(value) {
  return String(value ?? "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase()
}

export function applyListChange(current, action) {
  const list = Array.isArray(current) ? current.slice() : []
  const folded = foldPath(action.path)
  const has = (item) => foldPath(item) === folded
  if (action.op === "add") {
    if (list.some(has)) return { list, changed: false }
    return { list: [...list, action.path], changed: true }
  }
  if (action.op === "remove") {
    const next = list.filter((item) => !has(item))
    return { list: next, changed: next.length !== list.length }
  }
  const changed = list.length !== 1 || !has(list[0])
  return { list: [action.path], changed }
}

export function formatChange(action, state) {
  const { options } = state
  if (action.kind === "set") {
    if (action.key === "observerModel") {
      return `${LABELS[action.key]} set to ${formatModelRef(action.value)} (override).`
    }
    if (action.key === "enabled" || action.key === "afk") {
      return `${LABELS[action.key]} ${action.value ? "on" : "off"} (override).`
    }
    if (action.key === "maxChecks" && action.value === 0) {
      return "maxChecks set to unlimited (override)."
    }
    return `${LABELS[action.key]} set to ${action.value} (override).`
  }
  if (action.kind === "list") {
    const label = LABELS[action.key]
    const count = options[action.key].length
    const warning =
      action.key === "projects" && count === 0
        ? " The allowlist is empty, so every project is allowed."
        : ""
    const verb = action.op === "add" ? "Added to" : action.op === "remove" ? "Removed from" : "Set"
    return `${verb} the ${label}: ${count} ${count === 1 ? "entry" : "entries"} (override).${warning}`
  }
  if (action.kind === "reset") {
    if (action.memory) {
      return "Memory cleared: useful and dismissed are empty; known and seen are unchanged."
    }
    if (action.all) return "All overrides cleared; settings use built-in defaults."
    const key = action.key
    if (key === "observerModel") {
      return `${LABELS[key]} reset to default: ${formatModelRef(options.observerModel)}.`
    }
    if (key === "projects" || key === "exclude") {
      const count = options[key].length
      return `${LABELS[key]} reset to default: ${count} ${count === 1 ? "entry" : "entries"}.`
    }
    if (key === "enabled" || key === "afk") {
      return `${LABELS[key]} reset to default: ${options[key] ? "on" : "off"}.`
    }
    if (key === "maxChecks" && options.maxChecks === 0) {
      return "maxChecks reset to default: unlimited."
    }
    const suffix = key === "maxTranscriptChars" ? " characters" : ""
    return `${LABELS[key]} reset to default: ${options[key]}${suffix}.`
  }
  if (action.kind === "error") return `Refused: ${action.message}\n${action.usage}`
  return ""
}

export function hasOverride(overrides, key) {
  return hasOwn(overrides, key)
}
