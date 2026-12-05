import { vi } from "vitest"
import type { Case } from "./isolation-harness"
import type { Row } from "./fake-supabase"
import { registerTicketRpcs } from "./ticket-rpc-models"
import { fakeGradeGithub, fixture, openPull, reportZip, withRun } from "./ticket-world"
import { HEAD, type Side, type World } from "./two-users-world"
import { createSupabaseTicketStore } from "@/lib/tickets/supabase-store"
import type { TicketDeps } from "@/lib/tickets/deps"
import type { GradeGithub, PullInfo, RepoRef } from "@/lib/tickets/github"
import { handleTicketEvent } from "@/lib/tickets/handle-event"
import type { TicketStore } from "@/lib/tickets/store"

/**
 * RL-51: the webhook and the reconcile on the REAL store (lib/tickets/supabase-store.ts) over the fake database with two students.
 * A and B have the same ticket codes, PR numbers, branch names, head commits and the same state (a-older / b-older changes only the dates);
 * only the repositories differ (`org/slotly-alpha` id 101, `org/slotly-bravo` id 102). The SQL functions are the minimal models of
 * tests/stubs/ticket-rpc-models.ts (they prove nothing about SQL). GitHub is a stub with one state per repository; every call is logged with the
 * repository it was made for, and the log is part of the result of a case (the harness fails when the other user's repository shows up in it).
 */
export const SHA_NEW = "3".repeat(40)
export const NOW = new Date("2027-01-12T12:00:00.000Z")
const REPO_IDS: Record<Side, number> = { a: 101, b: 102 }

export const repoOf = (side: Side) => ({ id: REPO_IDS[side], full_name: `org/slotly-${side === "a" ? "alpha" : "bravo"}` })
export const idsOf = (w: World, side: Side) => (side === "a" ? w.A : w.B)

export const ticketRow = (w: World, side: Side, i: number): Row => {
  const id = idsOf(w, side).tr[i]
  const row = w.fake.tables.ticket_runs.find((r) => r.id === id)
  if (!row) throw new Error(`no ticket run ${i} of ${side}`)
  return row
}
/** The same change for both students (so that the two states stay identical and only the owner column tells the rows apart). */
export const patchBoth = (w: World, i: number, patch: Row): void => {
  for (const side of ["a", "b"] as const) Object.assign(ticketRow(w, side, i), patch)
}
/** Ticket 2 (SLOT-102) without a PR, in progress, branch `slot-102-fix` known: the state before a PR is opened. */
export const NO_PR: Row = { status: "in_progress", pr_number: null, head_sha: null, pr_branch: null, branch: "slot-102-fix", merged_pr_number: null, merged_head_sha: null }
/** Feed rows of the acting user by kind; `key` (the dedupe key) tells a row the event wrote from the rows of the same kind that the world already has. */
export const feed = (w: World, side: Side, kind: string, key?: string): Row[] => w.fake.tables.activity.filter((a) => a.user_id === idsOf(w, side).user && a.kind === kind && (key === undefined || a.dedupe_key === key))

export const passedResult = (sha: string, pr: number): Row => ({ version: 1, status: "passed", error_kind: null, block_reason: null, passed: 2, total: 2, head_sha: sha, ticket: "SLOT-102", pr_number: pr, run: { id: 900, attempt: 1, url: null, completed_at: "2027-01-12T09:00:00.000Z" }, criteria: [] })

export type Repo = ReturnType<typeof fakeGradeGithub> & { side: Side; id: number; full: string }
export type Hub = { gh: GradeGithub; repos: Record<Side, Repo>; calls: string[] }

/** One stub GitHub per repository; the calls are logged by repository name. */
export function makeHub(seed: (g: Repo, w: World, side: Side) => void, w: World): Hub {
  const repos = Object.fromEntries((["a", "b"] as const).map((side) => [side, { ...fakeGradeGithub(), side, id: REPO_IDS[side], full: repoOf(side).full_name }])) as Record<Side, Repo>
  for (const side of ["a", "b"] as const) seed(repos[side], w, side)
  const calls: string[] = []
  const pick = (repo: RepoRef) => {
    const full = `${repo.owner}/${repo.name}`
    calls.push(full)
    const found = Object.values(repos).find((r) => r.full === full)
    if (!found) throw new Error(`GitHub stub: unknown repository ${full}`)
    return found.gh
  }
  const gh: GradeGithub = {
    listOpenPulls: (repo, limit) => pick(repo).listOpenPulls(repo, limit),
    listRecentPulls: (repo, pages) => pick(repo).listRecentPulls(repo, pages),
    listBranches: (repo, pages) => pick(repo).listBranches(repo, pages),
    getBranchSha: (repo, branch) => pick(repo).getBranchSha(repo, branch),
    getCommitAuthors: (repo, sha) => pick(repo).getCommitAuthors(repo, sha),
    aheadBy: (repo, base, head) => pick(repo).aheadBy(repo, base, head),
    rateLimit: () => repos.a.gh.rateLimit(),
    getPull: (repo, n) => pick(repo).getPull(repo, n),
    listPullFilePaths: (repo, n) => pick(repo).listPullFilePaths(repo, n),
    listGradeRuns: (repo, sha) => pick(repo).listGradeRuns(repo, sha),
    downloadGradeArtifact: (repo, runId, max) => pick(repo).downloadGradeArtifact(repo, runId, max),
  }
  return { gh, repos, calls }
}

/**
 * A store that hands the id of the OTHER user's row to the database wherever the acting user's id (a ticket run, a sprint run) is the first
 * argument: the mistake that a refactoring could make. Used only to show that the cases can fail.
 */
export function misrouted(store: TicketStore, swap: Map<string, string>): TicketStore {
  const out: Record<string, unknown> = {}
  for (const [name, fn] of Object.entries(store)) {
    out[name] = (...args: unknown[]) => (fn as (...a: unknown[]) => unknown)(...(typeof args[0] === "string" && swap.has(args[0]) ? [swap.get(args[0]), ...args.slice(1)] : args))
  }
  return out as TicketStore
}
export const swapOf = (w: World, side: Side): Map<string, string> => {
  const mine = idsOf(w, side)
  const other = idsOf(w, side === "a" ? "b" : "a")
  return new Map([[mine.run ?? "", other.run ?? ""], ...mine.tr.map((id, i): [string, string] => [id, other.tr[i]])])
}

/** Kai's deps for the tests of events by our App: only the bot user is read (id 99); the GitHub writes of Kai's PR are never reached. */
export const KAI = { github: {} as never, loadFiles: async () => [], bot: async () => ({ id: 99, slug: "reactant-app" }) }
export function ticketDeps(db: unknown, hub: Hub, store?: (real: TicketStore) => TicketStore, kai?: boolean): TicketDeps {
  const real = createSupabaseTicketStore(db as never)
  return { store: store ? store(real) : real, gh: hub.gh, now: () => NOW, ...(kai ? { kai: KAI } : {}) }
}

/** What the harness result carries: the repositories GitHub was asked about. The other user's repository there is a violation. */
export const githubOf = (hub: Hub) => ({ github: [...new Set(hub.calls)] })

const repository = (side: Side) => ({ id: repoOf(side).id, full_name: repoOf(side).full_name })
export const pushEvent = (side: Side, ref: string, extra: Row = {}): Row => ({ ref: `refs/heads/${ref}`, repository: repository(side), deleted: false, commits: [{ id: "c1" }], after: SHA_NEW, sender: { id: 7, login: "student" }, ...extra })
export const pullEvent = (side: Side, number: number, extra: Row = {}): Row => ({ repository: repository(side), pull_request: { number, title: "ignored: only the number is taken from the payload", ...extra } })
export const workflowEvent = (side: Side, id: number, sha: string, branch: string, extra: Row = {}): Row => ({
  repository: repository(side),
  workflow_run: { id, run_attempt: 1, event: "pull_request", head_repository: { id: repoOf(side).id }, path: ".github/workflows/grade.yml", conclusion: "success", head_sha: sha, head_branch: branch, html_url: `https://example.org/${repoOf(side).full_name}/runs/${id}`, updated_at: "2027-01-12T10:00:00Z", ...extra },
})
export const pullOf = (side: Side, number: number, over: Partial<PullInfo> = {}): PullInfo =>
  openPull(number, { headRef: "slot-102-fix", headSha: SHA_NEW, headRepoId: REPO_IDS[side], baseRepoId: REPO_IDS[side], ...over })

/** A passing report of `ticket` for PR `pr` at `sha`, as grade.yml wrote it for run `runId`. */
export function reportOf(ticket: string, sha: string, runId: number, pr: number, over: Row = {}): Uint8Array {
  const base = fixture("passed.json")
  const criteria = (base.criteria as Row[]).map((c) => ({ ...c, id: String(c.id).replace("SLOT-101", ticket), suite: c.suite === "SLOT-101" ? ticket : c.suite }))
  return reportZip({ ...withRun({ ...base, ticket, head_sha: sha, tested_sha: sha, suites: ["scaffold", ticket], criteria }, runId, 1, pr), ...over })
}

export type WebhookSpec = {
  name: string
  world?: Case["world"]
  /** Changes of the rows (both students get the same). */
  prep?: (w: World) => void
  /** GitHub state of ONE repository (called for both repositories with the same content). */
  seed?: (g: Repo, w: World, side: Side) => void
  event: string
  action: string | null
  payload: (side: Side) => Row
  /** The table whose rows of the acting user must change; none = the event must change nothing at all (`refuses`). */
  writes?: string
  check?: Case["check"]
  noCanary?: string
  /** Deliver with Kai's deps (the bot user of our App is GitHub user 99). */
  kai?: boolean
}

export const NO_USER_FILTER = "the run is found by the repository id of the signed event and every write goes to a row by its id: there is no user filter for the canary to switch off; the proof is the snapshot of the other user's rows, the journal and the ids given to the rpc models (mis-wired store: tests below)"

/** A case of the harness: the event is delivered as the acting user's repository sends it, to the real store, with GitHub and the SQL functions as stubs. */
export function webhookCase(spec: WebhookSpec, wire?: (w: World, side: Side) => ((real: TicketStore) => TicketStore) | undefined): Case {
  return {
    name: spec.name,
    world: spec.world,
    prep: (w) => {
      registerTicketRpcs(w)
      spec.prep?.(w)
    },
    run: async (db, _user, w, side) => {
      const hub = makeHub(spec.seed ?? (() => undefined), w)
      const deps = ticketDeps(db, hub, wire?.(w, side), spec.kai)
      await handleTicketEvent(deps, spec.event, spec.action, spec.payload(side))
      return githubOf(hub)
    },
    writes: spec.writes,
    refuses: spec.writes === undefined ? true : undefined,
    noCanary: spec.noCanary ?? NO_USER_FILTER,
    check: spec.check,
  }
}

/** Silences the log lines of the code under test (it logs event names and numbers only). */
export const quiet = (): void => {
  vi.spyOn(console, "info").mockImplementation(() => undefined)
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  vi.spyOn(console, "warn").mockImplementation(() => undefined)
}
export { HEAD }
