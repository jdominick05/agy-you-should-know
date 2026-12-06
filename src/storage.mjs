// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Persistent state, settings, session tracking, and logging for agy-you-should-know.

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import {
  DISMISSED_MAX,
  KNOWN_MAX,
  SEEN_MAX,
  SESSIONS_MAX,
  TAG_HEADS_UP,
  TAG_YOU_SHOULD_KNOW,
  USEFUL_MAX,
  collapse,
  memoryEntry,
  memoryEntryKey,
  noteKey,
} from "./lib.mjs"
import {
  COMMAND_LEASE_TTL_MS,
  LEASE_TTL_MS,
  acquireCheckLease,
  releaseCheckLease,
} from "./lease.mjs"
import { SETTINGS_VERSION, mergeSettings, readSettings } from "./settings.mjs"

const LOG_MAX_BYTES = 512 * 1024
const LOG_KEEP_BYTES = 256 * 1024
const LEASE_RETRY_ATTEMPTS = 10
const LEASE_RETRY_WAIT_MS = 25

export function getDataDir() {
  const override = process.env.YSK_DATA_DIR?.trim()
  return (
    override ||
    path.join(os.homedir(), ".gemini", "antigravity-cli", "plugin-data", "you-should-know")
  )
}

function resolveDataDir(dataDir) {
  return dataDir || getDataDir()
}

function conversationHash(conversationId) {
  return crypto
    .createHash("sha256")
    .update(String(conversationId ?? ""), "utf8")
    .digest("hex")
    .slice(0, 32)
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

async function readJsonSafe(filePath) {
  try {
    const raw = await fs.promises.readFile(filePath, "utf8")
    const parsed = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath)
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmpFile = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${crypto.randomUUID()}`,
  )
  const payload = `${JSON.stringify(data, null, 2)}\n`
  try {
    await fs.promises.writeFile(tmpFile, payload, { encoding: "utf8", mode: 0o600 })
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await fs.promises.rename(tmpFile, filePath)
        return
      } catch (err) {
        const retryable =
          err?.code === "EPERM" || err?.code === "EACCES" || err?.code === "EBUSY"
        if (!retryable || attempt === 2) throw err
        await delay(10 * (attempt + 1))
      }
    }
  } catch (err) {
    try {
      await fs.promises.unlink(tmpFile)
    } catch {}
    throw err
  }
}

async function unlinkSafe(filePath) {
  try {
    await fs.promises.unlink(filePath)
    return true
  } catch (err) {
    if (err?.code === "ENOENT") return false
    throw err
  }
}

async function acquireWriteLease(key, dir) {
  const root = path.join(dir, "leases")
  for (let attempt = 0; attempt < LEASE_RETRY_ATTEMPTS; attempt++) {
    const lease = await acquireCheckLease(key, {
      root,
      ttlMs: COMMAND_LEASE_TTL_MS,
    })
    if (lease) return lease
    if (attempt < LEASE_RETRY_ATTEMPTS - 1) {
      await delay(LEASE_RETRY_WAIT_MS)
    }
  }
  return null
}

function normalizeTimestamp(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0
}

function normalizeTopicList(rawList, maxItems, excludedKeys = new Set()) {
  const byKey = new Map()
  const items = Array.isArray(rawList) ? rawList : []
  for (const item of items) {
    let rawLine = ""
    let at = 0
    if (typeof item === "string") {
      rawLine = collapse(item)
    } else if (isPlainObject(item)) {
      rawLine = collapse(item.line ?? item.text ?? item.entry ?? "")
      at = normalizeTimestamp(item.at)
    }
    if (!rawLine) continue
    const key = noteKey(rawLine)
    if (!key || excludedKeys.has(key)) continue
    const prev = byKey.get(key)
    if (!prev || at >= prev.at) {
      byKey.set(key, { line: rawLine, at })
    }
  }
  return [...byKey.values()].sort((a, b) => b.at - a.at).slice(0, maxItems)
}

function normalizeFeedbackList(rawList, knownKeys = new Set()) {
  const byKey = new Map()
  const items = Array.isArray(rawList) ? rawList : []
  for (const item of items) {
    if (!isPlainObject(item)) continue
    const rawVerdict = String(item.verdict ?? "").toLowerCase()
    const verdict =
      rawVerdict === "useful"
        ? "useful"
        : rawVerdict === "not_useful" || rawVerdict === "dismissed"
          ? "not_useful"
          : ""
    if (!verdict) continue

    let entry = collapse(item.entry ?? item.text ?? "")
    if (!entry && item.line) {
      entry = memoryEntry({ line: item.line, tag: item.tag })
    }
    if (!entry) continue

    const key = memoryEntryKey(entry)
    if (!key || knownKeys.has(key)) continue

    const at = normalizeTimestamp(item.at)
    const prev = byKey.get(key)
    if (!prev || at >= prev.at) {
      byKey.set(key, { entry, verdict, at })
    }
  }

  const all = [...byKey.values()]
  const useful = all
    .filter((item) => item.verdict === "useful")
    .sort((a, b) => b.at - a.at)
    .slice(0, USEFUL_MAX)
  const dismissed = all
    .filter((item) => item.verdict === "not_useful")
    .sort((a, b) => b.at - a.at)
    .slice(0, DISMISSED_MAX)

  return [...useful, ...dismissed].sort((a, b) => b.at - a.at)
}

function normalizeGlobalState(raw) {
  const known = normalizeTopicList(raw?.known, KNOWN_MAX)
  const knownKeys = new Set(known.map((item) => noteKey(item.line)))
  const seen = normalizeTopicList(raw?.seen, SEEN_MAX, knownKeys)
  const feedback = normalizeFeedbackList(raw?.feedback, knownKeys)
  const memoryResetAt = normalizeTimestamp(raw?.memoryResetAt)

  return {
    version: 2,
    known,
    seen,
    feedback,
    memoryResetAt,
  }
}

export async function loadGlobalState(dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "state.json")
  const raw = await readJsonSafe(filePath)
  return normalizeGlobalState(raw)
}

export async function mutateGlobalState(mutator, dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "state.json")
  const lease = await acquireWriteLease("memory:write", dir)
  if (!lease) {
    throw new Error("Could not acquire memory:write lease")
  }

  try {
    const latest = normalizeGlobalState(await readJsonSafe(filePath))
    const outcome = await mutator(latest)
    const hasEnvelope = isPlainObject(outcome) && "state" in outcome

    if (outcome == null) {
      return hasEnvelope ? { state: latest, result: undefined, changed: false } : latest
    }

    const nextRaw = hasEnvelope ? outcome.state : outcome
    const changed = hasEnvelope ? outcome.changed !== false : true
    const normalized = normalizeGlobalState(nextRaw ?? latest)

    if (changed) {
      await writeJsonAtomic(filePath, normalized)
    }

    if (hasEnvelope) {
      return { state: normalized, result: outcome.result, changed }
    }
    return normalized
  } finally {
    await releaseCheckLease(lease)
  }
}

export async function loadSettingsRecord(dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "settings.json")
  const raw = await readJsonSafe(filePath)
  return readSettings(raw)
}

export async function saveSettingsPatch(patch, dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "settings.json")
  const lease = await acquireWriteLease("settings:write", dir)
  if (!lease) {
    throw new Error("Could not acquire settings:write lease")
  }

  try {
    const latest = readSettings(await readJsonSafe(filePath))
    const next = mergeSettings(latest, patch)
    await writeJsonAtomic(filePath, next)
    return next
  } finally {
    await releaseCheckLease(lease)
  }
}

export async function resetSettings(dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "settings.json")
  const lease = await acquireWriteLease("settings:write", dir)
  if (!lease) {
    throw new Error("Could not acquire settings:write lease")
  }

  try {
    const latest = readSettings(await readJsonSafe(filePath))
    const next = {
      version: SETTINGS_VERSION,
      updatedAt: Math.max(Date.now(), latest.updatedAt + 1),
      overrides: {},
    }
    await writeJsonAtomic(filePath, next)
    return next
  } finally {
    await releaseCheckLease(lease)
  }
}

function normalizeSessionRecord(raw) {
  const record = {
    lastAssistant:
      typeof raw?.lastAssistant === "number" && Number.isFinite(raw.lastAssistant) && raw.lastAssistant >= 0
        ? Math.floor(raw.lastAssistant)
        : 0,
    checks:
      typeof raw?.checks === "number" && Number.isFinite(raw.checks) && raw.checks >= 0
        ? Math.floor(raw.checks)
        : 0,
    ignored:
      typeof raw?.ignored === "number" && Number.isFinite(raw.ignored) && raw.ignored >= 0
        ? Math.floor(raw.ignored)
        : 0,
    skip:
      typeof raw?.skip === "number" && Number.isFinite(raw.skip) && raw.skip >= 0
        ? Math.floor(raw.skip)
        : 0,
  }
  if (typeof raw?.lastCheckAt === "number" && Number.isFinite(raw.lastCheckAt)) {
    record.lastCheckAt = Math.floor(raw.lastCheckAt)
  }
  if (typeof raw?.lastHandledTurn === "string") {
    record.lastHandledTurn = raw.lastHandledTurn
  }
  if (typeof raw?.lastShownStep === "number" && Number.isFinite(raw.lastShownStep)) {
    record.lastShownStep = Math.floor(raw.lastShownStep)
  }
  if (typeof raw?.cwd === "string" && raw.cwd) {
    record.cwd = raw.cwd
  }
  if (typeof raw?.transcriptPath === "string" && raw.transcriptPath) {
    record.transcriptPath = raw.transcriptPath
  }
  return record
}

async function pruneSessions(sessionsDir) {
  let names
  try {
    names = await fs.promises.readdir(sessionsDir)
  } catch {
    return
  }
  const files = names.filter((name) => name.endsWith(".json"))
  if (files.length <= SESSIONS_MAX) return

  const entries = await Promise.all(
    files.map(async (name) => {
      const filePath = path.join(sessionsDir, name)
      const data = await readJsonSafe(filePath)
      let fallbackMtime = 0
      if (!data?.lastCheckAt) {
        try {
          const stat = await fs.promises.stat(filePath)
          fallbackMtime = stat.mtimeMs
        } catch {}
      }
      const order =
        typeof data?.lastCheckAt === "number" && Number.isFinite(data.lastCheckAt)
          ? data.lastCheckAt
          : fallbackMtime
      return { filePath, order }
    }),
  )

  entries.sort((a, b) => b.order - a.order)
  for (const stale of entries.slice(SESSIONS_MAX)) {
    await unlinkSafe(stale.filePath).catch(() => {})
  }
}

export async function loadSessionRecord(conversationId, dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "sessions", `${conversationHash(conversationId)}.json`)
  return normalizeSessionRecord(await readJsonSafe(filePath))
}

export async function saveSessionRecord(conversationId, record, dataDir) {
  const dir = resolveDataDir(dataDir)
  const sessionsDir = path.join(dir, "sessions")
  const filePath = path.join(sessionsDir, `${conversationHash(conversationId)}.json`)
  const normalized = normalizeSessionRecord(record)
  await writeJsonAtomic(filePath, normalized)
  await pruneSessions(sessionsDir)
  return normalized
}

export async function readPendingNote(conversationId, dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "pending", `${conversationHash(conversationId)}.json`)
  const raw = await readJsonSafe(filePath)
  if (!raw || !isPlainObject(raw.note) || typeof raw.note.line !== "string" || !raw.note.line.trim()) {
    return null
  }
  const isSample = raw.sample === true || raw.note.sample === true
  return {
    conversationId: typeof raw.conversationId === "string" ? raw.conversationId : String(conversationId ?? ""),
    note: {
      line: raw.note.line,
      tag: raw.note.tag === TAG_HEADS_UP ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW,
      ...(typeof raw.note.explanation === "string" && raw.note.explanation
        ? { explanation: raw.note.explanation }
        : {}),
      ...(raw.note.sample === true ? { sample: true } : {}),
    },
    createdAt: normalizeTimestamp(raw.createdAt),
    shownAt: normalizeTimestamp(raw.shownAt),
    ...(isSample ? { sample: true } : {}),
  }
}

export async function writePendingNote(conversationId, pending, dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "pending", `${conversationHash(conversationId)}.json`)
  const isSample = pending?.sample === true || pending?.note?.sample === true
  const record = {
    conversationId: pending?.conversationId ?? conversationId,
    note: {
      line: String(pending?.note?.line ?? ""),
      tag: pending?.note?.tag === TAG_HEADS_UP ? TAG_HEADS_UP : TAG_YOU_SHOULD_KNOW,
      ...(pending?.note?.explanation ? { explanation: String(pending.note.explanation) } : {}),
      ...(isSample ? { sample: true } : {}),
    },
    createdAt: normalizeTimestamp(pending?.createdAt) || Date.now(),
    shownAt: normalizeTimestamp(pending?.shownAt),
    ...(isSample ? { sample: true } : {}),
  }
  await writeJsonAtomic(filePath, record)
  return record
}

export async function clearPendingNote(conversationId, expectedLine, dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "pending", `${conversationHash(conversationId)}.json`)
  if (expectedLine !== undefined && expectedLine !== null) {
    const existing = await readPendingNote(conversationId, dir)
    if (!existing) return false
    if (noteKey(existing.note?.line) !== noteKey(expectedLine)) return false
  }
  return await unlinkSafe(filePath)
}

export async function readChecking(conversationId, dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "checking", `${conversationHash(conversationId)}.json`)
  const raw = await readJsonSafe(filePath)
  if (!raw) return null
  const startedAt =
    typeof raw.startedAt === "number" && Number.isFinite(raw.startedAt) ? raw.startedAt : 0
  if (!startedAt || Date.now() - startedAt > LEASE_TTL_MS) {
    return null
  }
  return {
    conversationId: typeof raw.conversationId === "string" ? raw.conversationId : String(conversationId ?? ""),
    startedAt,
    pid: typeof raw.pid === "number" && Number.isFinite(raw.pid) ? raw.pid : 0,
  }
}

export async function writeChecking(conversationId, info, dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "checking", `${conversationHash(conversationId)}.json`)
  const record = {
    conversationId: info?.conversationId ?? conversationId,
    startedAt: normalizeTimestamp(info?.startedAt) || Date.now(),
    pid: typeof info?.pid === "number" && Number.isFinite(info.pid) ? info.pid : process.pid,
  }
  await writeJsonAtomic(filePath, record)
  return record
}

export async function clearChecking(conversationId, dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "checking", `${conversationHash(conversationId)}.json`)
  return await unlinkSafe(filePath)
}

export async function readLatestSession(dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "latest.json")
  const raw = await readJsonSafe(filePath)
  if (!raw || typeof raw.conversationId !== "string" || !raw.conversationId) return null
  return {
    conversationId: raw.conversationId,
    transcriptPath: typeof raw.transcriptPath === "string" ? raw.transcriptPath : "",
    cwd: typeof raw.cwd === "string" ? raw.cwd : "",
    modelName: typeof raw.modelName === "string" ? raw.modelName : "",
    updatedAt: normalizeTimestamp(raw.updatedAt),
  }
}

export async function writeLatestSession(info, dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "latest.json")
  const record = {
    conversationId: String(info?.conversationId ?? ""),
    transcriptPath: String(info?.transcriptPath ?? ""),
    cwd: String(info?.cwd ?? ""),
    modelName: String(info?.modelName ?? ""),
    updatedAt: normalizeTimestamp(info?.updatedAt) || Date.now(),
  }
  await writeJsonAtomic(filePath, record)
  return record
}

export async function appendLog(message, dataDir) {
  const dir = resolveDataDir(dataDir)
  const filePath = path.join(dir, "observer.log")
  const line = `[${new Date().toISOString()}] ${collapse(message)}\n`
  try {
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 })
    await fs.promises.appendFile(filePath, line, { encoding: "utf8", mode: 0o600 })
    const stat = await fs.promises.stat(filePath)
    if (stat.size > LOG_MAX_BYTES) {
      const content = await fs.promises.readFile(filePath)
      const tail = content.subarray(Math.max(0, content.length - LOG_KEEP_BYTES))
      const newlineAt = tail.indexOf(0x0a)
      const trimmed = newlineAt >= 0 && newlineAt + 1 < tail.length ? tail.subarray(newlineAt + 1) : tail
      await fs.promises.writeFile(filePath, trimmed, { mode: 0o600 })
    }
  } catch {}
}
