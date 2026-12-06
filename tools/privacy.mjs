// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

/**
 * Shared privacy patterns and scanner.
 *
 * `tools/privacy-scan.mjs` uses this to scan files and refs. The PR gate uses
 * `scanText` for the PR title, body and commit headlines. A hit is reported as
 * a category plus a line number; the matched value is never returned to the
 * caller that prints it.
 *
 * The patterns are written so that this file does not match itself when the
 * repository is scanned. Avoid adding literal example values here.
 */

import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import process from "node:process"

/** Salt used when neither PRIVACY_SALT nor a caller-supplied salt is set. */
export const DEFAULT_SALT = "agy-you-should-know:privacy:v1"

/** Longest private-term phrase the scanner tries, in words. */
export const MAX_TERM_WORDS = 8

// Concatenated so this source line does not read as a credential assignment.
const SECRET_CATEGORY = "sec" + "ret"

export const CATEGORY = Object.freeze({
  SECRET: SECRET_CATEGORY,
  MACHINE_PATH: "machine-path",
  SESSION: "session",
  PRIVATE_TERM: "private-term",
})

export const PRIVACY_CATEGORIES = Object.freeze([
  CATEGORY.SECRET,
  CATEGORY.MACHINE_PATH,
  CATEGORY.SESSION,
  CATEGORY.PRIVATE_TERM,
])

const SECRET_PATTERNS = [
  // PEM/OpenSSH private-key blocks.
  /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----/,
  // Common provider token shapes. The character class after the prefix keeps
  // this source file from matching its own pattern text.
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bnpm_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  // A credential-looking key assigned a quoted value. Unquoted environment
  // references and template expressions are intentionally not matched.
  /\b(?:password|passwd|secret|token)\b["']?\s*[:=]\s*["'][^"'\s]{6,}["']/i,
  /\b(?:api[_-]?key|access[_-]?key|client[_-]?secret|private[_-]?key|auth[_-]?token|authorization)\b["']?\s*[:=]\s*["'][^"'\s]{6,}["']/i,
]

const MACHINE_PATH_PATTERNS = [
  // Windows profile directories, with either slash style. The doubled form
  // catches paths embedded in a JSON string or a JavaScript string literal.
  /\b[A-Za-z]:\\Users\\[^\\\s"'<>|]+/i,
  /\b[A-Za-z]:[\\/]Users[\\/][^\\/\s"'<>|]+/i,
  /\b[A-Za-z]:\\\\Users\\\\[^\\\s"'<>|]+/i,
  /\b[A-Za-z]:\\Documents and Settings\\[^\\\s"'<>|]+/i,
  /\b[A-Za-z]:\\\\Documents and Settings\\\\[^\\\s"'<>|]+/i,
  // A bare drive root. Drive-qualified paths whose first segment is not a
  // profile directory (for example a generic test fixture) are not treated as
  // machine paths; a URL scheme cannot match because it has two slashes.
  /\b[A-Za-z]:[\\/](?=\s|$|["'<>|])/,
  /\b[A-Za-z]:\\\\(?=\s|$|["'<>|])/,
  // Windows UNC share.
  /\\\\[A-Za-z0-9$._-]+\\[A-Za-z0-9$._-]+/,
  // POSIX home directories, macOS home directories and root's home. The
  // prefix keeps a relative segment such as a bundle's root directory from
  // matching; the path must start a token.
  /(?:^|[\s"'`(=:,/>|])\/home\/[A-Za-z0-9._-]+(?:\/|$)/,
  /(?:^|[\s"'`(=:,/>|])\/Users\/[A-Za-z0-9._-]+(?:\/|$)/,
  /(?:^|[\s"'`(=:,/>|])\/root(?:\/|$)/,
  // Removable-media and mount points.
  /(?:^|[\s"'`(=:,/>|])\/media\/[A-Za-z0-9._-]+\//,
  /(?:^|[\s"'`(=:,/>|])\/mnt\/[A-Za-z0-9._-]+\//,
  /(?:^|[\s"'`(=:,/>|])\/Volumes\/[A-Za-z0-9._-]+\//,
]

const SESSION_PATTERNS = [
  // OpenCode session ids.
  /\bses_[A-Za-z0-9]{10,}\b/,
  /\bses-[A-Za-z0-9-]{10,}\b/,
  // Chat share links from the common agent hosts.
  /\bhttps?:\/\/(?:chatgpt\.com|chat\.openai\.com)\/share\/[^\s)>\]]+/i,
  /\bhttps?:\/\/opencode\.ai\/(?:s|share|session)\/[^\s)>\]]+/i,
]

const BINARY_EXTENSIONS = new Set([
  ".7z",
  ".avi",
  ".bin",
  ".bmp",
  ".bz2",
  ".class",
  ".dll",
  ".dylib",
  ".eot",
  ".exe",
  ".gif",
  ".gz",
  ".ico",
  ".jar",
  ".jpeg",
  ".jpg",
  ".mov",
  ".mp3",
  ".mp4",
  ".node",
  ".otf",
  ".pdf",
  ".png",
  ".rar",
  ".so",
  ".tar",
  ".tgz",
  ".ttf",
  ".wasm",
  ".webm",
  ".webp",
  ".woff",
  ".woff2",
  ".xz",
  ".zip",
])

/**
 * Normalize a term so the same spelling is used by `--digest` and by the
 * scanner. Case, punctuation and separator differences are intentionally
 * folded: a private name is private in any casing.
 */
export function normalizeTerm(term) {
  return String(term)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
}

function digestNormalized(normalized, salt) {
  return createHash("sha256")
    .update(`${salt}\n${normalized}`, "utf8")
    .digest("hex")
}

/**
 * Print-ready salted digest. `tools/privacy-scan.mjs --digest TERM` writes this
 * to the private-term list; the term itself is never stored.
 */
export function digestTerm(term, salt = DEFAULT_SALT) {
  const normalized = normalizeTerm(term)
  if (!normalized) throw new Error("privacy term is empty after normalization")
  return digestNormalized(normalized, salt)
}

function addDigest(digests, raw, source) {
  const value = String(raw).trim().replace(/^sha256:/i, "")
  if (!value) return
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    // Do not echo the bad value: it may itself be a leaked private term.
    throw new Error(`invalid private-term digest in ${source} (expected 64 hex characters)`)
  }
  digests.add(value.toLowerCase())
}

/**
 * Read private-term digests from PRIVACY_TERMS and, when present, the
 * `.privacy-terms` file at the scan root. The file names no terms, only
 * digests.
 */
export function loadPrivacyTerms({ root = process.cwd(), env = process.env } = {}) {
  const salt = env.PRIVACY_SALT || DEFAULT_SALT
  const digests = new Set()

  if (env.PRIVACY_TERMS) {
    for (const part of String(env.PRIVACY_TERMS).split(/[\s,]+/)) {
      addDigest(digests, part, "PRIVACY_TERMS")
    }
  }

  const file = path.join(root, ".privacy-terms")
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, "utf8")
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith("#")) continue
      for (const part of line.split(/[\s,]+/)) {
        addDigest(digests, part, ".privacy-terms")
      }
    }
  }

  return { salt, digests }
}

function addHit(hits, line, category) {
  // One report per line and category is enough to locate the problem and
  // keeps the output stable when several patterns overlap.
  if (!hits.some((hit) => hit.line === line && hit.category === category)) {
    hits.push({ line, category })
  }
}

/**
 * Scan one string. Returns `{ line, category }` records and never the matched
 * text. `terms` accepts either the object from `loadPrivacyTerms` or a Set of
 * digests (in which case the default salt is used).
 */
export function scanText(text, terms = null, options = {}) {
  const hits = []
  const source = String(text ?? "")
  if (!source) return hits

  const digests =
    terms instanceof Set ? terms : terms?.digests instanceof Set ? terms.digests : new Set()
  const salt = terms?.salt || options.salt || DEFAULT_SALT
  const maxTermWords = Math.max(1, Number(options.maxTermWords) || MAX_TERM_WORDS)

  const lines = source.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const lineNumber = index + 1

    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(line)) addHit(hits, lineNumber, CATEGORY.SECRET)
    }
    for (const pattern of MACHINE_PATH_PATTERNS) {
      if (pattern.test(line)) addHit(hits, lineNumber, CATEGORY.MACHINE_PATH)
    }
    for (const pattern of SESSION_PATTERNS) {
      if (pattern.test(line)) addHit(hits, lineNumber, CATEGORY.SESSION)
    }

    if (digests.size === 0) continue
    const words = normalizeTerm(line).split(" ").filter(Boolean)
    if (words.length === 0) continue

    // Try every contiguous phrase up to the configured word limit. A digest
    // match is reported by position, not by the private text.
    const limit = Math.min(maxTermWords, words.length)
    let matched = false
    for (let count = 1; count <= limit && !matched; count++) {
      for (let start = 0; start + count <= words.length; start++) {
        const candidate = words.slice(start, start + count).join(" ")
        if (digests.has(digestNormalized(candidate, salt))) {
          addHit(hits, lineNumber, CATEGORY.PRIVATE_TERM)
          matched = true
          break
        }
      }
    }
  }

  return hits
}

export function isBinaryBuffer(buffer, filePath = "") {
  if (BINARY_EXTENSIONS.has(path.extname(String(filePath)).toLowerCase())) return true
  return buffer.subarray(0, 8192).includes(0)
}

/** The scan skips vendored dependencies and the git database by design. */
export function isIgnoredPath(filePath) {
  return String(filePath)
    .split(/[\\/]/)
    .some((part) => part === "node_modules" || part === ".git")
}

/**
 * Scan a buffer. `displayPath` is what the caller will print; it is also used
 * to recognize binary file extensions.
 */
export function scanBuffer(buffer, displayPath, terms = null, options = {}) {
  if (isBinaryBuffer(buffer, displayPath)) return []
  return scanText(buffer.toString("utf8"), terms, options).map((hit) => ({
    path: displayPath,
    line: hit.line,
    category: hit.category,
  }))
}

export function scanFile(filePath, displayPath, terms = null, options = {}) {
  return scanBuffer(fs.readFileSync(filePath), displayPath, terms, options)
}

export function formatHit(hit) {
  return `${hit.path}:${hit.line} ${hit.category}`
}
