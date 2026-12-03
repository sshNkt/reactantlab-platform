import { vi } from "vitest"
import type { DeletionRun, DeletionStore, DeletionUser, DeleteDeps } from "@/lib/account/delete-account"

export const ORG = "reactantlab-dev"
export const TEMPLATE = "slotly-template-p1"

export type FakeRepo = {
  id: number
  name: string
  owner: string
  archived: boolean
  template: string | null
  invitations: { id: number; userId: number }[]
  collaborators: { id: number; login: string }[]
}

export const repoOf = (name: string, id: number, over: Partial<FakeRepo> = {}): FakeRepo => ({
  id,
  name,
  owner: ORG,
  archived: false,
  template: `${ORG}/${TEMPLATE}`,
  invitations: [],
  collaborators: [],
  ...over,
})

const err = (status: number, headers: Record<string, string> = {}) => Object.assign(new Error("x"), { status, response: { headers } })

/** GitHub stub: repos with invitations and collaborators; a write to an archived repository is 403 like on GitHub. */
export function fakeGithub(repos: FakeRepo[], opts: { failOn?: (route: string, p: Record<string, unknown>) => Error | null } = {}) {
  const calls: string[] = []
  const find = (p: Record<string, unknown>) => repos.find((r) => r.name === p.repo && r.owner === p.owner)
  const request = vi.fn(async (route: string, p: Record<string, unknown>) => {
    calls.push(route.replace("{owner}/{repo}", "R"))
    const forced = opts.failOn?.(route, p)
    if (forced) throw forced
    const r = find(p)
    if (route === "GET /repos/{owner}/{repo}") {
      if (!r) throw err(404)
      return {
        data: { id: r.id, name: r.name, owner: { login: r.owner }, archived: r.archived, template_repository: r.template ? { full_name: r.template } : null },
      }
    }
    if (!r) throw err(404)
    if (route === "PATCH /repos/{owner}/{repo}") {
      r.archived = p.archived as boolean
      return { data: {} }
    }
    if (r.archived) throw err(403)
    if (route === "DELETE /repos/{owner}/{repo}/invitations/{invitation_id}") {
      const before = r.invitations.length
      r.invitations = r.invitations.filter((i) => i.id !== p.invitation_id)
      if (r.invitations.length === before) throw err(404)
      return { data: {} }
    }
    if (route === "DELETE /repos/{owner}/{repo}/collaborators/{username}") {
      r.collaborators = r.collaborators.filter((c) => c.login !== p.username)
      return { data: {} }
    }
    throw new Error(`unexpected ${route}`)
  })
  const paginate = vi.fn(async (route: string, p: Record<string, unknown>) => {
    calls.push(route.replace("{owner}/{repo}", "R"))
    const r = find(p)
    if (!r) throw err(404)
    if (route === "GET /repos/{owner}/{repo}/invitations") return r.invitations.map((i) => ({ id: i.id, invitee: { id: i.userId } }))
    if (route === "GET /repos/{owner}/{repo}/collaborators") return r.collaborators.map((c) => ({ id: c.id, login: c.login }))
    throw new Error(`unexpected ${route}`)
  })
  return { gh: { request, paginate }, repos, calls, request }
}

export type FakeUser = DeletionUser
export const userOf = (over: Partial<DeletionUser> = {}): DeletionUser => ({
  id: "u1",
  github_id: 42,
  github_login: "Octo-Cat",
  deletion_started_at: null,
  deletion_needs_owner_at: null,
  ...over,
})

/** In-memory deletion store. `fail` makes one named method throw once. */
export function fakeDeletionStore(init: { user?: DeletionUser | null; runs?: DeletionRun[]; leaseHeld?: boolean } = {}) {
  const state = {
    user: init.user === undefined ? userOf() : init.user,
    runs: init.runs ?? [],
    leaseHeld: init.leaseHeld ?? false,
    redacted: [] as number[][],
    authDeleted: false,
    authNotFound: false,
    rowDeleted: false,
    needsOwnerLogged: 0,
    releases: [] as string[],
    /** Simulates the 60 s after a release. */
    expireLease() {
      state.leaseHeld = false
    },
    failOnce: new Set<string>(),
  }
  const maybeFail = (name: string) => {
    if (state.failOnce.delete(name)) throw new Error(`boom ${name}`)
  }
  const store: DeletionStore = {
    getUser: async () => state.user,
    markStarted: async () => {
      if (state.user && state.user.deletion_started_at === null) state.user = { ...state.user, deletion_started_at: "2026-12-03T10:00:00Z" }
    },
    claim: async () => {
      if (state.leaseHeld) return null
      state.leaseHeld = true
      return "token-1"
    },
    // The real release ends the lease about 60 s later, not at once: the lease stays held here until a test calls `expireLease()`.
    release: async (_id, token) => {
      state.releases.push(token)
    },
    markNeedsOwner: async () => {
      if (state.user?.deletion_needs_owner_at) return false
      if (state.user) state.user = { ...state.user, deletion_needs_owner_at: "2026-12-03T10:00:00Z" }
      state.needsOwnerLogged += 1
      return true
    },
    listRuns: async () => state.runs,
    templateRepos: async () => [TEMPLATE],
    redactEvents: async (ids) => {
      maybeFail("redactEvents")
      state.redacted.push(ids)
    },
    deleteAuthUser: async () => {
      maybeFail("deleteAuthUser")
      if (state.authNotFound) return "not_found"
      state.authDeleted = true
      state.user = null
      return "deleted"
    },
    deleteUserRow: async () => {
      state.rowDeleted = true
      state.user = null
    },
  }
  return { store, state }
}

export function deleteDeps(store: DeletionStore, gh: unknown, over: Partial<DeleteDeps> = {}): DeleteDeps {
  return { store, getGh: async () => gh as never, org: ORG, now: () => new Date("2026-12-03T12:00:00Z"), ...over }
}

export const OLD = "2026-12-03T10:00:00Z"
export const FRESH = "2026-12-03T11:55:00Z"
