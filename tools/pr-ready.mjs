// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 jdominick05

/**
 * Head-bound pull-request gate.
 *
 *   node tools/pr-ready.mjs <pr> [--wait SECONDS] [--metadata] [-R OWNER/REPO] [--self-test]
 *
 * The gate only reads GitHub through the `gh` CLI. It never writes, comments,
 * approves or merges. Output is one PASS/FAIL/WARN line per check followed by
 * exactly one RESULT line. Exit 0 pass, 1 fail, 2 tool or configuration error.
 *
 * `--metadata` runs only base, evidence, size, close and text, so CI can check
 * a PR body before a review exists. The full form also binds CI, the review
 * verdict and unresolved threads to the current head SHA.
 */

import { execFileSync } from "node:child_process"
import path from "node:path"
import process from "node:process"
import { pathToFileURL } from "node:url"
import { DEFAULT_SALT, loadPrivacyTerms, scanText } from "./privacy.mjs"

export const REQUIRED_CHECKS = Object.freeze(["test", "pr-metadata", "privacy"])
export const ALLOWED_BASES = Object.freeze(["main"])
export const DEFAULT_REVIEWER = "chatgpt-codex-connector"
export const REVIEW_MARKER = "codex-review-state:v1"

const SUCCESS_REVIEW_STATUSES = new Set(["completed", "success"])
const PENDING_REVIEW_STATUSES = new Set([
  "pending",
  "queued",
  "in_progress",
  "running",
  "started",
  "requested",
  "waiting",
])
const REVIEWED_COMMIT_RE = /Reviewed\s+commit:\s*\**\s*`?([0-9a-fA-F]{7,40})`?/gi

const POLL_MS = 30_000
const PR_FIELDS =
  "number,title,body,state,isDraft,baseRefName,headRefOid,mergeable,mergeStateStatus," +
  "additions,deletions,author,url"

class UsageError extends Error {}
class ToolError extends Error {}

function pass(name) {
  return { name, status: "PASS" }
}

function warn(name, reason) {
  return { name, status: "WARN", reason }
}

function fail(name, reason, extra = {}) {
  return { name, status: "FAIL", reason, ...extra }
}

/* -------------------------------------------------------------------------- */
/* Checks                                                                     */
/* -------------------------------------------------------------------------- */

export function checkBase(pr) {
  const problems = []
  if (pr.state !== "OPEN") problems.push(`state ${pr.state || "unknown"}`)
  if (pr.isDraft) problems.push("draft")
  if (!ALLOWED_BASES.includes(pr.baseRefName)) {
    problems.push(`base ${pr.baseRefName || "(none)"} is not ${ALLOWED_BASES.join("/")}`)
  }
  if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY") {
    problems.push("merge conflict")
  }

  if (problems.length > 0) return fail("base", problems.join("; "))
  if (pr.mergeable === "UNKNOWN" || !pr.mergeable) return warn("base", "mergeability unknown")
  return pass("base")
}

function checkTime(entry) {
  const raw = entry.started_at || entry.created_at || entry.completed_at
  const parsed = Date.parse(String(raw || ""))
  return Number.isFinite(parsed) ? parsed : 0
}

function compareCheckEntries(a, b) {
  return checkTime(a) - checkTime(b)
}

function isCheckSuccess(entry) {
  if (Object.prototype.hasOwnProperty.call(entry, "conclusion")) {
    return entry.status === "completed" && entry.conclusion === "success"
  }
  return entry.state === "success"
}

function isCheckPending(entry) {
  if (Object.prototype.hasOwnProperty.call(entry, "conclusion")) {
    return entry.status !== "completed"
  }
  return entry.state === "pending"
}

function isCheckIgnoredWhenSuccess(entry) {
  // A skipped job is a duplicate non-run when the same check already succeeded;
  // it is still a failure when it is the only run of a required check.
  return (
    entry.conclusion === "cancelled" ||
    entry.conclusion === "skipped" ||
    entry.state === "cancelled" ||
    entry.state === "skipped"
  )
}

function describeCheck(entry) {
  return entry.conclusion || entry.state || entry.status || "unknown"
}

/**
 * Required checks must exist on the head SHA and the latest run of each must
 * have succeeded. A cancelled or skipped duplicate run beside a success is
 * ignored; any other unsuccessful latest run fails. A missing check is a
 * failure, not a pending state.
 */
export function checkCi(checks, headSha) {
  const head = String(headSha || "").toLowerCase()
  if (!head) return fail("ci", "missing head SHA")

  const byName = new Map(REQUIRED_CHECKS.map((name) => [name, []]))
  const entries = [...(checks?.runs || []), ...(checks?.statuses || [])]
  for (const entry of entries) {
    const name = String(entry.name || "").trim()
    if (!byName.has(name)) continue
    const sha = String(entry.head_sha || head).toLowerCase()
    if (sha !== head) continue
    byName.get(name).push(entry)
  }

  const missing = REQUIRED_CHECKS.filter((name) => byName.get(name).length === 0)
  if (missing.length > 0) return fail("ci", `missing ${missing.join(", ")}`)

  const pending = []
  const failed = []
  for (const name of REQUIRED_CHECKS) {
    const runs = byName.get(name).slice().sort(compareCheckEntries)
    const latest = runs[runs.length - 1]
    if (isCheckSuccess(latest)) continue
    if (isCheckPending(latest)) {
      pending.push(name)
      continue
    }
    if (isCheckIgnoredWhenSuccess(latest) && runs.some(isCheckSuccess)) continue
    failed.push(`${name} ${describeCheck(latest)}`)
  }

  if (failed.length > 0) return fail("ci", failed.join(", "))
  if (pending.length > 0) return fail("ci", `pending ${pending.join(", ")}`, { pending: true })
  return pass("ci")
}

function timestamp(value) {
  const parsed = Date.parse(String(value || ""))
  return Number.isFinite(parsed) ? parsed : 0
}

function normalizeLogin(login) {
  const value = String(login || "").trim().toLowerCase()
  return value.endsWith("[bot]") ? value.slice(0, -5) : value
}

export function loginMatches(login, reviewer = DEFAULT_REVIEWER) {
  const target = normalizeLogin(reviewer || DEFAULT_REVIEWER)
  return Boolean(target) && normalizeLogin(login) === target
}

function isPendingReviewStatus(status) {
  const normalized = String(status || "")
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, "_")
  return PENDING_REVIEW_STATUSES.has(normalized)
}

function selectReviewPayload(obj) {
  if (obj.code_review !== undefined && obj.code_review !== null) {
    if (typeof obj.code_review !== "object" || Array.isArray(obj.code_review)) return null
    return obj.code_review
  }
  if (obj.security_review !== undefined && obj.security_review !== null) {
    if (typeof obj.security_review !== "object" || Array.isArray(obj.security_review)) return null
    return obj.security_review
  }
  return obj
}

function extractFirstJsonObject(text) {
  const start = text.indexOf("{")
  if (start < 0) return null
  const prefix = text.slice(0, start)
  if (!/^[\s:]*$/.test(prefix)) return null

  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index++) {
    const ch = text[index]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === "\\") {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === "{") {
      depth++
    } else if (ch === "}") {
      depth--
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return null
}

/**
 * Parse the newest `codex-review-state:v1` JSON payload, or fall back to
 * `Reviewed commit: <sha>`. A malformed newest marker fails closed instead of
 * falling back to an earlier receipt in the same body.
 */
export function parseReviewMarker(body) {
  const text = String(body || "")
  const markerIndex = text.lastIndexOf(REVIEW_MARKER)
  if (markerIndex >= 0) {
    const rest = text.slice(markerIndex + REVIEW_MARKER.length)
    const jsonText = extractFirstJsonObject(rest)
    if (!jsonText) {
      return { source: "marker", malformed: true, reason: "malformed codex-review-state:v1 marker" }
    }
    let parsed
    try {
      parsed = JSON.parse(jsonText)
    } catch {
      return { source: "marker", malformed: true, reason: "malformed codex-review-state:v1 marker" }
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { source: "marker", malformed: true, reason: "malformed codex-review-state:v1 marker" }
    }
    const payload = selectReviewPayload(parsed)
    if (!payload) {
      return { source: "marker", malformed: true, reason: "malformed codex-review-state:v1 marker" }
    }

    let sha = null
    if (payload.commit_sha !== undefined && payload.commit_sha !== null && payload.commit_sha !== "") {
      if (typeof payload.commit_sha !== "string") {
        return { source: "marker", malformed: true, reason: "malformed codex-review-state:v1 marker" }
      }
      sha = payload.commit_sha.trim().toLowerCase()
      if (!/^[0-9a-f]{7,40}$/.test(sha)) {
        return { source: "marker", malformed: true, reason: "malformed codex-review-state:v1 marker" }
      }
    }

    if (payload.status !== undefined && payload.status !== null && typeof payload.status !== "string") {
      return { source: "marker", malformed: true, reason: "malformed codex-review-state:v1 marker" }
    }
    const status = typeof payload.status === "string" ? payload.status.trim() : ""

    let hasFindings = null
    if (payload.has_unresolved_findings !== undefined && payload.has_unresolved_findings !== null) {
      if (typeof payload.has_unresolved_findings !== "boolean") {
        return { source: "marker", malformed: true, reason: "malformed codex-review-state:v1 marker" }
      }
      hasFindings = payload.has_unresolved_findings
    }

    return {
      source: "marker",
      malformed: false,
      sha,
      status,
      hasFindings,
    }
  }

  let lastMatch = null
  for (const match of text.matchAll(REVIEWED_COMMIT_RE)) {
    lastMatch = match
  }
  if (lastMatch) {
    return {
      source: "reviewed-commit",
      malformed: false,
      sha: lastMatch[1].toLowerCase(),
      status: "completed",
      hasFindings: false,
    }
  }
  return null
}

function reviewedMatchesHead(reviewed, head) {
  const review = String(reviewed || "").toLowerCase()
  const target = String(head || "").toLowerCase()
  if (!/^[0-9a-f]{7,40}$/.test(review) || !target) return false
  return target === review || target.startsWith(review)
}

/**
 * Check the newest Codex review state (`codex-review-state:v1` JSON payload,
 * or `Reviewed commit: <sha>` fallback) from `chatgpt-codex-connector`
 * (stripping `[bot]`, overridable via `REVIEWER`).
 */
export function checkReview(snapshot, { reviewer = DEFAULT_REVIEWER } = {}) {
  const head = String(snapshot.pr?.headRefOid || "")
  const targetReviewer = String(reviewer || DEFAULT_REVIEWER).trim() || DEFAULT_REVIEWER
  const comments = Array.isArray(snapshot.comments) ? snapshot.comments : []
  const reviews = Array.isArray(snapshot.reviews) ? snapshot.reviews : []

  const entries = [
    ...comments.map((comment, index) => ({
      body: comment.body || "",
      author: comment.author?.login || "",
      time: timestamp(comment.updated_at || comment.created_at),
      order: index,
    })),
    ...reviews.map((review, index) => ({
      body: review.body || "",
      author: review.author?.login || "",
      time: timestamp(review.submitted_at || review.created_at),
      order: comments.length + index,
    })),
  ]

  const markerEntries = []
  const fallbackEntries = []
  for (const entry of entries) {
    if (!loginMatches(entry.author, targetReviewer)) continue
    const state = parseReviewMarker(entry.body)
    if (!state) continue
    if (state.source === "marker") {
      markerEntries.push({ entry, state })
    } else {
      fallbackEntries.push({ entry, state })
    }
  }

  const pool = markerEntries.length > 0 ? markerEntries : fallbackEntries
  if (pool.length === 0) {
    return fail("review", `no Codex review on ${head}`, { pending: true })
  }

  pool.sort((left, right) => {
    if (left.entry.time !== right.entry.time) return left.entry.time - right.entry.time
    return left.entry.order - right.entry.order
  })
  const { state } = pool[pool.length - 1]

  if (state.malformed) {
    return fail("review", state.reason || "malformed codex-review-state:v1 marker")
  }
  if (state.sha && !reviewedMatchesHead(state.sha, head)) {
    return fail("review", `reviewed commit ${state.sha}, head is ${head}`)
  }
  if (isPendingReviewStatus(state.status)) {
    return fail("review", `Codex review is ${state.status}`, { pending: true })
  }
  if (!state.sha) {
    return fail("review", "malformed codex-review-state:v1 marker: missing commit_sha")
  }

  const normalizedStatus = state.status.trim().toLowerCase()
  if (!SUCCESS_REVIEW_STATUSES.has(normalizedStatus)) {
    return fail("review", `Codex review status is ${state.status || "missing"}`)
  }
  if (state.hasFindings === null) {
    return fail("review", "malformed codex-review-state:v1 marker: missing has_unresolved_findings")
  }
  if (state.hasFindings) {
    return fail("review", "Codex reports unresolved findings")
  }
  return pass("review")
}

/** Outdated threads still count until someone resolves them. */
export function checkThreads(threads) {
  const list = Array.isArray(threads) ? threads : []
  const unresolved = list.filter((thread) => !thread.isResolved)
  if (unresolved.length > 0) return fail("threads", `${unresolved.length} unresolved`)
  return pass("threads")
}

function isPlaceholder(value) {
  const text = String(value || "").trim()
  if (!text) return true
  if (/^<[^>]*>$/.test(text) || /^\{\{[^}]*\}\}$/.test(text)) return true
  if (/\b(?:todo|tbd|fixme|placeholder)\b/i.test(text)) return true
  if (/^(?:n\/a|na|none|nothing|pending|\.{3,}|…|\?+)$/i.test(text)) return true
  if (/<[^<>]{1,80}>/.test(text) || /\{\{[^}]{1,80}\}\}/.test(text)) return true
  return false
}

function isDemoLineValid(value) {
  const text = String(value || "").trim()
  const arrow = text.indexOf("->")
  if (arrow < 0) return false
  const command = text.slice(0, arrow).trim()
  const result = text.slice(arrow + 2).trim()
  if (!command || !result) return false
  if (!/[\p{L}\p{N}]/u.test(command) || !/[\p{L}\p{N}]/u.test(result)) return false
  if (isPlaceholder(command) || isPlaceholder(result)) return false
  return true
}

/** `Demo:` is the end-to-end proof: a command and the observed result. */
export function checkEvidence(pr) {
  const lines = String(pr.body || "").split(/\r?\n/)
  const demoLines = lines.filter((line) => /^\s*Demo:/i.test(line))
  if (demoLines.length === 0) return fail("evidence", "missing Demo")

  const valid = demoLines.some((line) => isDemoLineValid(line.replace(/^\s*Demo:\s*/i, "")))
  if (!valid) return fail("evidence", "Demo must be <command> -> <observed result>")
  return pass("evidence")
}

function findLabelValues(body, label) {
  const pattern = new RegExp(`^\\s*${label}:\\s*(.*)$`, "i")
  return String(body || "")
    .split(/\r?\n/)
    .map((line) => {
      const match = pattern.exec(line)
      return match ? match[1].trim() : null
    })
    .filter((value) => value !== null)
}

function namesSearchTerms(rest) {
  if (/[\/\\]/.test(rest)) return true
  if (/["'`][^"'`]{2,}["'`]/.test(rest)) return true
  if (
    /\b[\w.-]+\.(?:mjs|cjs|js|jsx|ts|tsx|json|md|markdown|yml|yaml|sh|bash|ps1|py|rs|go|java|c|cc|cpp|h|hpp|toml|xml|html|css|scss|txt)\b/i.test(
      rest,
    )
  ) {
    return true
  }
  return false
}

function isBareNothingExisting(value) {
  const text = String(value || "").trim()
  const match = /^nothing\s+existing\b/i.exec(text)
  if (!match) return false
  const rest = text.slice(match[0].length).replace(/^[\s.;:,!-]+/, "").trim()
  if (!rest) return true
  return !namesSearchTerms(rest)
}

function isBareNothing(value) {
  return /^(?:nothing|none)\s*[.!]?$/i.test(String(value || "").trim())
}

const GENERATED_PATH_PATTERNS = [/^dist\//i, /^dist\\/i]

/** Size ignores generated build output (this project commits dist/). */
export function effectiveSize(pr) {
  const files = Array.isArray(pr.files) ? pr.files : []
  if (files.length > 0) {
    let additions = 0
    let deletions = 0
    for (const file of files) {
      const filePath = String(file.path || file.filename || "")
      if (GENERATED_PATH_PATTERNS.some((pattern) => pattern.test(filePath))) continue
      additions += Number(file.additions) || 0
      deletions += Number(file.deletions) || 0
    }
    return { additions, deletions }
  }
  return { additions: Number(pr.additions) || 0, deletions: Number(pr.deletions) || 0 }
}

export function checkSize(pr) {
  const size = effectiveSize(pr)
  if (size.additions <= size.deletions) return pass("size")

  const reuses = findLabelValues(pr.body, "Reuses")
  const removes = findLabelValues(pr.body, "Removes")
  if (reuses.length === 0 || removes.length === 0) return fail("size", "missing Reuses/Removes")

  const reusesValue = reuses.find((value) => value.trim()) || ""
  const removesValue = removes.find((value) => value.trim()) || ""
  if (!reusesValue || !removesValue) return fail("size", "missing Reuses/Removes")

  if (isBareNothingExisting(reusesValue)) {
    return fail("size", "Reuses: nothing existing without search terms")
  }
  if (isBareNothing(removesValue)) {
    return fail("size", "Removes: nothing without reason")
  }
  return pass("size")
}

function stripCodeForClose(text) {
  const output = []
  let fence = null
  for (const line of String(text || "").split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence) fence = null
      output.push("")
      continue
    }
    if (fenceMatch) {
      fence = fenceMatch[1][0]
      output.push("")
      continue
    }
    output.push(line.replace(/(`+)[\s\S]*?\1/g, ""))
  }
  return output.join("\n")
}

/** A backticked or fenced closing keyword does not auto-close on GitHub. */
export function checkClose(pr) {
  const body = String(pr.body || "")
  const plain = stripCodeForClose(body)
  if (/\bCloses\s+#\d+\b/i.test(plain)) return pass("close")
  if (/\bCloses\s+#\d+\b/i.test(body)) return fail("close", "Closes #N must be plain text")
  return fail("close", "missing Closes #N")
}

/** Scan the title, body and commit headlines. Never print the matched value. */
export function checkText(pr, terms = null) {
  const hits = []
  const add = (where, text) => {
    for (const hit of scanText(text, terms)) hits.push({ ...hit, where })
  }

  add("title", pr.title || "")
  add("body", pr.body || "")
  for (const commit of pr.commits || []) {
    const id = String(commit.oid || "").slice(0, 7)
    add(id ? `commit ${id}` : "commit", commit.messageHeadline || "")
  }

  if (hits.length === 0) return pass("text")
  const first = hits[0]
  const location = first.where === "body" ? `body:${first.line}` : first.where
  const more = hits.length > 1 ? ` (+${hits.length - 1} more)` : ""
  return fail("text", `${first.category} in ${location}${more}`)
}

/* -------------------------------------------------------------------------- */
/* Evaluation                                                                 */
/* -------------------------------------------------------------------------- */

export function evaluatePr(snapshot, options = {}) {
  const metadata = Boolean(options.metadata)
  const waiting = Boolean(options.waiting)
  const terms = options.terms || { salt: DEFAULT_SALT, digests: new Set() }
  const pr = snapshot.pr || {}
  const checks = []

  checks.push(checkBase(pr))
  if (!metadata) {
    checks.push(checkCi(snapshot.checks, pr.headRefOid))
    checks.push(checkReview(snapshot, { reviewer: options.reviewer || DEFAULT_REVIEWER }))
    checks.push(checkThreads(snapshot.threads))
  }
  checks.push(checkEvidence(pr))
  checks.push(checkSize(pr))
  checks.push(checkClose(pr))
  checks.push(checkText(pr, terms))

  const hardFailure = checks.find((check) => check.status === "FAIL" && !check.pending)
  const pendingChecks = checks.filter((check) => check.status === "FAIL" && check.pending)

  if (hardFailure) {
    return { checks, result: "FAIL", failure: hardFailure, pending: false }
  }
  if (pendingChecks.length > 0) {
    return {
      checks,
      result: waiting ? "PENDING" : "FAIL",
      failure: pendingChecks[0],
      pending: true,
    }
  }
  return { checks, result: "PASS", failure: null, pending: false }
}

export function renderResult(evaluation) {
  const lines = evaluation.checks.map((check) => {
    const reason = check.reason ? `: ${check.reason}` : ""
    return `${check.status} ${check.name}${reason}`
  })
  if (evaluation.result === "PASS") {
    lines.push("RESULT PASS")
  } else {
    lines.push(`RESULT FAIL ${evaluation.failure.name}: ${evaluation.failure.reason}`)
  }
  return lines
}

/* -------------------------------------------------------------------------- */
/* Self-test                                                                  */
/* -------------------------------------------------------------------------- */

const SELF_TEST_HEAD = "a".repeat(40)
const SELF_TEST_OLD = "b".repeat(40)

function formatCodexMarker(payload) {
  return `<!-- ${REVIEW_MARKER} ${JSON.stringify(payload)} -->`
}

function makeSnapshot() {
  return {
    pr: {
      number: 42,
      title: "Add the demo path",
      body: [
        "Closes #7",
        "",
        "Demo: node scripts/demo.mjs -> RESULT demo ok",
        "Reuses: lib.js formatNote",
        "Removes: nothing; no code was removed",
      ].join("\n"),
      state: "OPEN",
      isDraft: false,
      baseRefName: "main",
      headRefOid: SELF_TEST_HEAD,
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
      additions: 10,
      deletions: 2,
      files: [{ path: "lib.js", additions: 10, deletions: 2 }],
      commits: [{ oid: SELF_TEST_HEAD, messageHeadline: "Add the demo path" }],
      author: { login: "worker" },
    },
    checks: {
      runs: REQUIRED_CHECKS.map((name, index) => ({
        name,
        head_sha: SELF_TEST_HEAD,
        status: "completed",
        conclusion: "success",
        started_at: `2026-01-01T00:0${index}:00Z`,
        completed_at: `2026-01-01T00:0${index}:30Z`,
      })),
      statuses: [],
    },
    comments: [
      {
        id: 1,
        body: formatCodexMarker({
          code_review: {
            commit_sha: SELF_TEST_HEAD,
            status: "completed",
            has_unresolved_findings: false,
          },
        }),
        author: { login: `${DEFAULT_REVIEWER}[bot]` },
        created_at: "2026-01-01T01:00:00Z",
      },
    ],
    reviews: [],
    threads: [{ id: "t1", isResolved: true, isOutdated: false }],
  }
}

export function runSelfTest() {
  const terms = { salt: "pr-ready-self-test", digests: new Set() }
  const cases = []

  cases.push({
    name: "clean PR (code_review)",
    snapshot: makeSnapshot(),
    expected: "RESULT PASS",
  })

  {
    const snapshot = makeSnapshot()
    snapshot.comments[0].body = formatCodexMarker({
      security_review: {
        commit_sha: SELF_TEST_HEAD,
        status: "completed",
        has_unresolved_findings: false,
      },
    })
    cases.push({
      name: "clean PR (security_review)",
      snapshot,
      expected: "RESULT PASS",
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.comments[0].body = formatCodexMarker({
      commit_sha: SELF_TEST_HEAD,
      status: "completed",
      has_unresolved_findings: false,
    })
    cases.push({
      name: "clean PR (root payload)",
      snapshot,
      expected: "RESULT PASS",
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.comments[0].body = `Reviewed commit: ${SELF_TEST_HEAD}`
    cases.push({
      name: "clean PR (Reviewed commit fallback)",
      snapshot,
      expected: "RESULT PASS",
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.comments[0].body = formatCodexMarker({
      code_review: {
        commit_sha: SELF_TEST_OLD,
        status: "completed",
        has_unresolved_findings: false,
      },
    })
    cases.push({
      name: "review on an older commit",
      snapshot,
      expected: `RESULT FAIL review: reviewed commit ${SELF_TEST_OLD}, head is ${SELF_TEST_HEAD}`,
      expectedPending: false,
    })
  }

  for (const status of ["queued", "in_progress", "pending"]) {
    const snapshot = makeSnapshot()
    snapshot.comments[0].body = formatCodexMarker({
      code_review: {
        commit_sha: status === "queued" ? null : SELF_TEST_HEAD,
        status,
        has_unresolved_findings: false,
      },
      security_review: {
        commit_sha: SELF_TEST_HEAD,
        status: "completed",
        has_unresolved_findings: false,
      },
    })
    cases.push({
      name: `pending review status (${status})`,
      snapshot,
      expected: `RESULT FAIL review: Codex review is ${status}`,
      expectedPending: true,
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.comments[0].body = formatCodexMarker({
      code_review: {
        commit_sha: SELF_TEST_HEAD,
        status: "completed",
        has_unresolved_findings: true,
      },
    })
    cases.push({
      name: "unresolved findings",
      snapshot,
      expected: "RESULT FAIL review: Codex reports unresolved findings",
      expectedPending: false,
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.comments[0].body = formatCodexMarker({
      code_review: {
        commit_sha: SELF_TEST_HEAD,
        status: "failed",
        has_unresolved_findings: false,
      },
    })
    cases.push({
      name: "non-success review status",
      snapshot,
      expected: "RESULT FAIL review: Codex review status is failed",
      expectedPending: false,
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.comments[0].body = [
      `Reviewed commit: ${SELF_TEST_HEAD}`,
      `<!-- ${REVIEW_MARKER} {not-valid-json} -->`,
    ].join("\n")
    cases.push({
      name: "malformed newest marker",
      snapshot,
      expected: "RESULT FAIL review: malformed codex-review-state:v1 marker",
      expectedPending: false,
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.comments[0].author = { login: "custom-reviewer[bot]" }
    cases.push({
      name: "REVIEWER override",
      snapshot,
      options: { reviewer: "custom-reviewer" },
      expected: "RESULT PASS",
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.threads = [{ id: "t1", isResolved: false, isOutdated: true }]
    cases.push({
      name: "one unresolved thread",
      snapshot,
      expected: "RESULT FAIL threads: 1 unresolved",
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.pr.body = [
      "Closes #7",
      "",
      "Reuses: lib.js",
      "Removes: nothing; no code was removed",
    ].join("\n")
    cases.push({
      name: "missing Demo",
      snapshot,
      expected: "RESULT FAIL evidence: missing Demo",
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.pr.body = ["Closes #7", "", "Demo: node scripts/demo.mjs -> RESULT demo ok"].join("\n")
    snapshot.pr.additions = 10
    snapshot.pr.deletions = 0
    snapshot.pr.files = [{ path: "lib.js", additions: 10, deletions: 0 }]
    cases.push({
      name: "net-additive without Reuses/Removes",
      snapshot,
      expected: "RESULT FAIL size: missing Reuses/Removes",
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.pr.body = [
      "`Closes #7`",
      "",
      "Demo: node scripts/demo.mjs -> RESULT demo ok",
      "Reuses: lib.js",
      "Removes: nothing; no code was removed",
    ].join("\n")
    cases.push({
      name: "backticked Closes",
      snapshot,
      expected: "RESULT FAIL close: Closes #N must be plain text",
    })
  }

  {
    const snapshot = makeSnapshot()
    snapshot.checks.runs = snapshot.checks.runs.filter((run) => run.name !== "pr-metadata")
    cases.push({
      name: "required check missing on the head",
      snapshot,
      expected: "RESULT FAIL ci: missing pr-metadata",
    })
  }

  let failed = 0
  for (const testCase of cases) {
    const evaluation = evaluatePr(testCase.snapshot, { terms, ...testCase.options })
    const lines = renderResult(evaluation)
    const actual = lines[lines.length - 1]
    const pendingOk =
      testCase.expectedPending === undefined || evaluation.pending === testCase.expectedPending
    const waitOk =
      testCase.expectedPending !== true ||
      evaluatePr(testCase.snapshot, { terms, ...testCase.options, waiting: true }).result ===
        "PENDING"

    if (actual === testCase.expected && pendingOk && waitOk) {
      console.log(`PASS self-test: ${testCase.name}`)
    } else {
      console.log(`FAIL self-test: ${testCase.name}`)
      console.log(`  expected: ${testCase.expected}`)
      console.log(`  actual:   ${actual}`)
      if (!pendingOk) {
        console.log(`  expected pending: ${testCase.expectedPending}, actual: ${evaluation.pending}`)
      }
      if (!waitOk) {
        console.log("  expected waiting evaluation result to be PENDING")
      }
      failed++
    }
  }

  if (failed === 0) {
    console.log("RESULT PASS")
    return true
  }
  console.log(`RESULT FAIL self-test: ${failed} of ${cases.length} cases failed`)
  return false
}

/* -------------------------------------------------------------------------- */
/* CLI                                                                        */
/* -------------------------------------------------------------------------- */

function parseRepo(value) {
  const match = /^([^/\s]+)\/([^/\s]+)$/.exec(String(value || "").trim())
  if (!match) throw new UsageError("-R must be OWNER/REPO")
  return { owner: match[1], repo: match[2] }
}

export function parseArgs(argv) {
  const options = {
    pr: null,
    wait: null,
    metadata: false,
    repo: null,
    selfTest: false,
    help: false,
  }

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === "--metadata") {
      options.metadata = true
    } else if (arg === "--self-test") {
      options.selfTest = true
    } else if (arg === "--help" || arg === "-h") {
      options.help = true
    } else if (arg === "--wait" || arg.startsWith("--wait=")) {
      if (options.wait !== null) throw new UsageError("--wait may be given once")
      const value = arg === "--wait" ? argv[++index] : arg.slice("--wait=".length)
      if (value === undefined || !/^\d+$/.test(value)) {
        throw new UsageError("--wait must be a non-negative integer")
      }
      options.wait = Number(value)
    } else if (arg === "-R" || arg === "--repo" || arg.startsWith("--repo=")) {
      if (options.repo !== null) throw new UsageError("-R may be given once")
      const value = arg === "-R" || arg === "--repo" ? argv[++index] : arg.slice("--repo=".length)
      if (value === undefined || value === "") throw new UsageError("-R requires OWNER/REPO")
      options.repo = value
    } else if (arg.startsWith("-")) {
      throw new UsageError(`unknown option ${arg}`)
    } else if (options.pr === null) {
      options.pr = arg
    } else {
      throw new UsageError("only one PR number may be given")
    }
  }

  if (options.selfTest) {
    if (
      options.pr !== null ||
      options.wait !== null ||
      options.metadata ||
      options.repo !== null
    ) {
      throw new UsageError("--self-test cannot be combined with a PR or other options")
    }
    return options
  }

  if (options.help) return options
  if (options.pr === null) throw new UsageError("a PR number is required")
  if (!/^[1-9]\d*$/.test(options.pr)) throw new UsageError("PR must be a positive integer")
  if (options.repo !== null) parseRepo(options.repo)
  return options
}

function printUsage(write = console.log) {
  write(
    "Usage: node tools/pr-ready.mjs <pr> [--wait SECONDS] [--metadata] [-R OWNER/REPO] [--self-test]",
  )
  write("")
  write("  --metadata     run base, evidence, size, close and text only")
  write("  --wait N       poll pending CI or review for at most N seconds")
  write("  -R OWNER/REPO  repository (default: the current gh repository)")
  write("  --self-test    run the no-network self-test")
  write("")
  write("Output: one PASS/FAIL/WARN line per check, then RESULT PASS or RESULT FAIL.")
  write("Exit 0 pass, 1 fail, 2 tool or configuration error.")
}

/* -------------------------------------------------------------------------- */
/* GitHub reads                                                               */
/* -------------------------------------------------------------------------- */

function runGh(args) {
  try {
    return execFileSync("gh", args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
  } catch (err) {
    if (err.code === "ENOENT") throw new ToolError("gh CLI not found in PATH")
    const stderr = err.stderr ? String(err.stderr).trim() : ""
    const first = stderr.split(/\r?\n/).find(Boolean) || ""
    throw new ToolError(`gh ${args[0] || "command"} failed${first ? `: ${first}` : ""}`)
  }
}

function parseJson(text, what) {
  try {
    return JSON.parse(text)
  } catch {
    throw new ToolError(`invalid JSON from GitHub (${what})`)
  }
}

function ghJsonLines(args) {
  const output = runGh(args).trim()
  if (!output) return []
  return output
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => parseJson(line, "api line"))
}

function resolveRepo() {
  const output = runGh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]).trim()
  const match = /^([^/\s]+)\/([^/\s]+)$/.exec(output)
  if (!match) throw new ToolError("could not determine OWNER/REPO; pass -R")
  return { owner: match[1], repo: match[2] }
}

function normalizeComment(comment) {
  return {
    id: comment.id,
    body: comment.body || "",
    author: { login: comment.user?.login || "" },
    created_at: comment.created_at || "",
    updated_at: comment.updated_at || "",
  }
}

function normalizeReview(review) {
  return {
    id: review.id,
    state: review.state || "",
    commit_id: review.commit_id || "",
    author: { login: review.user?.login || "" },
    submitted_at: review.submitted_at || "",
    created_at: review.created_at || "",
    body: review.body || "",
  }
}

function normalizePr(pr) {
  return {
    ...pr,
    title: pr.title || "",
    body: pr.body || "",
    commits: Array.isArray(pr.commits)
      ? pr.commits.map((commit) => ({
          oid: commit.oid || "",
          messageHeadline: commit.messageHeadline || "",
        }))
      : [],
    files: Array.isArray(pr.files)
      ? pr.files.map((file) => ({
          path: file.path || file.filename || "",
          additions: Number(file.additions) || 0,
          deletions: Number(file.deletions) || 0,
        }))
      : [],
    author: { login: pr.author?.login || "" },
  }
}

function fetchThreads(repo, prNumber) {
  const query =
    "query($owner:String!,$name:String!,$number:Int!,$endCursor:String){" +
    "repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$endCursor){" +
    "pageInfo{hasNextPage endCursor}nodes{id isResolved isOutdated}}}}}"

  const threads = []
  let cursor = null

  for (let page = 0; page < 100; page++) {
    const args = [
      "api",
      "graphql",
      "-f",
      `query=${query}`,
      "-F",
      `owner=${repo.owner}`,
      "-F",
      `name=${repo.repo}`,
      "-F",
      `number=${prNumber}`,
    ]
    if (cursor) args.push("-f", `endCursor=${cursor}`)

    const data = parseJson(runGh(args), "reviewThreads")
    if (Array.isArray(data.errors) && data.errors.length > 0) {
      throw new ToolError(`GitHub GraphQL error: ${data.errors[0].message || "unknown"}`)
    }

    const connection = data?.data?.repository?.pullRequest?.reviewThreads
    if (!connection) throw new ToolError("GitHub GraphQL returned no reviewThreads")
    threads.push(...(connection.nodes || []))

    if (!connection.pageInfo?.hasNextPage) return threads
    cursor = connection.pageInfo.endCursor
    if (!cursor) throw new ToolError("GitHub GraphQL pagination lost its cursor")
  }

  throw new ToolError("GitHub GraphQL reviewThreads pagination exceeded 100 pages")
}

function fetchSnapshot(repo, prNumber, { metadata = false } = {}) {
  const slug = `${repo.owner}/${repo.repo}`
  const pr = parseJson(
    runGh(["pr", "view", String(prNumber), "-R", slug, "--json", PR_FIELDS]),
    "pr view",
  )
  const head = String(pr.headRefOid || "")
  if (!head) throw new ToolError("PR has no head SHA")

  const files = ghJsonLines([
    "api",
    "--paginate",
    "--jq",
    ".[] | @json",
    `repos/${slug}/pulls/${prNumber}/files?per_page=100`,
  ]).map((file) => ({
    path: file.filename || "",
    additions: Number(file.additions) || 0,
    deletions: Number(file.deletions) || 0,
  }))

  // The REST endpoint paginates; `gh pr view` can cap a long PR's commit list.
  const commits = ghJsonLines([
    "api",
    "--paginate",
    "--jq",
    ".[] | @json",
    `repos/${slug}/pulls/${prNumber}/commits?per_page=100`,
  ]).map((commit) => {
    const message = String(commit.commit?.message || "").replace(/\r\n/g, "\n")
    return {
      oid: commit.sha || "",
      messageHeadline: message.split("\n")[0] || "",
    }
  })

  // `--metadata` is the CI form. It must not need the checks, issues or
  // GraphQL permissions that the full gate needs, so do not read them.
  if (metadata) {
    return {
      pr: normalizePr({ ...pr, files, commits }),
      checks: { runs: [], statuses: [] },
      comments: [],
      reviews: [],
      threads: [],
    }
  }

  const runs = ghJsonLines([
    "api",
    "--paginate",
    "--jq",
    ".check_runs[] | @json",
    `repos/${slug}/commits/${head}/check-runs?per_page=100`,
  ]).map((run) => ({
    name: run.name,
    head_sha: run.head_sha || head,
    status: run.status,
    conclusion: run.conclusion,
    started_at: run.started_at,
    completed_at: run.completed_at,
  }))

  const statuses = ghJsonLines([
    "api",
    "--paginate",
    "--jq",
    ".[] | @json",
    `repos/${slug}/commits/${head}/statuses?per_page=100`,
  ]).map((status) => ({
    name: status.context,
    head_sha: head,
    state: status.state,
    created_at: status.created_at,
  }))

  const issueComments = ghJsonLines([
    "api",
    "--paginate",
    "--jq",
    ".[] | @json",
    `repos/${slug}/issues/${prNumber}/comments?per_page=100`,
  ]).map(normalizeComment)

  const reviewComments = ghJsonLines([
    "api",
    "--paginate",
    "--jq",
    ".[] | @json",
    `repos/${slug}/pulls/${prNumber}/comments?per_page=100`,
  ]).map(normalizeComment)

  const reviews = ghJsonLines([
    "api",
    "--paginate",
    "--jq",
    ".[] | @json",
    `repos/${slug}/pulls/${prNumber}/reviews?per_page=100`,
  ]).map(normalizeReview)

  return {
    pr: normalizePr({ ...pr, files, commits }),
    checks: { runs, statuses },
    comments: [...issueComments, ...reviewComments],
    reviews,
    threads: fetchThreads(repo, prNumber),
  }
}

/** Best-effort, non-fatal: the same author's last three net-additive PRs. */
function maybeReusesWarning(repo, pr) {
  const author = pr.author?.login
  if (!author) return null
  try {
    const output = runGh([
      "pr",
      "list",
      "-R",
      `${repo.owner}/${repo.repo}`,
      "--author",
      author,
      "--state",
      "all",
      "--limit",
      "20",
      "--json",
      "number,state,additions,deletions,body",
    ])
    const list = parseJson(output, "pr list")
    const candidates = list
      .filter((entry) => String(entry.state || "").toUpperCase() === "MERGED")
      .filter((entry) => Number(entry.additions) > Number(entry.deletions))
      .slice(0, 3)
    if (candidates.length !== 3) return null

    const allBare = candidates.every((entry) => {
      const values = findLabelValues(entry.body, "Reuses")
      if (values.length === 0) return false
      const value = values.find((item) => item.trim()) || ""
      return isBareNothingExisting(value)
    })
    return allBare
      ? `WARN reuses: last 3 net-additive PRs by ${author} claim nothing existing`
      : null
  } catch {
    return null
  }
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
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
    const repo = options.repo ? parseRepo(options.repo) : resolveRepo()
    const terms = loadPrivacyTerms({ root: process.cwd() })
    const waitSeconds = options.wait ?? 0
    const evaluationOptions = {
      metadata: options.metadata,
      waiting: waitSeconds > 0,
      reviewer: process.env.REVIEWER || DEFAULT_REVIEWER,
      terms,
    }
    const deadline = waitSeconds > 0 ? Date.now() + waitSeconds * 1000 : 0

    let snapshot = fetchSnapshot(repo, options.pr, { metadata: options.metadata })
    let evaluation = evaluatePr(snapshot, evaluationOptions)

    while (evaluation.pending && waitSeconds > 0) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      const delay = Math.min(POLL_MS, remaining)
      const label = evaluation.failure
        ? `${evaluation.failure.name}: ${evaluation.failure.reason}`
        : "checks"
      process.stderr.write(`WAIT ${label} (${Math.ceil(delay / 1000)}s)\n`)
      await sleep(delay)
      // Do not poll after the bound; report the last evaluation instead.
      if (Date.now() >= deadline) break
      snapshot = fetchSnapshot(repo, options.pr, { metadata: options.metadata })
      evaluation = evaluatePr(snapshot, evaluationOptions)
    }

    const warning = options.metadata ? null : maybeReusesWarning(repo, snapshot.pr)
    const lines = renderResult(evaluation)
    if (warning) lines.splice(lines.length - 1, 0, warning)
    for (const line of lines) console.log(line)

    process.exitCode = evaluation.result === "PASS" ? 0 : 1
  } catch (err) {
    fatal(err)
  }
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
if (isMain) await main()
