// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

// Cross-process per-session file lease. Each contender creates a uniquely named
// file in a per-session directory and the oldest filesystem write time wins, so
// no contender ever deletes another's file. The path is a hash of the session
// id; no session id is written to disk.

import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const LEASE_TTL_MS = 120_000
export const SIDE_CALL_TIMEOUT_MS = 90_000
export const LEASE_SETTLE_MS = 50
export const LEASE_CONFIRM_MS = 25
export const LEASE_PRUNE_GRACE_MS = 10_000
export const COMMAND_LEASE_TTL_MS = 5_000

/**
 * User-specific lease root. POSIX uses the numeric uid; Windows uses a short
 * hash of the OS username. The raw username is never part of the path.
 *
 * @param {{ tmpdir?: string, uid?: number, username?: string }} [options]
 */
export function leaseRoot(options = {}) {
  const tmpdir = options.tmpdir ?? os.tmpdir()
  let uid = options.uid
  if (uid === undefined && typeof process.getuid === "function") uid = process.getuid()
  let username = options.username
  if (username === undefined) {
    try {
      username = os.userInfo().username
    } catch {
      username = ""
    }
  }
  const nameHash = crypto
    .createHash("sha256")
    .update(String(username ?? ""), "utf8")
    .digest("hex")
    .slice(0, 12)
  const identity = uid === undefined ? `user-${nameHash}` : `uid-${uid}-${nameHash}`
  return path.join(tmpdir, `agy-you-should-know-leases-${identity}`)
}

/**
 * Per-session contender directory, keyed by a hash so the id is not on disk.
 *
 * @param {string} sessionID
 * @param {{ root?: string }} [options]
 */
export function leaseDirectory(sessionID, options = {}) {
  const root = options.root ?? leaseRoot()
  const digest = crypto.createHash("sha256").update(String(sessionID ?? ""), "utf8").digest("hex")
  return path.join(root, digest.slice(0, 32))
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function parseContender(text) {
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== "object" || Array.isArray(value)) return null
    const owner = typeof value.owner === "string" ? value.owner.trim() : ""
    const expiresAt =
      typeof value.expiresAt === "number" && Number.isFinite(value.expiresAt) ? value.expiresAt : 0
    if (!owner || !expiresAt) return null
    return { owner, expiresAt }
  } catch {
    return null
  }
}

function writeTimeOf(stat) {
  if (typeof stat.mtimeNs === "bigint" && stat.mtimeNs > 0n) return stat.mtimeNs
  const ms =
    typeof stat.mtimeMs === "bigint" ? stat.mtimeMs : BigInt(Math.round(Number(stat.mtimeMs)))
  return ms * 1_000_000n
}

function compareContenders(a, b) {
  if (a.writeTime < b.writeTime) return -1
  if (a.writeTime > b.writeTime) return 1
  if (a.owner < b.owner) return -1
  if (a.owner > b.owner) return 1
  return 0
}

async function readContenders(directory, now) {
  let names
  try {
    names = await fs.promises.readdir(directory)
  } catch (error) {
    if (error?.code === "ENOENT") return { live: [], expired: [] }
    return { error: true }
  }

  const live = []
  const expired = []
  for (const name of names) {
    if (!name.endsWith(".lease")) continue
    const file = path.join(directory, name)
    let text
    try {
      text = await fs.promises.readFile(file, "utf8")
    } catch (error) {
      if (error?.code === "ENOENT") continue
      return { error: true }
    }

    let stat
    try {
      stat = await fs.promises.stat(file, { bigint: true })
    } catch (error) {
      if (error?.code === "ENOENT") continue
      return { error: true }
    }

    const value = parseContender(text)
    if (value) {
      if (value.expiresAt > now) {
        live.push({ ...value, file, writeTime: writeTimeOf(stat) })
      } else {
        expired.push({ file, expiredAt: value.expiresAt })
      }
      continue
    }

    const mtimeMs = Number(stat.mtimeMs)
    if (mtimeMs + LEASE_SETTLE_MS > now) return { error: true }
    expired.push({ file, expiredAt: mtimeMs })
  }

  return { live, expired }
}

function winnerOf(contenders) {
  let winner = null
  for (const contender of contenders) {
    if (!winner || compareContenders(contender, winner) < 0) winner = contender
  }
  return winner
}

async function pruneExpired(entries, now) {
  for (const entry of entries) {
    if (entry.expiredAt > now - LEASE_PRUNE_GRACE_MS) continue
    try {
      await fs.promises.unlink(entry.file)
    } catch {}
  }
}

/**
 * Try to take a per-session or named lease. Returns null when another live
 * contender wins or the directory cannot be read or written.
 *
 * @param {string} sessionID
 * @param {{ root?: string, directory?: string, owner?: string, ttlMs?: number }} [options]
 */
export async function acquireCheckLease(sessionID, options = {}) {
  const ttl =
    Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? Number(options.ttlMs) : LEASE_TTL_MS
  const directory = options.directory ?? leaseDirectory(sessionID, options)
  const owner =
    typeof options.owner === "string" && options.owner ? options.owner : crypto.randomUUID()
  const expiresAt = Date.now() + ttl
  const file = path.join(directory, `${owner}.lease`)
  const root = options.root ?? path.dirname(directory)

  try {
    await fs.promises.mkdir(root, { recursive: true, mode: 0o700 })
    try {
      await fs.promises.chmod(root, 0o700)
    } catch {}
    await fs.promises.mkdir(directory, { recursive: true, mode: 0o700 })
    try {
      await fs.promises.chmod(directory, 0o700)
    } catch {}
    await fs.promises.writeFile(
      file,
      JSON.stringify({ owner, createdAt: Date.now(), expiresAt }),
      { flag: "wx", mode: 0o600 },
    )
  } catch {
    return null
  }

  const lose = async () => {
    try {
      await fs.promises.unlink(file)
    } catch {}
    return null
  }

  let writeTime
  try {
    writeTime = writeTimeOf(await fs.promises.stat(file, { bigint: true }))
  } catch {
    return await lose()
  }

  try {
    await delay(LEASE_SETTLE_MS)
    const first = await readContenders(directory, Date.now())
    if (first.error) return await lose()
    const firstWinner = winnerOf(first.live)
    if (!firstWinner || firstWinner.owner !== owner) return await lose()

    await delay(LEASE_CONFIRM_MS)
    const second = await readContenders(directory, Date.now())
    if (second.error) return await lose()
    const winner = winnerOf(second.live)
    if (!winner || winner.owner !== owner) return await lose()

    await pruneExpired(second.expired, Date.now())
    return { directory, path: file, owner, writeTime, expiresAt, ttlMs: ttl }
  } catch {
    return await lose()
  }
}

/**
 * Release a lease by deleting only this owner's contender file.
 *
 * @param {{ path?: string, owner?: string } | null | undefined} lease
 */
export async function releaseCheckLease(lease) {
  const file = typeof lease?.path === "string" ? lease.path : ""
  const owner = typeof lease?.owner === "string" ? lease.owner : ""
  if (!file || !owner) return false

  try {
    const text = await fs.promises.readFile(file, "utf8")
    const value = parseContender(text)
    if (value?.owner !== owner) return false
    await fs.promises.unlink(file)
    return true
  } catch {
    return false
  }
}

export function commandLeaseKey(sessionID, text) {
  const digest = crypto
    .createHash("sha256")
    .update(String(text ?? ""), "utf8")
    .digest("hex")
    .slice(0, 16)
  return `command:${sessionID}:${digest}`
}

export async function acquireCommandLease(sessionID, text, options = {}) {
  const ttlMs =
    Number.isFinite(options.ttlMs) && options.ttlMs > 0
      ? Number(options.ttlMs)
      : COMMAND_LEASE_TTL_MS
  return acquireCheckLease(commandLeaseKey(sessionID, text), { ...options, ttlMs })
}

export async function releaseCommandLease(lease) {
  return releaseCheckLease(lease)
}

export class SideCallTimeout extends Error {
  constructor() {
    super("side call timed out")
    this.name = "SideCallTimeout"
  }
}

/**
 * Bound a side-model call with an AbortController and timeout.
 *
 * @template T
 * @param {(signal: AbortSignal) => Promise<T> | T} start
 * @param {number} [timeoutMs]
 * @returns {Promise<T>}
 */
export async function callWithTimeout(start, timeoutMs = SIDE_CALL_TIMEOUT_MS) {
  const timeout =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? Number(timeoutMs) : SIDE_CALL_TIMEOUT_MS
  const controller = new AbortController()
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new SideCallTimeout())
    }, timeout)
  })

  try {
    return await Promise.race([Promise.resolve().then(() => start(controller.signal)), deadline])
  } finally {
    clearTimeout(timer)
  }
}
