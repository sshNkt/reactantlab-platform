import { describe, expect, it, vi } from "vitest"
import { guardedReconcile } from "@/lib/dashboard/reconcile-guard"
import { GithubRateLimitError } from "@/lib/tickets/errors"

describe("guardedReconcile (the screen reconcile)", () => {
  it("a rate limit does not throw: one log line with code, status and retry_after, and the deferred task does not reject", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const deferred: (() => Promise<unknown>)[] = []
    await expect(guardedReconcile(async () => { throw new GithubRateLimitError(429, 60) }, (t) => void deferred.push(t), 1000)).resolves.toBeUndefined()
    await expect(deferred[0]()).resolves.toBeUndefined()
    expect(err.mock.calls.map((c) => c.join(" "))).toEqual(["[tickets] dashboard reconcile github_rate_limited status=429 retry_after=60"])
    err.mockRestore()
  })

  it("a synchronous failure of the start is caught too", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    await expect(guardedReconcile(() => { throw new Error("secret") }, () => undefined, 1000)).resolves.toBeUndefined()
    expect(err.mock.calls.map((c) => c.join(" "))).toEqual(["[tickets] dashboard reconcile unknown"])
    err.mockRestore()
  })

  it("a slow reconcile does not hold the page longer than the wait", async () => {
    await expect(guardedReconcile(() => new Promise(() => undefined), () => undefined, 5)).resolves.toBeUndefined()
  })
})
