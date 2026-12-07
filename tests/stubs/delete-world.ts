import { fakeGithub, repoOf, type FakeRepo } from "./account-world"
import type { Case } from "./isolation-harness"
import { ownerOf, USER_TABLES, type Row } from "./fake-supabase"
import type { Side, World } from "./two-users-world"
import type { DeleteDeps } from "@/lib/account/delete-account"
import { createSupabaseDeletionStore } from "@/lib/account/store"

/**
 * RL-51, scenario 2: `deleteAccount` (lib/account/delete-account.ts) on the REAL deletion store (lib/account/store.ts) over the fake database with two
 * students, and a GitHub stub (tests/stubs/account-world.ts) that holds both repositories. Each repository lists the invitations and collaborators of
 * BOTH students (a hostile state: the other student's access in this repository must stay), and `github_events` holds deliveries of both repositories
 * and of a third one that nobody owns.
 *
 * MODELS, NOT PROOFS: `auth.admin.deleteUser` is the cascade `on delete cascade` of `public.users` (every row whose owner column is the user goes);
 * the rpc `users_claim_deletion` / `users_release_deletion` are the answers of tests/stubs/two-users-world.ts; `github_events_redact_orphans` blanks
 * the events of repository ids without a run. That the cascade really reaches every table, and what the SQL function blanks, is proved by the SQL
 * smoke tests and RL-52, not here (the cascade of `beta_access.used_by`, `on delete cascade`, RL-18, is proved on the SQL side too). What is proved here: which user id and which repository ids, logins and invitation ids the application code
 * hands to the database and to GitHub.
 */
export const ORG = "org"
const GITHUB_ID: Record<Side, number> = { a: 1001, b: 1002 }
const LOGIN: Record<Side, string> = { a: "alphalogin", b: "bravologin" }
export const REPO_ID: Record<Side, number> = { a: 101, b: 102 }
const NAME: Record<Side, string> = { a: "slotly-alpha", b: "slotly-bravo" }
export const TEMPLATE_NAME = "slotly-template"
export const OLD_MARK = "2026-01-01T00:00:00.000Z"

export type DeleteCtx = { gh: ReturnType<typeof fakeGithub>; repos: FakeRepo[]; events: Row[]; failOn: { route: string; repo: string; times: number } | null }
const contexts = new WeakMap<World, DeleteCtx>()
export const ctxOf = (w: World): DeleteCtx => {
  const ctx = contexts.get(w)
  if (!ctx) throw new Error("delete world was not prepared")
  return ctx
}

/** Both students with an invitation and a collaborator entry of EACH student in EACH repository. */
const repoFor = (side: Side, id: number): FakeRepo =>
  repoOf(NAME[side], id, {
    owner: ORG,
    invitations: [{ id: side === "a" ? 11 : 21, userId: GITHUB_ID[side] }, { id: side === "a" ? 12 : 22, userId: GITHUB_ID[side === "a" ? "b" : "a"] }],
    collaborators: [{ id: GITHUB_ID[side], login: LOGIN[side] }, { id: GITHUB_ID[side === "a" ? "b" : "a"], login: LOGIN[side === "a" ? "b" : "a"] }],
  })

/** The marks the deletion reads on `users` (the world leaves them out), the events and the GitHub stub; the cascade model is in `deleteDb`. */
export function prepareDeleteWorld(w: World, over: { marked?: Side[] } = {}): void {
  for (const u of w.fake.tables.users) Object.assign(u, { deletion_needs_owner_at: null, deletion_claimed_at: null })
  for (const side of over.marked ?? []) {
    const row = w.fake.tables.users.find((u) => u.id === (side === "a" ? w.A.user : w.B.user))
    if (row) row.deletion_started_at = OLD_MARK
  }
  const events = [REPO_ID.a, REPO_ID.b, 500].flatMap((repoId) => [1, 2].map((n): Row => ({ id: `event-${repoId}-${n}`, repo_id: repoId, repo: `org/repo-${repoId}`, payload: { sender: `login-${repoId}`, n } })))
  w.fake.tables.github_events = events
  const repos = [repoFor("a", REPO_ID.a), repoFor("b", REPO_ID.b), repoOf(TEMPLATE_NAME, 5, { owner: ORG, template: null })]
  const ctx: DeleteCtx = { gh: undefined as never, repos, events, failOn: null }
  ctx.gh = fakeGithub(repos, {
    failOn: (route, p) => {
      const f = ctx.failOn
      if (!f || f.times <= 0 || route !== f.route || p.repo !== f.repo) return null
      f.times -= 1
      return Object.assign(new Error("boom"), { status: 500 })
    },
  })
  contexts.set(w, ctx)
  w.fake.onRpc("github_events_redact_orphans", () => {
    const live = new Set(w.fake.tables.sprint_runs.map((r) => r.repo_id))
    const orphans = events.filter((e) => !live.has(e.repo_id) && e.repo !== null)
    for (const e of orphans) Object.assign(e, { payload: {}, repo: null })
    return orphans.length
  })
  // The sweep step that empties old payloads (RL-41): nothing to blank in this world.
  w.fake.onRpc("github_events_redact_expired", () => 0)
}

/** The admin client with the model of `auth.admin.deleteUser` (the cascade): everything owned by the user goes; an unknown user is a 404. */
export function deleteDb(w: World, authGone = false) {
  return {
    ...w.fake.client,
    auth: {
      admin: {
        deleteUser: async (id: string) => {
          // `authGone`: the auth user was deleted before (by hand, by an earlier pass that died): 404, and only `public.users` is left to delete by the code.
          if (authGone || !w.fake.tables.users.some((u) => u.id === id)) return { error: Object.assign(new Error("User not found"), { status: 404, code: "user_not_found" }) }
          for (const table of USER_TABLES) w.fake.tables[table] = (w.fake.tables[table] ?? []).filter((r) => ownerOf(table, r) !== id)
          return { error: null }
        },
      },
    },
  }
}

export function deleteDeps(w: World, over: Partial<DeleteDeps> = {}, authGone = false) {
  const db = deleteDb(w, authGone)
  const store = createSupabaseDeletionStore(db as never)
  const deps: DeleteDeps = { store, getGh: async () => ctxOf(w).gh.gh as never, org: ORG, now: () => new Date("2027-01-13T12:00:00.000Z"), ...over }
  return { db, store, deps }
}

export const loginOf = (side: Side): string => LOGIN[side]
export const repoName = (side: Side): string => NAME[side]
export const githubIdOf = (side: Side): number => GITHUB_ID[side]

/** The GitHub calls the code made: [route, parameters], reads and writes. */
export function githubCalls(w: World): { route: string; p: Record<string, unknown> }[] {
  const { gh } = ctxOf(w).gh
  return [...gh.request.mock.calls, ...gh.paginate.mock.calls].map(([route, p]) => ({ route: String(route), p: p as Record<string, unknown> }))
}

/** Violations of the GitHub side of a deletion of `side`: only that student's repository (and the template, read only), only that student's access. */
export function githubViolations(w: World, side: Side): string[] {
  const out: string[] = []
  const other: Side = side === "a" ? "b" : "a"
  for (const { route, p } of githubCalls(w)) {
    const write = route.startsWith("PATCH") || route.startsWith("DELETE")
    if (p.repo === NAME[other]) out.push(`GitHub call ${route} for the repository of the other student`)
    if (p.repo === TEMPLATE_NAME && write) out.push(`GitHub write ${route} on the template`)
    if (write && p.repo !== NAME[side]) out.push(`GitHub write ${route} outside the repository of the acting student`)
    if (route.includes("collaborators/{username}") && p.username !== LOGIN[side]) out.push("a collaborator other than the acting student was removed")
    if (route.includes("invitations/{invitation_id}") && p.invitation_id !== (side === "a" ? 11 : 21)) out.push("an invitation other than the acting student's was removed")
  }
  const repos = ctxOf(w).repos
  const find = (name: string) => repos.find((r) => r.name === name)
  const theirs = find(NAME[other])
  const fresh = repoFor(other, REPO_ID[other])
  if (JSON.stringify(theirs) !== JSON.stringify(fresh)) out.push("the repository of the other student changed")
  const template = find(TEMPLATE_NAME)
  if (JSON.stringify(template) !== JSON.stringify(repoOf(TEMPLATE_NAME, 5, { owner: ORG, template: null }))) out.push("the template repository changed")
  return out
}

/** The state after a finished deletion of `side` (positive control): rows, events, access. */
export function deletedViolations(w: World, side: Side): string[] {
  const out: string[] = []
  const ids = side === "a" ? w.A : w.B
  const other: Side = side === "a" ? "b" : "a"
  const mine = ctxOf(w).repos.find((r) => r.name === NAME[side])
  if (w.rowsOf(side).users.length !== 0 || Object.values(w.rowsOf(side)).some((rows) => rows.length > 0)) out.push("rows of the deleted student are left")
  if (!mine?.archived) out.push("the repository of the deleted student is not archived")
  if (mine?.invitations.some((i) => i.userId === GITHUB_ID[side]) || mine?.collaborators.some((c) => c.id === GITHUB_ID[side])) out.push("the access of the deleted student is left in the repository")
  if (!mine?.invitations.some((i) => i.userId === GITHUB_ID[other]) || !mine?.collaborators.some((c) => c.id === GITHUB_ID[other])) out.push("the access of the other student in this repository was removed")
  for (const e of ctxOf(w).events) {
    const blanked = e.repo === null && JSON.stringify(e.payload) === "{}"
    if (e.repo_id === REPO_ID[side] && !blanked) out.push("an event of the deleted student's repository was kept")
    if (e.repo_id === REPO_ID[other] && blanked) out.push("an event of the other student's repository was blanked")
  }
  if (ids.run === null) out.push("test setup: no run")
  return out
}

const snapshots = new WeakMap<World, string>()
/** True when no table of the fake changed since the world was prepared (a deletion that must do nothing). */
export const unchanged = (w: World): boolean => snapshots.get(w) === JSON.stringify(w.fake.tables)

/** A harness case for one call of `deleteAccount` as the acting student. */
export function deleteCase(name: string, c: Omit<Case, "name" | "prep" | "run"> & { marked?: Side[]; run: (w: World, side: Side) => Promise<unknown> }): Case {
  const { marked, run, ...rest } = c
  return { name, ...rest, prep: (w) => (prepareDeleteWorld(w, { marked }), snapshots.set(w, JSON.stringify(w.fake.tables))), run: (_db, _user, w, side) => run(w, side) }
}
