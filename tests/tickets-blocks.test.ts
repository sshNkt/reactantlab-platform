import { afterEach, describe, expect, it, vi } from "vitest"
import { reconcile } from "@/lib/tickets/reconcile"
import { evMirrored as ev, HEAD, greenRun, openPull, pullPayload, fixture, reportZip, withRun, workflowPayload, world } from "./stubs/ticket-world"
import { FAKE, addedPatch } from "./stubs/fake-secrets"
import type { PullFile } from "@/lib/tickets/github"

type World = ReturnType<typeof world>

const pf = (path: string, over: Partial<PullFile> = {}): PullFile => ({ path, previousPath: null, status: "modified", changes: 1, patch: null, ...over })
const SCOPE = ["lib/*.ts", "app/api/availability/**"]

/** SLOT-102 is open with PR #5 at HEAD, as in tickets-grade.test.ts. */
async function secondTicket(opts: Parameters<typeof world>[0] = {}) {
  const w = world(opts)
  await w.start()
  w.ticketRuns.get(w.byCode("SLOT-101").id)!.status = "done"
  w.ticketRuns.get(w.byCode("SLOT-102").id)!.status = "open"
  w.pulls.set(5, openPull(5, { headRef: "slot-102-free-slots" }))
  await ev(w, "pull_request", "opened", pullPayload(5, "slot-102-free-slots", HEAD))
  return w
}
const run = (w: World, id: number, over: Record<string, unknown> = {}) => ev(w, "workflow_run", "completed", workflowPayload(id, over))
const result = (w: World) => w.byCode("SLOT-102").tests_result!
const withReport = (w: World, id: number, name = "failed.json") => w.artifacts.set(id, reportZip(withRun(fixture(name), id)))

/** Everything the platform writes or logs about a run, as one string. */
const everything = (w: World, logs: unknown[][]) => JSON.stringify([w.byCode("SLOT-102"), w.activity, w.blocks, logs])

const spies = () => [vi.spyOn(console, "info"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "log")]
const logged = () => spies().flatMap((s) => s.mock.calls)
afterEach(() => vi.restoreAllMocks())

describe("secret_in_code", () => {
  it("blocks a PR that adds a key: tests not counted, no attempt, the run is handled, a fact is stored with the path only", async () => {
    const key = FAKE.github()
    spies()
    const w = await secondTicket({ pullFiles: { 5: [pf("src/a.ts"), pf("src/config.ts", { patch: addedPatch(`export const token = "${key}"`) })] } })
    withReport(w, 8)
    await run(w, 8)
    expect(result(w)).toMatchObject({
      status: "error", error_kind: null, block_reason: "secret_in_code", passed: 0, total: 0, criteria: [],
      block_detail: { paths: ["src/config.ts"], count: 1, limit: null },
    })
    expect(w.byCode("SLOT-102")).toMatchObject({ status: "in_progress", attempts: 0, last_run_id: 8, last_run_attempt: 1 })
    expect(w.activity.at(-1)).toMatchObject({ kind: "tests_blocked", params: { ticket: "SLOT-102", reason: "secret_in_code" } })
    expect(w.blocks).toEqual([{ user_id: "u1", ticket_run_id: w.byCode("SLOT-102").id, head_sha: HEAD, pr_number: 5, reason: "secret_in_code", paths: ["src/config.ts"] }])
    // The value of the key (or a piece of it) is in no result, no row of the database and no log line.
    const all = everything(w, logged())
    expect(all).not.toContain(key)
    expect(all).not.toContain(key.slice(0, 10))
  })

  it("a key in a .env file is found by the name alone (no patch)", async () => {
    const w = await secondTicket({ pullFiles: { 5: [pf("api/.env.local", { status: "added", changes: 3 })] } })
    await run(w, 8)
    expect(result(w)).toMatchObject({ block_reason: "secret_in_code", block_detail: { paths: ["api/.env.local"] } })
  })

  it("is more important than red tests (the report is not used)", async () => {
    const w = await secondTicket({ pullFiles: { 5: [pf("src/a.ts", { patch: addedPatch(FAKE.aws()) })] } })
    withReport(w, 8)
    await run(w, 8)
    expect(result(w)).toMatchObject({ block_reason: "secret_in_code", passed: 0, total: 0, criteria: [] })
  })

  it("a file without a patch is skipped with the event secret_scan_skipped (no path, no content), nothing is blocked", async () => {
    const info = vi.spyOn(console, "info")
    const w = await secondTicket({ pullFiles: { 5: [pf("big/bundle.js", { changes: 9000, patch: null })] } })
    withReport(w, 8)
    await run(w, 8)
    expect(result(w).block_reason).toBeNull()
    const skipped = info.mock.calls.filter((c) => String(c[0]).includes("secret_scan_skipped"))
    expect(skipped).toHaveLength(1)
    expect(JSON.stringify(skipped)).not.toContain("bundle")
  })

  it("a deleted .env is not a secret", async () => {
    const w = await secondTicket({ pullFiles: { 5: [pf(".env", { status: "removed" })] } })
    withReport(w, 8)
    await run(w, 8)
    expect(result(w).block_reason).toBeNull()
  })

  it("is written once however often the run or the reconcile comes back", async () => {
    const w = await secondTicket({ pullFiles: { 5: [pf("a.pem", { status: "added" })] } })
    await run(w, 8)
    await run(w, 8)
    w.clock.now += 61_000
    await reconcile(w.deps, "u1")
    expect(w.blocks).toHaveLength(1)
  })
})

describe("diff_outside_ticket", () => {
  const outside = (n: number) => Array.from({ length: n }, (_, i) => pf(`docs/note-${i}.md`))

  it("blocks above the limit: the text data (paths, n, limit) are in the result; the ticket is not graded", async () => {
    const w = await secondTicket({ scope: { "SLOT-102": SCOPE }, pullFiles: { 5: [pf("lib/slots.ts"), ...outside(4)] } })
    withReport(w, 8)
    await run(w, 8)
    expect(result(w)).toMatchObject({
      status: "error", block_reason: "diff_outside_ticket", passed: 0, total: 0,
      block_detail: { paths: ["docs/note-0.md", "docs/note-1.md", "docs/note-2.md", "docs/note-3.md"], count: 4, limit: 3 },
    })
    expect(w.byCode("SLOT-102")).toMatchObject({ attempts: 0, last_run_id: 8 })
    expect(w.blocks[0]).toMatchObject({ reason: "diff_outside_ticket", paths: ["docs/note-0.md", "docs/note-1.md", "docs/note-2.md", "docs/note-3.md"] })
    expect(w.activity.at(-1)?.params).toEqual({ ticket: "SLOT-102", reason: "diff_outside_ticket" })
  })

  it("at the limit it passes; the limit of the ticket can differ", async () => {
    const atLimit = await secondTicket({ scope: { "SLOT-102": SCOPE }, pullFiles: { 5: outside(3) } })
    withReport(atLimit, 8)
    await run(atLimit, 8)
    expect(result(atLimit).block_reason).toBeNull()
    const strict = await secondTicket({ scope: { "SLOT-102": SCOPE }, outsideLimit: { "SLOT-102": 1 }, pullFiles: { 5: outside(2) } })
    await run(strict, 8)
    expect(result(strict)).toMatchObject({ block_reason: "diff_outside_ticket", block_detail: { count: 2, limit: 1 } })
  })

  it("a ticket without masks has no such check", async () => {
    const w = await secondTicket({ pullFiles: { 5: outside(10) } })
    withReport(w, 8)
    await run(w, 8)
    expect(result(w).block_reason).toBeNull()
  })

  it("order: tests or CI before outside the ticket; a secret before both", async () => {
    const ci = await secondTicket({ scope: { "SLOT-102": SCOPE }, pullFiles: { 5: [...outside(5), pf(".github/workflows/grade.yml")] } })
    await run(ci, 8)
    expect(result(ci).block_reason).toBe("tests_or_ci_modified")
    expect(result(ci).block_detail).toEqual({ paths: [".github/workflows/grade.yml"], count: 1, limit: null, restorable: true })
    const secret = await secondTicket({ scope: { "SLOT-102": SCOPE }, pullFiles: { 5: [...outside(5), pf(".github/workflows/grade.yml"), pf("x.key", { status: "added" })] } })
    await run(secret, 8)
    expect(result(secret).block_reason).toBe("secret_in_code")
  })

  it("a new push that fixes the PR is graded again (a block is per head, not per ticket)", async () => {
    const w = await secondTicket({ scope: { "SLOT-102": SCOPE }, pullFiles: { 5: outside(4) } })
    await run(w, 8)
    expect(result(w).block_reason).toBe("diff_outside_ticket")
    w.pullFiles.set(5, [pf("lib/slots.ts")])
    withReport(w, 9)
    await run(w, 9)
    expect(result(w).block_reason).toBeNull()
    expect(w.byCode("SLOT-102").attempts).toBe(1)
    expect(w.blocks).toHaveLength(1)
  })
})

describe("the late pass of a PR merged without passing tests", () => {
  it.each([
    ["a secret", { pullFiles: { 1: [pf("src/a.ts", { patch: addedPatch(FAKE.openai()) })] } }],
    ["files outside the ticket", { scope: { "SLOT-101": SCOPE }, pullFiles: { 1: [1, 2, 3, 4].map((n) => pf(`docs/${n}.md`)) } }],
  ])("%s: the ticket is not closed", async (_name, opts) => {
    const w = world(opts)
    await w.start()
    await ev(w, "pull_request", "opened", pullPayload(1, "slot-101-services-page", HEAD))
    await ev(w, "pull_request", "closed", pullPayload(1, "slot-101-services-page", HEAD, "Work", { merged: true, merged_at: "2027-01-12T10:00:00Z" }))
    w.pulls.set(1, openPull(1, { headRef: "slot-101-services-page", state: "closed", merged: true, mergedAt: "2027-01-12T10:00:00Z" }))
    greenRun(w, "SLOT-101", HEAD, 70)
    await reconcile(w.deps, "u1")
    expect(w.byCode("SLOT-101").status).toBe("in_progress")
    expect(w.activity.filter((a) => a.kind === "merged")).toHaveLength(0)
  })
})
