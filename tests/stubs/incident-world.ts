import { vi } from "vitest"
import type { TicketDeps } from "@/lib/tickets/deps"
import type { IncidentDeps, IncidentKind, IncidentStore, NewIncident, Notifier } from "@/lib/incidents/types"
import { NotifyError } from "@/lib/incidents/types"
import { DbError } from "@/lib/tickets/errors"

export type FakeOwner = { user_id: string; github_id: number; login: string; repo: string; deleting?: boolean }
type Row = Omit<NewIncident, "path"> & { id: string; created_at: number; notified_at: number | null; suppressed_at: number | null; path: string | null }

const DAY_MS = 24 * 60 * 60 * 1000

/** In-memory copy of the rules of repo_incident_record / the incident store: unique (repo_id, run_id), one github_run notice per repository per day. */
export function incidentWorld(owners: Record<number, FakeOwner>, clock: { now: number } = { now: 1_800_000_000_000 }) {
  const rows: Row[] = []
  const state = { configured: true, failSend: false, failCount: false }
  let seq = 0
  const store: IncidentStore = {
    async findOwner(repoId) {
      const o = owners[repoId]
      return o && !o.deleting ? { user_id: o.user_id, github_id: o.github_id } : null
    },
    async record(i) {
      if (rows.some((r) => r.repo_id === i.repo_id && r.run_id === i.run_id)) return { created: false, id: null, suppressed: false }
      const row: Row = { ...i, id: `inc-${++seq}`, created_at: clock.now, notified_at: null, suppressed_at: null }
      const earlier = rows.some((r) => r.repo_id === i.repo_id && r.kind === "github_run" && r.suppressed_at === null && r.created_at > clock.now - DAY_MS)
      const suppressed = i.kind === "github_run" && earlier
      if (suppressed) row.suppressed_at = clock.now
      rows.push(row)
      return { created: true, id: row.id, suppressed }
    },
    async getNotifyContext(id) {
      const r = rows.find((x) => x.id === id)
      const o = r && owners[r.repo_id]
      if (!r || !o || o.deleting) return null
      return { id: r.id, kind: r.kind as IncidentKind, path: r.path, event: r.event, by_student: r.by_student, run_id: r.run_id, repo_id: r.repo_id, login: o.login, repo: o.repo }
    },
    async markNotified(id) {
      const r = rows.find((x) => x.id === id)
      if (r && r.notified_at === null) r.notified_at = clock.now
    },
    async listUnsent(window, minAgeSeconds) {
      return rows
        .filter((r) => r.notified_at === null && r.suppressed_at === null && r.created_at <= clock.now - minAgeSeconds * 1000 && !owners[r.repo_id]?.deleting)
        .slice(0, window)
        .map((r) => ({ id: r.id, repo_id: r.repo_id, by_student: r.by_student, created_at: r.created_at }))
    },
    async countRecent(repoId, byStudent, sinceMs, cap) {
      if (state.failCount) throw new DbError("repo_incidents select", "secret detail", "57014")
      const mine = rows.filter((r) => r.repo_id === repoId && r.by_student === byStudent && r.created_at >= sinceMs).slice(0, cap)
      return { rows: mine.length, messages: mine.filter((r) => r.kind !== "github_run" && r.suppressed_at === null).length }
    },
    async suppress(id) {
      const r = rows.find((x) => x.id === id)
      if (r && r.notified_at === null && r.suppressed_at === null) r.suppressed_at = clock.now
    },
    async redactExpired(days) {
      const old = rows.filter((r) => r.path !== null && r.created_at < clock.now - days * DAY_MS)
      for (const r of old) r.path = null
      return old.length
    },
  }
  const sent: string[] = []
  
  const notifier: Notifier = {
    configured: () => state.configured,
    async send(text) {
      if (state.failSend) throw new NotifyError("network")
      sent.push(text)
    },
  }
  const incidents: IncidentDeps = { store, notifier, now: () => clock.now }
  return { rows, sent, state, store, notifier, incidents, clock }
}

/** TicketDeps for handleTicketEvent: GitHub must never be asked (every method of `gh` throws), no active run is found. */
export function incidentTicketDeps(incidents: IncidentDeps, opts: { paused?: boolean } = {}) {
  const ghCalls = vi.fn()
  const gh = new Proxy({}, { get: (_t, name) => (...args: unknown[]) => { ghCalls(name, args); throw new Error("GitHub must not be asked") } })
  const deps = {
    store: { findActiveSprintRun: vi.fn(async () => null) },
    gh,
    incidents,
    pause: opts.paused ? { isPaused: async () => true, remainingSeconds: async () => 60, remember: async () => undefined } : undefined,
  } as unknown as TicketDeps
  return { deps, ghCalls }
}

export function workflowRunPayload(o: { repoId: number; runId: number; path: string; event?: string; headRepoId?: number; actorId?: number; action?: string }) {
  return {
    action: o.action ?? "requested",
    repository: { id: o.repoId, full_name: "org/secret-name" },
    workflow_run: { id: o.runId, path: o.path, event: o.event ?? "push", head_repository: { id: o.headRepoId ?? o.repoId }, actor: { id: o.actorId ?? 42, login: "someone" } },
  }
}
