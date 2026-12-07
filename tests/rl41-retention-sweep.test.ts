import { afterEach, describe, expect, it, vi } from "vitest"
import { PAYLOAD_RETENTION_DAYS, REDACT_BATCH, sweepDeletions } from "@/lib/account/sweep"
import { DbError } from "@/lib/tickets/errors"

const sweep = (store: { redactOrphans?: () => Promise<number>; redactExpired: (days: number, limit: number) => Promise<number> }) =>
  sweepDeletions({
    store: { listPending: async () => [], redactOrphans: store.redactOrphans ?? (async () => 0), redactExpired: store.redactExpired },
    isPaused: async () => false,
    deleteDeps: () => {
      throw new Error("no users expected")
    },
  })

afterEach(() => vi.restoreAllMocks())

describe("payload retention in the cron sweep (RL-41)", () => {
  it("asks for the 30-day term and the batch size, and counts the rows in the log line", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    const redactExpired = vi.fn(async () => 7)
    const counts = await sweep({ redactExpired })
    expect(PAYLOAD_RETENTION_DAYS).toBe(30)
    expect(redactExpired).toHaveBeenCalledWith(30, REDACT_BATCH)
    expect(counts.expired).toBe(7)
    expect(info).toHaveBeenCalledWith(expect.stringContaining("expired=7"))
  })

  it("a missing function (migration not applied) is logged by code only and the sweep goes on", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined)
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const redactOrphans = vi.fn(async () => 4)
    const redactExpired = vi.fn(async () => {
      throw new DbError("github_events_redact_expired", "Could not find the function public.github_events_redact_expired(p_limit, p_older_than_days) in the schema cache", "PGRST202")
    })
    const counts = await sweep({ redactOrphans, redactExpired })
    expect(counts).toMatchObject({ redacted: 4, expired: 0 })
    const text = error.mock.calls.map((c) => String(c[0])).join("\n")
    expect(text).toContain("cron redact expired failed")
    expect(text).toContain("PGRST202")
    expect(text).not.toContain("schema cache")
  })

  it("a failing orphan step does not stop the expiry step", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const counts = await sweep({
      redactOrphans: async () => {
        throw new DbError("github_events_redact_orphans", "boom", "57014")
      },
      redactExpired: async () => 2,
    })
    expect(counts).toMatchObject({ redacted: 0, expired: 2 })
  })
})
