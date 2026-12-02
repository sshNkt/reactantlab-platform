import { readFileSync } from "node:fs"
import { join } from "node:path"
import { zipSync, strToU8 } from "fflate"
import { vi } from "vitest"
import { headsOf, isStaleObservation } from "@/lib/tickets/branch-obs"
import { isRunCounted } from "@/lib/tickets/counted"
import type { TicketDeps } from "@/lib/tickets/deps"
import type { GradeGithub, GradeRunInfo, PullAuthor, PullFile, PullInfo } from "@/lib/tickets/github"
import { handleTicketEvent } from "@/lib/tickets/handle-event"
import { ensureTicketRuns } from "@/lib/tickets/start"
import type { TicketStore } from "@/lib/tickets/store"
import { WORKING_STATUSES, type LinkPrInput, type LinkPrOutcome, type UnlinkOutcome, type NewActivity, type NewTicketBlock, type SprintRunCtx, type SprintTicket, type TicketRun } from "@/lib/tickets/types"

/**
 * `updatedAt` of a stub PR that the test did not set: the stub GitHub keeps `updated_at` like GitHub does, it moves one second forward
 * every time the state of the PR (head, base, state, merge, title) differs from what was returned before. A test that races
 * snapshots sets `updatedAt` itself.
 */
export const AUTO_TIME = "auto"
const BASE_TIME = Date.parse("2027-01-11T14:00:00Z")

export const REPO_ID = 900
export const REPO = "org/slotly-octo"
export const HEAD = "77e6186a1b2c3d4e5f60718293a4b5c6d7e8f901"

/** In-memory model of the ticket tables. Each method body is synchronous, so it is atomic like one SQL statement. */
export function memoryTicketStore(opts: { runs?: Partial<SprintRunCtx>[]; now?: () => Date; scope?: Record<string, string[] | null>; outsideLimit?: Record<string, number> } = {}) {
  const sprintRuns = new Map<string, SprintRunCtx>()
  const ticketRuns = new Map<string, TicketRun>()
  const activity: (NewActivity & { id: number })[] = []
  const blocks: NewTicketBlock[] = []
  const reconciledAt = new Map<string, number>()
  const sprintTickets: Record<string, SprintTicket[]> = {
    s1: [101, 102, 103].map((n, i) => ({ id: `t${n}`, code: `SLOT-${n}`, position: i + 1 })),
    s3: [12, 13].map((n, i) => ({ id: `a${n}`, code: `ACME-${n}`, position: i + 1 })),
    s2: [201, 202].map((n, i) => ({ id: `t${n}`, code: `SLOT-${n}`, position: i + 1 })),
  }
  const defaults: SprintRunCtx = { id: "sr1", user_id: "u1", sprint_id: "s1", sprint_position: 1, repo: REPO, repo_id: REPO_ID, ticket_prefix: "SLOT", current_day: 1, completed_at: null, created_at: "2027-01-11T14:00:00Z" }
  for (const r of opts.runs ?? [{}]) sprintRuns.set((r.id ?? defaults.id), { ...defaults, ...r })
  let seq = 0
  /** pr_observed of the ticket runs: per ticket run, per PR number (see 20261119150000_ticket_observed_state.sql). */
  const observed = new Map<string, Map<number, number>>()
  const seenOf = (id: string, pr: number) => observed.get(id)?.get(pr) ?? null
  /** Rows written by the current store call, even if the written values equal the old ones (an SQL update moves the revision regardless). */
  const touched = new Set<string>()
  const touch = (id: string) => touched.add(id)
  const observe = (id: string, pr: number, at: number) => {
    touch(id)
    observed.set(id, (observed.get(id) ?? new Map()).set(pr, at))
  }
  /** `ticket_runs.revision`: moved by the wrapper at the end of this function for every store call that changed the row (the BEFORE UPDATE trigger). */
  const revisions = new Map<string, number>()
  const revisionOf = (id: string) => revisions.get(id) ?? 0

  /** `tickets.type` and `tickets.branch_name`: SLOT-202 is the code_review ticket with Kai's branch, all others follow the template. */
  const contentOf = (code: string) => ({
    ...(code === "SLOT-202" ? { type: "code_review", branch_name: "kai/cancel-booking" } : { type: "feature", branch_name: `${code.toLowerCase()}-work` }),
    // RL-30: no masks unless the test gives them (no "outside the ticket" check); the default limit of the database.
    scope_paths: opts.scope?.[code] ?? null,
    outside_limit: opts.outsideLimit?.[code] ?? 3,
  })
  const codeOf = (ticketId: string) => Object.values(sprintTickets).flat().find((t) => t.id === ticketId)!
  const sorted = (runId: string) => [...ticketRuns.values()].filter((t) => t.sprint_run_id === runId).sort((a, b) => a.position - b.position)
  const active = (list: SprintRunCtx[]) => list.filter((r) => r.completed_at === null).sort((a, b) => a.sprint_position - b.sprint_position)[0] ?? null

  const nowIso = () => (opts.now?.() ?? new Date()).toISOString()
  /** Same as `insert ... on conflict (user_id, dedupe_key) do nothing`. */
  const activityRow = (a: NewActivity): boolean => {
    if (activity.some((x) => x.user_id === a.user_id && x.dedupe_key === a.dedupe_key)) return false
    activity.push({ ...a, id: ++seq })
    return true
  }
  /** sprint_settle: next ticket opens, day raised (never lowered), sprint completed once. */
  const settle = (runId: string): { opened: boolean; completed: boolean } => {
    const list = sorted(runId)
    const run = sprintRuns.get(runId)
    if (!run || list.length === 0) return { opened: false, completed: false }
    const next = list.find((t) => t.status === "locked")
    let opened = false
    if (next && list.filter((t) => t.position < next.position).every((t) => t.status === "done")) {
      next.status = "open"
      next.started_at = nowIso()
      opened = true
    }
    const done = list.filter((t) => t.status === "done").length
    run.current_day = Math.max(run.current_day, Math.min(1 + done, list.length))
    let completed = false
    if (done === list.length) {
      if (run.completed_at === null) {
        run.completed_at = nowIso()
        completed = true
      }
      activityRow({ user_id: run.user_id, sprint_run_id: run.id, ticket_run_id: null, kind: "sprint_done", params: { sprint: run.sprint_position }, url: null, dedupe_key: `sprint_done:${run.id}` })
    }
    return { opened, completed }
  }
  /** _ticket_close_locked. */
  const close = (t: TicketRun, pr: number, headSha: string, prBranch: string | null, mergedAt: string, repoUrl: string) => {
    touch(t.id)
    t.status = "done"
    t.merged_at = mergedAt
    t.pr_number = pr
    t.head_sha = headSha
    t.pr_branch = prBranch ?? t.pr_branch
    t.merged_head_sha = null
    t.merged_pr_number = null
    activityRow({ user_id: t.user_id, sprint_run_id: t.sprint_run_id, ticket_run_id: t.id, kind: "merged", params: { ticket: t.code }, url: `${repoUrl}/pull/${pr}`, dedupe_key: `merged:${t.code}` })
    settle(t.sprint_run_id)
  }
  /** ticket_link_pr. */
  const link = (id: string, input: LinkPrInput): LinkPrOutcome => {
    const mode = input.mode ?? "keep"
    const t = ticketRuns.get(id)
    const at = Date.parse(input.observedAt)
    const refused = (reason: NonNullable<LinkPrOutcome["reason"]>): LinkPrOutcome => ({ linked: false, previous_pr: t?.pr_number ?? null, head_changed: false, reason, revision: reason === "same_time_conflict" ? revisionOf(id) : null })
    if (!t) return refused("not_found")
    if (!WORKING_STATUSES.includes(t.status)) return refused("not_working")
    if (input.base !== "main") return refused("base")
    const seen = seenOf(id, input.pr)
    if (seen !== null && at < seen) return refused("stale")
    if (seen !== null && at === seen && (t.pr_number !== input.pr || t.head_sha !== input.headSha) && input.expectedRevision !== revisionOf(id)) return refused("same_time_conflict")
    if (t.pr_number !== null && t.pr_number !== input.pr && (mode === "keep" || t.pr_number > input.pr)) return refused("other_pr")
    observe(id, input.pr, at)
    const headChanged = t.head_sha !== null && t.head_sha !== input.headSha
    const previous = t.pr_number
    if (t.status === "in_review" && (headChanged || previous !== input.pr)) t.status = "in_progress"
    if (t.status === "open") t.status = "in_progress"
    t.pr_number = input.pr
    t.head_sha = input.headSha
    t.pr_branch = input.prBranch
    t.merged_head_sha = null
    t.merged_pr_number = null
    return { linked: true, previous_pr: previous, head_changed: headChanged, reason: null, revision: null }
  }

  const store: TicketStore = {
    findActiveSprintRun: async (repoId) => active([...sprintRuns.values()].filter((r) => r.repo_id === repoId)),
    findActiveSprintRunForUser: async (userId) => active([...sprintRuns.values()].filter((r) => r.user_id === userId && r.repo_id !== null)),
    listActiveSprintRuns: async (limit) =>
      [...sprintRuns.values()]
        .filter((r) => r.completed_at === null && r.repo_id !== null)
        .sort((a, b) => (reconciledAt.get(a.id) ?? -1) - (reconciledAt.get(b.id) ?? -1) || a.id.localeCompare(b.id))
        .slice(0, limit),
    getSprintRun: async (id) => sprintRuns.get(id) ?? null,
    listSprintTickets: async (sprintId) => sprintTickets[sprintId] ?? [],
    listTicketRuns: async (runId) => sorted(runId).map((t) => ({ ...t })),
    insertTicketRuns: async (rows) => {
      for (const r of rows) {
        if ([...ticketRuns.values()].some((t) => t.sprint_run_id === r.sprint_run_id && t.ticket_id === r.ticket_id)) continue
        const t = codeOf(r.ticket_id)
        const id = `tr${++seq}`
        ticketRuns.set(id, {
          id, user_id: r.user_id, sprint_run_id: r.sprint_run_id, ticket_id: r.ticket_id, code: t.code, position: t.position, ...contentOf(t.code),
          status: r.status, pr_number: null, head_sha: null, pr_branch: null, merged_head_sha: null, merged_pr_number: null, branch: null, branch_obs: {}, branch_heads: {}, read_at: null, branch_pushed_at: null, pushed_at: null, attempts: 0,
          last_run_id: null, last_run_attempt: null, no_report_run_id: null, no_report_run_attempt: null, started_at: r.started_at, merged_at: null, tests_result: null,
        })
      }
    },
    recordBranch: async (id, branch, at) => {
      const t = ticketRuns.get(id)
      if (!t || t.branch_pushed_at !== null) return false
      touch(id)
      t.branch = branch
      t.branch_pushed_at = at
      return true
    },
    // ticket_record_branch_head (20261205120000_rl25_branch_obs.sql): newer observation wins, equal time is stale, same sha moves nothing, the future is refused.
    recordBranchHead: async (id, branch, sha, observedAt) => {
      const t = ticketRuns.get(id)
      if (!t) return { changed: false, stale: false }
      if (observedAt.getTime() > (opts.now?.() ?? new Date()).getTime() + 5 * 60_000) throw new Error("ticket_record_branch_head: observation is in the future")
      const recorded = t.branch_obs[branch]
      if (isStaleObservation(recorded, observedAt)) return { changed: false, stale: true }
      if (recorded && recorded.sha === sha) return { changed: false, stale: false }
      touch(id)
      const dayAgo = (opts.now?.() ?? new Date()).getTime() - 86_400_000
      const kept = Object.fromEntries(Object.entries(t.branch_obs).filter(([k, o]) => k !== branch && !(o.sha === null && Date.parse(o.at) < dayAgo)))
      t.branch_obs = { ...kept, [branch]: { sha, at: observedAt.toISOString() } }
      t.branch_heads = headsOf(t.branch_obs)
      return { changed: true, stale: false }
    },
    isBranchObservationStale: async (id, branch, observedAt) => isStaleObservation(ticketRuns.get(id)?.branch_obs[branch], observedAt),
    recordPush: async (id, at) => {
      const t = ticketRuns.get(id)
      if (t && (t.pushed_at === null || t.pushed_at < at)) {
        touch(id)
        t.pushed_at = at
      }
    },
    markInProgress: async (id) => {
      const t = ticketRuns.get(id)
      if (t?.status === "open") {
        touch(id)
        t.status = "in_progress"
      }
    },
    setBranch: async (id, branch) => {
      const t = ticketRuns.get(id)
      // The real store updates only when the branch differs (no needless revision).
      if (t && t.branch !== branch) {
        touch(id)
        t.branch = branch
      }
    },
    linkPr: async (id, input) => link(id, input),
    unlinkPr: async (id, pr, observedAt, expectedRevision): Promise<UnlinkOutcome> => {
      const t = ticketRuns.get(id)
      if (!t || t.pr_number !== pr || t.status === "done") return { unlinked: false, reason: null, revision: null }
      const at = Date.parse(observedAt)
      const seen = seenOf(id, pr)
      if (seen !== null && at < seen) return { unlinked: false, reason: "stale", revision: null }
      if (seen !== null && at === seen && expectedRevision !== revisionOf(id)) return { unlinked: false, reason: "same_time_conflict", revision: revisionOf(id) }
      observe(id, pr, at)
      t.pr_number = null
      t.head_sha = null
      t.pr_branch = null
      t.status = "in_progress"
      return { unlinked: true, reason: null, revision: null }
    },
    applyTestRun: async (id, input) => {
      const t = ticketRuns.get(id)
      if (!t || !WORKING_STATUSES.includes(t.status) || t.pr_number !== input.pr || t.head_sha !== input.headSha) return "stale"
      const run = { id: input.runId, attempt: input.attempt }
      if (isRunCounted({ id: t.last_run_id, attempt: t.last_run_attempt }, run)) return "duplicate"
      const r = input.result
      if (r.status === "error" && r.error_kind === "no_report" && !r.block_reason) {
        // ticket_apply_run, a run without a report: its own position; never replaces a result of this PR and head that is not a no_report.
        if (isRunCounted({ id: t.no_report_run_id, attempt: t.no_report_run_attempt }, run)) return "duplicate"
        const had = t.tests_result
        if (had && had.head_sha === input.headSha && had.pr_number === input.pr && !(had.status === "error" && had.error_kind === "no_report")) return "duplicate"
        t.tests_result = { ...r, pr_number: input.pr, head_sha: input.headSha }
        t.attempts += 1
        t.no_report_run_id = input.runId
        t.no_report_run_attempt = input.attempt
        t.status = input.nextStatus
        return "applied"
      }
      t.tests_result = { ...r, pr_number: input.pr, head_sha: input.headSha }
      if (input.countAttempt !== false) t.attempts += 1
      t.last_run_id = input.runId
      t.last_run_attempt = input.attempt
      t.status = input.nextStatus
      return "applied"
    },
    mergeTicket: async (id, input) => {
      const t = ticketRuns.get(id)
      if (!t) return "ignored"
      if (t.status === "done") {
        settle(t.sprint_run_id)
        return "already_done"
      }
      if (t.status === "locked") return "ignored"
      const at = Date.parse(input.observedAt)
      const seen = seenOf(id, input.pr)
      if (seen !== null && at < seen) return "stale"
      const r = t.tests_result
      const passed = r !== null && r.status === "passed" && !r.block_reason && r.pr_number === input.pr && r.head_sha === input.headSha && (t.pr_number === input.pr || t.merged_pr_number === input.pr)
      if (passed) {
        close(t, input.pr, input.headSha, null, input.mergedAt, input.repoUrl)
        return "done"
      }
      activityRow({ user_id: t.user_id, sprint_run_id: t.sprint_run_id, ticket_run_id: t.id, kind: "merged_unpassed", params: { pr: input.pr, ticket: t.code, head_sha: input.headSha }, url: `${input.repoUrl}/pull/${input.pr}`, dedupe_key: `merged_unpassed:${input.pr}` })
      observe(id, input.pr, at)
      if (t.pr_number === input.pr) {
        const remember = t.merged_pr_number === null || t.merged_pr_number <= input.pr
        t.pr_number = null
        t.head_sha = null
        t.pr_branch = null
        t.status = "in_progress"
        if (remember) {
          t.merged_pr_number = input.pr
          t.merged_head_sha = input.headSha
        }
      }
      return "unpassed"
    },
    applyMergedRun: async (id, input) => {
      const t = ticketRuns.get(id)
      if (!t || !WORKING_STATUSES.includes(t.status) || t.merged_pr_number !== input.pr || t.merged_head_sha !== input.headSha || t.pr_number !== null) return "stale"
      if (input.result.status !== "passed" || input.result.block_reason) return "stale"
      if (isRunCounted({ id: t.last_run_id, attempt: t.last_run_attempt }, { id: input.runId, attempt: input.attempt })) return "duplicate"
      t.tests_result = { ...input.result, pr_number: input.pr, head_sha: input.headSha }
      t.attempts += 1
      t.last_run_id = input.runId
      t.last_run_attempt = input.attempt
      activityRow({ user_id: t.user_id, sprint_run_id: t.sprint_run_id, ticket_run_id: t.id, kind: "tests_result", params: { ticket: t.code, passed: input.result.passed, total: input.result.total }, url: input.testsUrl, dedupe_key: `tests:${input.runId}:${input.attempt}` })
      close(t, input.pr, input.headSha, input.prBranch, input.mergedAt, input.repoUrl)
      return "done"
    },
    settleSprint: async (runId) => settle(runId),
    claimReconcile: async (id, seconds, now) => {
      const last = reconciledAt.get(id)
      if (last !== undefined && last >= now.getTime() - seconds * 1000) return false
      reconciledAt.set(id, now.getTime())
      return true
    },
    listUnpassedPrNumbers: async (runId) => activity.filter((a) => a.sprint_run_id === runId && a.kind === "merged_unpassed").map((a) => a.params.pr as number),
    listUnpassedMerges: async (runId) =>
      sorted(runId)
        .filter((t) => t.merged_head_sha !== null && t.merged_pr_number !== null)
        .map((t) => ({ ticket_run_id: t.id, pr: t.merged_pr_number as number, head_sha: t.merged_head_sha as string })),
    addActivity: async (a) => activityRow(a),
    recordBlock: async (b) => {
      // unique (ticket_run_id, head_sha, reason)
      if (!blocks.some((x) => x.ticket_run_id === b.ticket_run_id && x.head_sha === b.head_sha && x.reason === b.reason)) blocks.push(b)
    },
  }
  // The BEFORE UPDATE trigger of the database: every call that changed a ticket run moves its revision. The body of each store method is
  // synchronous, so the rows are compared right after the call starts, before anything else can run.
  const snapshot = () => new Map([...ticketRuns].map(([id, t]) => [id, JSON.stringify(t)]))
  for (const name of Object.keys(store) as (keyof TicketStore)[]) {
    const original = store[name] as (...args: unknown[]) => Promise<unknown>
    ;(store as Record<string, unknown>)[name] = (...args: unknown[]) => {
      const before = snapshot()
      touched.clear()
      const result = original(...args)
      for (const [id, t] of ticketRuns) if (touched.has(id) || before.get(id) !== JSON.stringify(t)) revisions.set(id, revisionOf(id) + 1)
      touched.clear()
      return result
    }
  }
  return { store, sprintRuns, ticketRuns, activity, blocks, revisionOf, byCode: (code: string, runId = "sr1") => sorted(runId).find((t) => t.code === code)! }
}

export type FakeGithubOptions = {
  /** Changed files per PR number. */
  files?: Record<number, string[]>
  /** RL-30: files with their status and diff per PR number (when given, they replace `files` of that PR). */
  pullFiles?: Record<number, PullFile[]>
}

/** GitHub stub: nothing leaves the process. Fill `pulls`, `runs`, `artifacts` per test. */
export function fakeGradeGithub(opts: FakeGithubOptions = {}) {
  const pulls = new Map<number, PullInfo>()
  const files = new Map<number, string[]>(Object.entries(opts.files ?? {}).map(([k, v]) => [Number(k), v]))
  const pullFiles = new Map<number, PullFile[]>(Object.entries(opts.pullFiles ?? {}).map(([k, v]) => [Number(k), v]))
  const runs = new Map<string, GradeRunInfo[]>() // by head sha
  const artifacts = new Map<number, Uint8Array | null | Error>() // by run id
  const branches = new Map<string, number>() // branch name -> commits ahead of main
  const branchShas = new Map<string, string>() // branch name -> head sha (default: a sha that belongs to the name)
  /** Authors of head commits by sha (default: a student, GitHub user 7). */
  const commitAuthors = new Map<string, { author: PullAuthor; committer: PullAuthor }>()
  const rate: { value: { remaining: number; limit: number } | null | Error } = { value: { remaining: 5000, limit: 5000 } }
  const fail = { pulls: false }
  const seen = new Map<number, { sig: string; at: number }>()
  let pullClock = BASE_TIME
  const stamped = (p: PullInfo): PullInfo => {
    if (p.updatedAt !== AUTO_TIME) return p
    const { updatedAt: _ignored, ...state } = p
    void _ignored
    const sig = JSON.stringify(state)
    const last = seen.get(p.number)
    if (!last || last.sig !== sig) seen.set(p.number, { sig, at: (pullClock += 1000) })
    return { ...p, updatedAt: new Date(seen.get(p.number)!.at).toISOString() }
  }
  const gh: GradeGithub = {
    listOpenPulls: vi.fn(async (_repo, limit) => {
      if (fail.pulls) throw new Error("boom")
      return [...pulls.values()].filter((p) => p.state === "open").slice(0, limit).map(stamped)
    }),
    listRecentPulls: vi.fn(async () => {
      if (fail.pulls) throw new Error("boom")
      return [...pulls.values()].sort((a, b) => b.number - a.number).map(stamped)
    }),
    listBranches: vi.fn(async () => {
      if (fail.pulls) throw new Error("boom")
      return [...branches.keys()].map((name) => ({ name, sha: branchShas.get(name) ?? `head-of-${name}` }))
    }),
    getBranchSha: vi.fn(async (_repo, branch) => (branches.has(branch) ? (branchShas.get(branch) ?? `head-of-${branch}`) : null)),
    getCommitAuthors: vi.fn(async (_repo, sha) => commitAuthors.get(sha) ?? { author: { id: 7, login: "student" }, committer: { id: 7, login: "student" } }),
    aheadBy: vi.fn(async (_repo, _base, head) => branches.get(head) ?? 0),
    rateLimit: vi.fn(async () => {
      if (rate.value instanceof Error) throw rate.value
      return rate.value
    }),
    getPull: vi.fn(async (_repo, n) => {
      if (fail.pulls) throw Object.assign(new Error("HTTP 502"), { status: 502 })
      const p = pulls.get(n)
      return p ? stamped(p) : null
    }),
    listPullFilePaths: vi.fn(async (_repo, n) => {
      const detailed = pullFiles.get(n)
      if (detailed) return { paths: detailed.flatMap((f) => (f.previousPath ? [f.path, f.previousPath] : [f.path])), files: detailed, truncated: false }
      const paths = files.get(n) ?? ["src/app.ts"]
      return { paths, files: paths.map((path): PullFile => ({ path, previousPath: null, status: "modified", changes: 1, patch: null })), truncated: false }
    }),
    listGradeRuns: vi.fn(async (_repo, sha) => runs.get(sha) ?? []),
    downloadGradeArtifact: vi.fn(async (_repo, runId) => {
      const a = artifacts.get(runId)
      if (a instanceof Error) throw a
      return a ?? null
    }),
  }
  return { gh, pulls, files, pullFiles, runs, artifacts, fail, branches, branchShas, commitAuthors, rate }
}

export function world(opts: { runs?: Partial<SprintRunCtx>[]; files?: Record<number, string[]>; pullFiles?: Record<number, PullFile[]>; scope?: Record<string, string[] | null>; outsideLimit?: Record<string, number>; clock?: { now: number; step?: number } } = {}) {
  const clock: { now: number; step?: number } = opts.clock ?? { now: Date.parse("2027-01-11T14:00:00Z") }
  // `clock.step` (ms): every reading of the clock moves it, like real time between two calls. RL-25: an observation of the same instant is stale,
  // so tests that record the same branch several times in one flow set a step.
  const nowFn = () => {
    const at = new Date(clock.now)
    clock.now += clock.step ?? 0
    return at
  }
  const mem = memoryTicketStore({ runs: opts.runs, now: nowFn, scope: opts.scope, outsideLimit: opts.outsideLimit })
  const g = fakeGradeGithub({ files: opts.files, pullFiles: opts.pullFiles })
  const deps: TicketDeps = { store: mem.store, gh: g.gh, now: nowFn }
  return { ...mem, ...g, deps, clock, start: () => ensureTicketRuns(deps, "sr1") }
}

export const openPull = (number: number, over: Partial<PullInfo> = {}): PullInfo => ({
  number, state: "open", merged: false, mergedAt: null, title: "Work", headRef: "slot-101-fix", headSha: HEAD, baseRef: "main", headRepoId: REPO_ID, baseRepoId: REPO_ID, createdAt: "2027-01-11T15:00:00Z", updatedAt: AUTO_TIME, ...over,
})
/** The report of the fixture, as written by the run (id, attempt). */
/** The report as the run `id` wrote it; `pr` is the PR that started the run (`pull_request` of the report, head = the head of the report). */
export const withRun = (report: Record<string, unknown>, id: number, attempt = 1, pr = 5, over: Record<string, unknown> = {}) => ({
  ...report,
  run: { id, attempt },
  pull_request: { number: pr, base_ref: "main", base_sha: "base0", head_sha: report.head_sha, ...over },
})
export const reportZip = (report: unknown, name = "grade-report.json") => zipSync({ [name]: strToU8(JSON.stringify(report)) })
export const fixture = (name: string) => JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/grade-report", name), "utf8")) as Record<string, unknown>
/** A fixture report adapted to the run under test. */
export const reportFor = (name: string, over: Record<string, unknown>) => ({ ...fixture(name), ...over })

export const repository = { id: REPO_ID, full_name: REPO }
export const pushPayload = (ref: string, extra: Record<string, unknown> = {}) => ({
  ref: `refs/heads/${ref}`, repository, deleted: false, commits: [{ id: "c1" }], head_commit: { timestamp: "2027-01-11T14:05:00Z" }, ...extra,
})
export const pullPayload = (number: number, headRef: string, sha = HEAD, title = "Work", extra: Record<string, unknown> = {}) => ({
  repository, pull_request: { number, title, head: { ref: headRef, sha, repo: { id: REPO_ID } }, base: { ref: "main" }, ...extra },
})
export const workflowPayload = (id: number, over: Record<string, unknown> = {}) => ({
  repository,
  workflow_run: {
    id, run_attempt: 1, event: "pull_request", head_repository: { id: REPO_ID }, path: ".github/workflows/grade.yml", conclusion: "failure", head_sha: HEAD, head_branch: "slot-102-free-slots",
    pull_requests: [], html_url: `https://github.com/${REPO}/actions/runs/${id}`, updated_at: "2027-01-11T14:33:00Z", ...over,
  },
})

/** Gives the ticket a counted, passing report for `headSha` (the state after a green grade run on the PR head). */
export function passReport(w: { byCode: (code: string) => TicketRun; ticketRuns: Map<string, TicketRun> }, code: string, headSha: string, runId = 900, pr?: number) {
  const t = w.ticketRuns.get(w.byCode(code).id)!
  t.tests_result = {
    version: 1, status: "passed", error_kind: null, block_reason: null, passed: 3, total: 3, head_sha: headSha, pr_number: pr ?? t.pr_number ?? t.merged_pr_number ?? 0, ticket: code,
    run: { id: runId, attempt: 1, url: null, completed_at: "2027-01-12T09:00:00Z" }, criteria: [],
  }
  t.last_run_id = runId
  t.last_run_attempt = 1
}

/** A finished, green grade run of `sha` for `ticket` at GitHub (run + artifact), as the reconcile or a late workflow_run sees it. */
export function greenRun(
  w: { runs: Map<string, GradeRunInfo[]>; artifacts: Map<number, Uint8Array | null | Error>; byCode: (code: string) => TicketRun; pulls?: Map<number, PullInfo> },
  ticket: string,
  sha: string,
  runId: number,
  pr?: number,
) {
  const t = w.byCode(ticket)
  const base = fixture("passed.json")
  const criteria = (base.criteria as Record<string, unknown>[]).map((c) => ({ ...c, id: String(c.id).replace("SLOT-101", ticket), suite: c.suite === "SLOT-101" ? ticket : c.suite }))
  const report = withRun({ ...base, ticket, head_sha: sha, tested_sha: sha, suites: ["scaffold", ticket], criteria }, runId, 1, pr ?? t.pr_number ?? t.merged_pr_number ?? 0)
  w.runs.set(sha, [{ id: runId, attempt: 1, event: "pull_request", headSha: sha, headRepoId: REPO_ID, headBranch: w.pulls?.get(pr ?? t.pr_number ?? t.merged_pr_number ?? 0)?.headRef ?? "slot-101-fix", path: ".github/workflows/grade.yml", conclusion: "success", status: "completed", url: `https://github.com/${REPO}/actions/runs/${runId}`, completedAt: "2027-01-12T09:30:00Z" }])
  w.artifacts.set(runId, reportZip(report))
}

const mirrored = new WeakSet<PullInfo>()

type Obj = Record<string, unknown>
const asObj = (v: unknown): Obj => (typeof v === "object" && v !== null ? (v as Obj) : {})

/** Delivers an event as is: GitHub (`w.pulls`) answers only with what the test put there; a PR that is not there is a 404. */
export const ev = (w: { deps: TicketDeps }, event: string, action: string | null, payload: Record<string, unknown>) => handleTicketEvent(w.deps, event, action, payload)

/**
 * For tests written before the loop read the PR from GitHub: delivers an event after the stub GitHub took over the state the payload
 * describes (an in-order delivery). The loop reads the PR from GitHub (the webhook is only a signal), so for a pull_request
 * the stub GitHub first takes over the state the payload describes (an in-order delivery: what the event says is what GitHub has).
 * A PR that the test put into `w.pulls` itself is left alone: such a test drives the "current" GitHub state explicitly.
 */
export async function evMirrored(w: { deps: TicketDeps; pulls: Map<number, PullInfo> }, event: string, action: string | null, payload: Record<string, unknown>) {
  const pr = asObj(payload.pull_request)
  const number = pr.number
  if (event === "pull_request" && typeof number === "number") {
    const existing = w.pulls.get(number)
    if (!existing || mirrored.has(existing)) {
      const head = asObj(pr.head)
      const merged = pr.merged === true
      const info: PullInfo = {
        number,
        state: action === "closed" ? "closed" : "open",
        merged,
        mergedAt: typeof pr.merged_at === "string" ? pr.merged_at : null,
        title: typeof pr.title === "string" ? pr.title : "",
        headRef: String(head.ref ?? ""),
        headSha: String(head.sha ?? ""),
        baseRef: String(asObj(pr.base).ref ?? ""),
        headRepoId: typeof asObj(head.repo).id === "number" ? (asObj(head.repo).id as number) : null,
        baseRepoId: typeof asObj(asObj(pr.base).repo).id === "number" ? (asObj(asObj(pr.base).repo).id as number) : REPO_ID,
        createdAt: "2027-01-11T15:00:00Z",
        updatedAt: typeof pr.updated_at === "string" ? pr.updated_at : AUTO_TIME,
      }
      mirrored.add(info)
      w.pulls.set(number, info)
    }
  }
  return ev(w, event, action, payload)
}
