// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

/**
 * Antigravity plugin validation wrapper.
 *
 * Runs `agy plugin validate --json <dir>` and fails on any error, or any
 * warning outside expected repo-contributor files (AGENTS.md, .agents/,
 * .github/, tools/, rulesets/, CONTRIBUTING.md, SECURITY.md, HANDOFF.md).
 *
 *   node tools/validate-plugin.mjs [DIR] [--self-test]
 */

import { execFileSync } from "node:child_process"
import path from "node:path"
import process from "node:process"
import { pathToFileURL } from "node:url"

const CONTRIBUTOR_FILES = new Set([
  "AGENTS.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "HANDOFF.md",
])

const CONTRIBUTOR_PREFIXES = [".agents/", ".github/", "tools/", "rulesets/"]

export function isExpectedContributorWarning(file) {
  const normalized = String(file || "").replace(/\\/g, "/").replace(/^\.\//, "")
  if (CONTRIBUTOR_FILES.has(normalized)) return true
  return CONTRIBUTOR_PREFIXES.some((prefix) => normalized.startsWith(prefix))
}

export function evaluateValidationReport(report) {
  const findings = Array.isArray(report?.findings) ? report.findings : []
  const blocking = findings.filter((finding) => {
    if (finding?.severity === "error") return true
    if (finding?.severity === "warning") {
      return !isExpectedContributorWarning(finding.file)
    }
    return false
  })
  return { ok: blocking.length === 0, findings, blocking }
}

function runSelfTest() {
  const clean = evaluateValidationReport({
    findings: [
      { severity: "note", file: "plugin.json", message: "no logo" },
      { severity: "warning", file: "AGENTS.md", message: "ignored at root" },
      { severity: "warning", file: ".agents/skills/pr-ready/SKILL.md", message: "ignored" },
    ],
  })
  if (!clean.ok) {
    console.error("RESULT FAIL self-test expected clean contributor warnings to pass")
    return false
  }

  const badWarning = evaluateValidationReport({
    findings: [{ severity: "warning", file: "skills/ysk/SKILL.md", message: "bad frontmatter" }],
  })
  if (badWarning.ok || badWarning.blocking.length !== 1) {
    console.error("RESULT FAIL self-test expected plugin warning to fail")
    return false
  }

  const badError = evaluateValidationReport({
    findings: [{ severity: "error", file: "hooks.json", message: "invalid json" }],
  })
  if (badError.ok || badError.blocking.length !== 1) {
    console.error("RESULT FAIL self-test expected error to fail")
    return false
  }

  console.log("RESULT PASS")
  return true
}

function main() {
  const args = process.argv.slice(2)
  if (args.includes("--self-test")) {
    process.exitCode = runSelfTest() ? 0 : 1
    return
  }

  const target = path.resolve(args[0] || ".")
  let raw
  try {
    raw = execFileSync("agy", ["plugin", "validate", "--json", target], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
  } catch (err) {
    if (err?.stdout) {
      raw = String(err.stdout)
    } else {
      console.error(`ERROR agy plugin validate failed: ${err?.message || err}`)
      process.exitCode = 2
      return
    }
  }

  let report
  try {
    report = JSON.parse(raw)
  } catch {
    console.error("ERROR could not parse agy plugin validate --json output")
    process.exitCode = 2
    return
  }

  const { ok, findings, blocking } = evaluateValidationReport(report)
  const counts = report?.components ?? {}
  console.log(
    `Plugin ${report?.name || target}: skills ${counts.skills ?? 0} · agents ${counts.agents ?? 0} · hooks ${counts.hooks ?? 0} · mcpServers ${counts.mcpServers ?? 0}`,
  )

  for (const f of findings) {
    const tag = String(f.severity || "info").toUpperCase()
    const ignored = f.severity === "warning" && isExpectedContributorWarning(f.file)
    console.log(`  ${tag}${ignored ? " (contributor file)" : ""} ${f.file || ""}: ${f.message || ""}`)
  }

  if (!ok) {
    console.error(`RESULT FAIL validate-plugin: ${blocking.length} blocking finding(s)`)
    process.exitCode = 1
    return
  }

  console.log("RESULT PASS")
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
if (isMain) main()
