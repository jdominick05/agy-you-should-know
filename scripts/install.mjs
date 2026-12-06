// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { PLUGIN_NAME } from "../src/lib.mjs"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

function parseArgs(argv) {
  let noStatusline = false
  let dryRun = false
  let help = false

  for (const arg of argv) {
    if (arg === "--no-statusline") {
      noStatusline = true
    } else if (arg === "--dry-run") {
      dryRun = true
    } else if (arg === "-h" || arg === "--help") {
      help = true
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  return { noStatusline, dryRun, help }
}

function runAgy(args, { capture = false } = {}) {
  return execFileSync("agy", args, {
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    windowsHide: true,
  })
}

function resolveInstalledPath() {
  const fallback = path.join(os.homedir(), ".gemini", "config", "plugins", PLUGIN_NAME)
  try {
    const raw = runAgy(["plugin", "list", "--json"], { capture: true })
    const parsed = JSON.parse(raw)
    const items = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.plugins)
        ? parsed.plugins
        : []
    const entry = items.find(
      (item) =>
        item &&
        typeof item === "object" &&
        (item.name === PLUGIN_NAME || item.id === PLUGIN_NAME || item.plugin === PLUGIN_NAME),
    )
    const candidate =
      entry?.path ||
      entry?.installPath ||
      entry?.install_path ||
      entry?.dir ||
      entry?.location ||
      entry?.root
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim()
    }
  } catch {}
  return fallback
}

function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tempPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}`,
  )
  fs.writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`, "utf8")
  fs.renameSync(tempPath, filePath)
}

function syncInstalledFiles(targetDir) {
  const entries = [
    "plugin.json",
    "hooks.json",
    "mcp_config.json",
    "agents",
    "skills",
    "src",
    "scripts",
  ]
  const skipped = []

  const copyEntry = (src, dest) => {
    const stat = fs.statSync(src)
    if (stat.isDirectory()) {
      fs.mkdirSync(dest, { recursive: true })
      for (const name of fs.readdirSync(src)) {
        copyEntry(path.join(src, name), path.join(dest, name))
      }
      return
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    try {
      fs.copyFileSync(src, dest)
    } catch (err) {
      if (err && (err.code === "EBUSY" || err.code === "EPERM" || err.code === "EACCES")) {
        skipped.push(path.relative(repoRoot, src))
        return
      }
      throw err
    }
  }

  for (const name of entries) {
    const src = path.join(repoRoot, name)
    if (!fs.existsSync(src)) continue
    copyEntry(src, path.join(targetDir, name))
  }
  return skipped
}

function main() {
  const { noStatusline, dryRun, help } = parseArgs(process.argv.slice(2))
  if (help) {
    console.log("Usage: node scripts/install.mjs [--no-statusline] [--dry-run]")
    return
  }

  console.log(`Validating plugin at ${repoRoot}...`)
  execFileSync(process.execPath, [path.join(repoRoot, "tools", "validate-plugin.mjs"), repoRoot], {
    stdio: "inherit",
    windowsHide: true,
  })

  if (dryRun) {
    console.log(`[dry-run] Would run: agy plugin install ${repoRoot}`)
  } else {
    console.log(`Installing plugin from ${repoRoot}...`)
    try {
      runAgy(["plugin", "install", repoRoot])
    } catch (err) {
      const targetDir = resolveInstalledPath()
      if (!fs.existsSync(targetDir)) throw err
      console.warn(
        `agy plugin install failed (likely active session lock on Windows); syncing files directly into ${targetDir}...`,
      )
      const skipped = syncInstalledFiles(targetDir)
      if (skipped.length > 0) {
        console.warn(`Skipped locked files: ${skipped.join(", ")}`)
      }
    }
  }

  if (noStatusline) {
    console.log("Skipping statusLine setup (--no-statusline).")
    return
  }

  const installedPath = resolveInstalledPath()
  const scriptPath = `${installedPath.replace(/\\/g, "/")}/scripts/statusline.mjs`
  const command = /\s/.test(scriptPath) ? `node "${scriptPath}"` : `node ${scriptPath}`
  const statusLineConfig = {
    type: "command",
    command,
    stack_with_default: true,
  }

  const settingsPath = path.join(os.homedir(), ".gemini", "antigravity-cli", "settings.json")
  let settings = {}
  if (fs.existsSync(settingsPath)) {
    const raw = fs.readFileSync(settingsPath, "utf8")
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Expected JSON object in ${settingsPath}`)
    }
    settings = parsed
  }

  const nextSettings = {
    ...settings,
    statusLine: statusLineConfig,
  }

  if (dryRun) {
    console.log(`[dry-run] Would set statusLine in ${settingsPath}:`)
    console.log(JSON.stringify(statusLineConfig, null, 2))
    return
  }

  writeJsonAtomic(settingsPath, nextSettings)
  console.log(`Updated statusLine in ${settingsPath}.`)
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
