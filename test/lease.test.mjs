// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  SideCallTimeout,
  acquireCheckLease,
  callWithTimeout,
  leaseDirectory,
  leaseRoot,
  releaseCheckLease,
} from "../src/lease.mjs"

function makeTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ysk-lease-test-"))
}

test("leaseRoot and leaseDirectory hash identity and session id", () => {
  const tmpdir = makeTempRoot()
  try {
    const root = leaseRoot({ tmpdir, uid: 1000, username: "secret-user" })
    assert.ok(root.startsWith(tmpdir))
    assert.equal(root.includes("secret-user"), false)

    const dir = leaseDirectory("sensitive-session-id", { root })
    assert.ok(dir.startsWith(root))
    assert.equal(dir.includes("sensitive-session-id"), false)
  } finally {
    fs.rmSync(tmpdir, { recursive: true, force: true })
  }
})

test("acquireCheckLease acquires and releaseCheckLease cleans up owner file", async () => {
  const root = makeTempRoot()
  try {
    const lease = await acquireCheckLease("sess-1", { root, owner: "owner-a" })
    assert.ok(lease)
    assert.equal(lease.owner, "owner-a")
    assert.equal(fs.existsSync(lease.path), true)

    assert.equal(await releaseCheckLease({ path: lease.path, owner: "wrong-owner" }), false)
    assert.equal(fs.existsSync(lease.path), true)

    assert.equal(await releaseCheckLease(lease), true)
    assert.equal(fs.existsSync(lease.path), false)
    assert.equal(await releaseCheckLease(lease), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("acquireCheckLease allows only one winner under contention", async () => {
  const root = makeTempRoot()
  try {
    const [a, b] = await Promise.all([
      acquireCheckLease("sess-contend", { root, owner: "owner-a" }),
      acquireCheckLease("sess-contend", { root, owner: "owner-b" }),
    ])
    const winners = [a, b].filter(Boolean)
    assert.equal(winners.length, 1)

    const late = await acquireCheckLease("sess-contend", { root, owner: "owner-c" })
    assert.equal(late, null)

    await releaseCheckLease(winners[0])
    const afterRelease = await acquireCheckLease("sess-contend", { root, owner: "owner-d" })
    assert.ok(afterRelease)
    await releaseCheckLease(afterRelease)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("callWithTimeout resolves on success and aborts/rejects with SideCallTimeout on timeout", async () => {
  const ok = await callWithTimeout(async (signal) => {
    assert.equal(signal.aborted, false)
    return "ok"
  }, 500)
  assert.equal(ok, "ok")

  let observedSignal
  await assert.rejects(
    () =>
      callWithTimeout(
        (signal) =>
          new Promise((_, reject) => {
            observedSignal = signal
            signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
          }),
        25,
      ),
    (err) => err instanceof SideCallTimeout && err.name === "SideCallTimeout",
  )
  assert.equal(observedSignal?.aborted, true)
})
