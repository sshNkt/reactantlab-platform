import { FakeSupabase, ownerOf, USER_TABLES, type Row, type Tables } from "./fake-supabase"

/**
 * RL-39: two students in the same tables. A and B share every NATURAL key (same sprint, same tickets and codes, same PR number, head
 * commit, diff hash, dedupe key, creation time), so only the owner column tells the rows apart; the counts differ (A has more
 * questions, red runs, blocks, notes), so a leaked row changes a counter. Markers (`Alpha...`, `Bravo...`) are letters and digits only;
 * every id of A starts with `aaaaaaaa-`, every id of B with `bbbbbbbb-`.
 *
 * States of a student: `active` (sprint 1 open: one ticket done, one in review, one locked), `finished` (sprint 1 completed, all done,
 * retro form answered), `none` (a profile and nothing else: "B without a run").
 * Order: `a-older` (A's sprint run is older: an unfiltered `order by created_at limit 1` returns A's) or `b-older`.
 */
export type State = "active" | "finished" | "none"
export type Side = "a" | "b"

/** Ids that are the same for everybody (content tables). */
export const C = {
  project: "cccccccc-0000-4000-8000-000000000001",
  sprint1: "cccccccc-0000-4000-8000-000000000011",
  sprint2: "cccccccc-0000-4000-8000-000000000012",
  tickets: ["cccccccc-0000-4000-8000-000000000101", "cccccccc-0000-4000-8000-000000000102", "cccccccc-0000-4000-8000-000000000103"],
  codes: ["SLOT-101", "SLOT-102", "SLOT-103"],
  personas: { ana: "cccccccc-0000-4000-8000-000000000201", kai: "cccccccc-0000-4000-8000-000000000202", noor: "cccccccc-0000-4000-8000-000000000203" },
} as const
export const HEAD = ["1".repeat(40), "2".repeat(40)]
export const DIFF_HASH = "diffhash0001"
export const SAME_TIME = "2027-01-12T10:00:00.000Z"
export const OLDER = "2027-01-11T09:00:00.000Z"
export const NEWER = "2027-01-12T09:00:00.000Z"

/** Deterministic uuid-shaped id: side, kind of row, number. */
export const uuid = (side: Side, kind: number, n: number): string => `${side.repeat(8)}-0000-4000-8000-${kind.toString(16).padStart(4, "0")}${n.toString(16).padStart(8, "0")}`
const K = { user: 1, run: 2, tr: 3, review: 4, standup: 5, chat: 6, memory: 7, activity: 8, block: 9, retro: 10, call: 11 }

export type Ids = {
  side: Side
  user: string
  marker: string
  login: string
  run: string | null
  tr: string[]
  review: string | null
  notes: { live: string[]; deleted: string[] }
  state: State
}

export type World = {
  fake: FakeSupabase
  A: Ids
  B: Ids
  /** Everything that must never show up in a result for B (or for A): the marker and the id prefix of the other side. */
  markersOf(side: Side): string[]
  /** Rows of the student tables owned by this side. */
  rowsOf(side: Side, tables?: Tables): Tables
  /** Calls of the rpc handlers: the fake proves nothing about SQL, but the arguments (the user id) are checked. */
  rpcCalls: { name: string; args: Record<string, unknown> }[]
}

const tests = (head: string, status: "passed" | "failed", marker: string): Row => ({
  version: 1, status, error_kind: null, block_reason: null, passed: status === "passed" ? 2 : 1, total: 2, head_sha: head, ticket: "SLOT", pr_number: 7,
  run: { id: 900, attempt: 1, url: `https://example.org/run/${marker}`, completed_at: SAME_TIME },
  criteria: [{ id: "AC1", suite: "ticket", kind: "api", title: `${marker}Title`, status: status === "passed" ? "passed" : "failed", expected: `${marker}Expected`, got: `${marker}Got` }],
})

function addStudent(t: Tables, side: Side, state: State, createdAt: string): Ids {
  const tag = side === "a" ? "Alpha" : "Bravo"
  const user = uuid(side, K.user, 1)
  const ids: Ids = { side, user, marker: tag, login: `${tag.toLowerCase()}login`, run: null, tr: [], review: null, notes: { live: [], deleted: [] }, state }
  const questions = side === "a" ? 4 : 1
  const redRuns = side === "a" ? 3 : 1
  t.users.push({ id: user, github_id: side === "a" ? 1001 : 1002, github_login: ids.login, email: `${tag.toLowerCase()}@example.org`, avatar_url: null, access_status: "active", deletion_started_at: null, created_at: createdAt, updated_at: createdAt })
  if (state === "none") return ids
  const finished = state === "finished"
  const run = uuid(side, K.run, 1)
  ids.run = run
  t.sprint_runs.push({
    id: run, user_id: user, sprint_id: C.sprint1, repo: `org/slotly-${tag.toLowerCase()}`, repo_id: side === "a" ? 101 : 102, invite_status: "accepted", invited_at: createdAt,
    invite_checked_at: createdAt, current_day: finished ? 3 : 2, completed_at: finished ? NEWER : null, reconciled_at: null, created_at: createdAt,
  })
  const statuses = finished ? ["done", "done", "done"] : ["done", "in_review", "locked"]
  C.tickets.forEach((ticket, i) => {
    const tr = uuid(side, K.tr, i + 1)
    ids.tr.push(tr)
    const status = statuses[i]
    const live = status !== "locked"
    t.ticket_runs.push({
      id: tr, user_id: user, sprint_run_id: run, ticket_id: ticket, status, pr_number: live ? 7 + i : null, head_sha: live ? HEAD[i === 0 ? 0 : 1] : null, pr_branch: null,
      merged_head_sha: status === "done" ? HEAD[0] : null, merged_pr_number: status === "done" ? 7 : null, branch: live ? `slot-10${i + 1}` : null, read_at: live ? createdAt : null,
      branch_pushed_at: live ? createdAt : null, pushed_at: live ? createdAt : null, branch_obs: {}, attempts: 1, last_run_id: null, last_run_attempt: null,
      no_report_run_id: null, no_report_run_attempt: null, started_at: createdAt, merged_at: status === "done" ? createdAt : null, created_at: createdAt,
      tests_result: live ? tests(HEAD[i === 0 ? 0 : 1], status === "done" ? "passed" : "failed", tag) : null, review_result: null,
    })
    t.standups.push({ id: uuid(side, K.standup, i + 1), user_id: user, ticket_run_id: tr, lines: [{ persona: "ana", text: `${tag}Standup${i}` }], read_at: null, created_at: createdAt })
  })
  // reviews: the same head commit and diff hash on both sides, different texts
  ids.review = uuid(side, K.review, 1)
  t.reviews.push({
    id: ids.review, user_id: user, ticket_run_id: ids.tr[0], head_sha: HEAD[0], grade_run_id: 900, grade_run_attempt: 1, status: "done", ai_outcome: "ok", diff_hash: DIFF_HASH, reused_from: null,
    comment: `${tag}ReviewComment`, rubric_scores: { summary: `${tag}Rubric` }, verdict: "approve", block_reason: null, github_review_id: 5, close_reason: null, ai_call_id: null,
    attempts: 0, lease_until: null, lease_token: null, updated_at: SAME_TIME, created_at: SAME_TIME,
  })
  t.reviews.push({
    id: uuid(side, K.review, 2), user_id: user, ticket_run_id: ids.tr[1], head_sha: HEAD[1], grade_run_id: 900, grade_run_attempt: 1, status: "pending", ai_outcome: null, diff_hash: DIFF_HASH,
    reused_from: null, comment: null, rubric_scores: {}, verdict: "changes_requested", block_reason: "tests_failed", github_review_id: null, close_reason: null, ai_call_id: null,
    attempts: 0, lease_until: null, lease_token: null, updated_at: SAME_TIME, created_at: SAME_TIME,
  })
  for (let i = 0; i < questions; i++) {
    t.chat_messages.push({ id: uuid(side, K.chat, i * 2 + 1), user_id: user, ticket_run_id: ids.tr[1], role: "user", content: `${tag}Question${i}`, dedupe_key: null, created_at: `2027-01-12T10:00:0${i}.000Z` })
    t.chat_messages.push({ id: uuid(side, K.chat, i * 2 + 2), user_id: user, ticket_run_id: ids.tr[1], role: "kai", content: `${tag}Answer${i}`, dedupe_key: null, created_at: `2027-01-12T10:00:0${i}.500Z` })
    t.ai_calls.push({ id: uuid(side, K.call, i + 1), user_id: user, sprint_run_id: run, ticket_run_id: ids.tr[1], purpose: "chat", status: "ok", created_at: SAME_TIME })
  }
  t.chat_messages.push({ id: uuid(side, K.chat, 99), user_id: user, ticket_run_id: ids.tr[1], role: "kai", content: `${tag}KaiNote`, dedupe_key: "kai-note-1", created_at: SAME_TIME })
  t.ai_calls.push({ id: uuid(side, K.call, 99), user_id: user, sprint_run_id: run, ticket_run_id: ids.tr[1], purpose: "chat", status: "reserved", created_at: "2020-01-01T00:00:00.000Z" })  // a stale reservation: it does not block a new message
  const kinds = ["tests_result", "tests_blocked", "pr_opened", "merged", "merged_unpassed", "sprint_started"]
  kinds.forEach((kind, i) => {
    t.activity.push({
      id: uuid(side, K.activity, i + 1), user_id: user, sprint_run_id: run, ticket_run_id: ids.tr[1], kind, memory_id: null, url: null, dedupe_key: `k${i}`, created_at: SAME_TIME,
      params: kind === "tests_result" ? { passed: 1, total: 2, status: "failed", pr: 8, note: `${tag}Param` } : { pr: 8, note: `${tag}Param` },
    })
  })
  for (let i = 0; i < redRuns - 1; i++) {
    t.activity.push({ id: uuid(side, K.activity, 50 + i), user_id: user, sprint_run_id: run, ticket_run_id: ids.tr[1], kind: "tests_result", memory_id: null, url: null, dedupe_key: null, created_at: SAME_TIME, params: { passed: 0, total: 2, status: "failed" } })
  }
  const live = side === "a" ? 2 : 1
  for (let i = 0; i < live; i++) {
    const id = uuid(side, K.memory, i + 1)
    ids.notes.live.push(id)
    t.memories.push({ id, user_id: user, persona_id: C.personas.kai, kind: "work_on", topic: `topic${i}`, note: `${tag}Note${i}`, source: "chat:x", ticket_run_id: ids.tr[1], updated_at: SAME_TIME, deleted_at: null, created_at: SAME_TIME })
    t.activity.push({ id: uuid(side, K.activity, 70 + i), user_id: user, sprint_run_id: run, ticket_run_id: null, kind: "memory_noted", memory_id: id, url: null, dedupe_key: `memory_noted:${id}`, created_at: SAME_TIME, params: { persona: "kai" } })
  }
  const dead = uuid(side, K.memory, 20)
  ids.notes.deleted.push(dead)
  t.memories.push({ id: dead, user_id: user, persona_id: C.personas.ana, kind: "strength", topic: "gone", note: `${tag}DeletedNote`, source: "review:x", ticket_run_id: null, updated_at: SAME_TIME, deleted_at: SAME_TIME, created_at: SAME_TIME })
  t.activity.push({ id: uuid(side, K.activity, 80), user_id: user, sprint_run_id: run, ticket_run_id: null, kind: "memory_noted", memory_id: dead, url: null, dedupe_key: `memory_noted:${dead}`, created_at: SAME_TIME, params: { persona: "ana" } })
  const blocks = side === "a" ? ["secret_in_code", "tests_or_ci_modified"] : ["secret_in_code"]
  blocks.forEach((reason, i) => t.ticket_blocks.push({ id: uuid(side, K.block, i + 1), user_id: user, ticket_run_id: ids.tr[1], head_sha: HEAD[1], pr_number: 8, reason, paths: [`${tag.toLowerCase()}/path`], created_at: SAME_TIME }))
  if (finished) t.retro_feedback.push({ id: uuid(side, K.retro, 1), user_id: user, sprint_run_id: run, useful: `${tag}Useful`, stuck: null, ai_share: "25-50", learned: null, skipped: false, created_at: SAME_TIME })
  return ids
}

export function buildWorld(opts: { a?: State; b?: State; order?: "a-older" | "b-older" } = {}): World {
  const { a = "active", b = "active", order = "a-older" } = opts
  const t: Tables = {}
  for (const name of [...USER_TABLES, "tickets", "sprints", "projects", "personas"]) t[name] = []
  t.projects.push({ id: C.project, name: "Slotly", ticket_prefix: "SLOT", template_repo: "slotly-template", stack: "x" })
  t.sprints.push({ id: C.sprint1, project_id: C.project, position: 1, title: "Sprint one", goal: "Goal one" }, { id: C.sprint2, project_id: C.project, position: 2, title: "Sprint two", goal: "Goal two" })
  C.tickets.forEach((id, i) =>
    t.tickets.push({
      id, sprint_id: C.sprint1, code: C.codes[i], position: i + 1, title: `Ticket ${i + 1}`, type: "bugfix", description: `Description ${i + 1}`, branch_name: `slot-10${i + 1}`, ai_tip: null,
      acceptance_criteria: [{ id: "AC1", text: "First criterion" }], scope_paths: null, outside_limit: 3, standup_skeleton: {}, review_notes: "InternalReviewerNotes",
    }),
  )
  t.personas.push(
    { id: C.personas.ana, name: "Ana", role: "Tech Lead", voice: "Ana voice" },
    { id: C.personas.kai, name: "Kai", role: "Engineer", voice: "Kai voice" },
    { id: C.personas.noor, name: "Noor", role: "PM", voice: "Noor voice" },
  )
  const A = addStudent(t, "a", a, order === "a-older" ? OLDER : NEWER)
  const B = addStudent(t, "b", b, order === "a-older" ? NEWER : OLDER)
  const rpcCalls: World["rpcCalls"] = []
  const record = (name: string, result: (args: Record<string, unknown>) => unknown) => (args: Record<string, unknown>) => (rpcCalls.push({ name, args }), result(args))
  // The rpc handlers answer what the SQL functions answer in the cases the tests need; WHAT they write is proved only by the SQL smoke tests.
  const fake = new FakeSupabase(t, {
    upsert_memory: record("upsert_memory", () => "inserted"),
    users_claim_deletion: record("users_claim_deletion", () => "2027-01-13T00:00:00.000Z"),
    users_release_deletion: record("users_release_deletion", () => null),
    start_next_sprint: record("start_next_sprint", (args) => ({ ok: true, created: false, sprint_run_id: t.sprint_runs.find((r) => r.user_id === args.p_user_id)?.id ?? "none" })),
  })
  const world: World = {
    fake, A, B, rpcCalls,
    markersOf: (side) => (side === "a" ? ["Alpha", "aaaaaaaa-", "alphalogin", "org/slotly-alpha"] : ["Bravo", "bbbbbbbb-", "bravologin", "org/slotly-bravo"]),
    rowsOf: (side, from = fake.tables) => {
      const out: Tables = {}
      const owner = side === "a" ? A.user : B.user
      for (const name of USER_TABLES) out[name] = structuredClone((from[name] ?? []).filter((r) => ownerOf(name, r) === owner))
      return out
    },
  }
  return world
}
