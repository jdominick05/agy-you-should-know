// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

/**
 * Privacy scan for tracked files, or for every ref in the repository.
 *
 *   node tools/privacy-scan.mjs [DIR] [--refs] [--digest TERM] [--self-test]
 *
 * The scanner reports only `path:line category`; it never prints the matched
 * value. Exit 0 clean, 1 hit, 2 tool or configuration error.
 */

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import process from "node:process"
import { pathToFileURL } from "node:url"
import {
  DEFAULT_SALT,
  PRIVACY_CATEGORIES,
  digestTerm,
  formatHit,
  isBinaryBuffer,
  isIgnoredPath,
  loadPrivacyTerms,
  scanBuffer,
  scanFile,
  scanText,
} from "./privacy.mjs"

class UsageError extends Error {}
class ToolError extends Error {}

function printUsage(write = console.log) {
  write("Usage: node tools/privacy-scan.mjs [DIR] [--refs] [--digest TERM] [--self-test]")
  write("")
  write("Scans tracked files under DIR (default: the current directory).")
  write("  --refs         scan every remote branch, local branch and tag")
  write("  --digest TERM  print the salted digest for TERM and exit")
  write("  --self-test    run the no-network self-test")
  write("")
  write("Output: path:line category. Exit 0 clean, 1 hit, 2 tool error.")
}

function parseArgs(argv) {
  const options = {
    dir: null,
    refs: false,
    digest: null,
    selfTest: false,
    help: false,
  }

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === "--refs") {
      options.refs = true
    } else if (arg === "--self-test") {
      options.selfTest = true
    } else if (arg === "--help" || arg === "-h") {
      options.help = true
    } else if (arg === "--digest" || arg.startsWith("--digest=")) {
      if (options.digest !== null) throw new UsageError("--digest may be given once")
      const value = arg === "--digest" ? argv[++index] : arg.slice("--digest=".length)
      if (value === undefined || value === "") throw new UsageError("--digest requires TERM")
      options.digest = value
    } else if (arg.startsWith("-")) {
      throw new UsageError(`unknown option ${arg}`)
    } else if (options.dir === null) {
      options.dir = arg
    } else {
      throw new UsageError("only one DIR may be given")
    }
  }

  if (options.selfTest && (options.refs || options.digest !== null || options.dir !== null)) {
    throw new UsageError("--self-test cannot be combined with other arguments")
  }
  if (options.digest !== null && (options.refs || options.dir !== null)) {
    throw new UsageError("--digest cannot be combined with DIR or --refs")
  }

  return options
}

function git(args, cwd, options = {}) {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      ...options,
    })
  } catch (err) {
    if (err.code === "ENOENT") throw new ToolError("git CLI not found in PATH")
    const stderr = err.stderr ? String(err.stderr).trim() : ""
    const first = stderr.split(/\r?\n/).find(Boolean) || ""
    throw new ToolError(`git ${args[0] || "command"} failed${first ? `: ${first}` : ""}`)
  }
}

function scanTree(root, terms) {
  const listing = git(["ls-files", "-z"], root, { encoding: "buffer" })
  const files = listing.toString("utf8").split("\0").filter(Boolean)
  const hits = []

  for (const file of files) {
    if (isIgnoredPath(file)) continue
    const absolute = path.join(root, file)
    let buffer
    try {
      buffer = fs.readFileSync(absolute)
    } catch (err) {
      if (err.code === "ENOENT") {
        throw new ToolError(`tracked file missing from working tree: ${file}`)
      }
      throw err
    }
    for (const hit of scanBuffer(buffer, file, terms)) {
      hits.push({ ...hit, display: formatHit(hit) })
    }
  }

  return hits
}

function shortRef(ref) {
  if (ref.startsWith("refs/remotes/")) return ref.slice("refs/remotes/".length)
  if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length)
  if (ref.startsWith("refs/tags/")) return `tag:${ref.slice("refs/tags/".length)}`
  return ref
}

function listRefs(root) {
  const output = git(
    ["for-each-ref", "--format=%(refname)", "refs/remotes", "refs/heads", "refs/tags"],
    root,
  )
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((ref) => !ref.endsWith("/HEAD"))
}

function listTree(root, ref) {
  const output = git(["ls-tree", "-r", "-z", ref], root, { encoding: "buffer" })
  const entries = []
  for (const record of output.toString("utf8").split("\0")) {
    if (!record) continue
    const tab = record.indexOf("\t")
    if (tab < 0) continue
    const meta = record.slice(0, tab).split(" ")
    const type = meta[1]
    const oid = meta[2]
    const file = record.slice(tab + 1)
    if (type === "blob") entries.push({ path: file, oid })
  }
  return entries
}

function scanRefs(root, terms) {
  const refs = listRefs(root)
  if (refs.length === 0) throw new ToolError("no refs found to scan")

  const blobCache = new Map()
  const hits = []

  for (const ref of refs) {
    const label = shortRef(ref)
    for (const entry of listTree(root, ref)) {
      if (isIgnoredPath(entry.path)) continue

      let content = blobCache.get(entry.oid)
      if (content === undefined) {
        const buffer = git(["cat-file", "blob", entry.oid], root, { encoding: "buffer" })
        content = isBinaryBuffer(buffer, entry.path) ? null : buffer.toString("utf8")
        blobCache.set(entry.oid, content)
      }
      if (content === null) continue

      for (const hit of scanText(content, terms)) {
        hits.push({
          ...hit,
          path: entry.path,
          display: `${label}:${entry.path}:${hit.line} ${hit.category}`,
        })
      }
    }
  }

  return hits
}

function runSelfTest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "privacy-scan-"))
  try {
    const salt = "privacy-scan-self-test"
    // Build the values at runtime so this source file does not itself contain
    // a secret, machine path or session id that the scanner would report.
    const fakeSecret = "ghp_" + "A".repeat(36)
    const fakeMachinePath = ["C:", "Users", "fixture", "notes.txt"].join("\\")
    const fakeSession = "ses_" + "01J" + "A".repeat(20)
    const privateTerm = "zq" + "fixture" + "private" + "term"
    const terms = { salt, digests: new Set([digestTerm(privateTerm, salt)]) }

    const cleanFile = path.join(root, "clean.md")
    const badFile = path.join(root, "bad.md")
    fs.writeFileSync(cleanFile, "A clean fixture with no private data.\n", "utf8")
    fs.writeFileSync(
      badFile,
      [
        `token ${fakeSecret}`,
        `path ${fakeMachinePath}`,
        `session ${fakeSession}`,
        privateTerm,
        "",
      ].join("\n"),
      "utf8",
    )

    const cleanHits = scanFile(cleanFile, "clean.md", terms)
    const badHits = scanFile(badFile, "bad.md", terms)

    const counts = new Map()
    for (const hit of badHits) {
      counts.set(hit.category, (counts.get(hit.category) || 0) + 1)
    }

    const cleanOk = cleanHits.length === 0
    const categoryOk = PRIVACY_CATEGORIES.every((category) => counts.get(category) === 1)
    const totalOk = badHits.length === PRIVACY_CATEGORIES.length
    const rendered = badHits.map(formatHit).join("\n")
    const values = [fakeSecret, fakeMachinePath, fakeSession, privateTerm]
    const noValues = values.every((value) => !rendered.includes(value))
    const digest = digestTerm(privateTerm, salt)
    const digestOk =
      /^[0-9a-f]{64}$/.test(digest) &&
      digest === digestTerm(privateTerm, salt) &&
      digest !== digestTerm(privateTerm, `${salt}-other`)

    const cases = [
      ["clean fixture passes", cleanOk],
      ["bad fixture fails once per category", categoryOk && totalOk],
      ["output never contains the matched values", noValues],
      ["digest is deterministic and salted", digestOk],
    ]

    let failed = false
    for (const [name, ok] of cases) {
      if (ok) {
        console.log(`PASS self-test: ${name}`)
      } else {
        console.log(`FAIL self-test: ${name}`)
        failed = true
      }
    }

    if (failed) {
      console.log("RESULT FAIL self-test: one or more cases failed")
      return false
    }
    console.log("RESULT PASS")
    return true
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

function fatal(err) {
  if (err instanceof UsageError) {
    console.error(`ERROR ${err.message}`)
    printUsage(console.error)
  } else {
    console.error(`ERROR ${err.message || String(err)}`)
  }
  process.exitCode = 2
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (err) {
    fatal(err)
    return
  }

  if (options.help) {
    printUsage()
    return
  }
  if (options.selfTest) {
    try {
      process.exitCode = runSelfTest() ? 0 : 1
    } catch (err) {
      fatal(err)
    }
    return
  }

  try {
    if (options.digest !== null) {
      console.log(digestTerm(options.digest, process.env.PRIVACY_SALT || DEFAULT_SALT))
      return
    }

    const root = path.resolve(options.dir || process.cwd())
    const terms = loadPrivacyTerms({ root })
    const hits = options.refs ? scanRefs(root, terms) : scanTree(root, terms)

    for (const hit of hits) console.log(hit.display)
    if (hits.length > 0) {
      console.error(`RESULT FAIL: ${hits.length} hit${hits.length === 1 ? "" : "s"}`)
      process.exitCode = 1
    } else {
      console.log("RESULT PASS")
      process.exitCode = 0
    }
  } catch (err) {
    fatal(err)
  }
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
if (isMain) await main()
