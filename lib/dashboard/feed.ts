import { dashboardCopy } from "@/lib/copy"
import type { ActivityKind } from "@/lib/tickets/types"

const { activity } = dashboardCopy

export type ActivityRow = {
  id: string
  kind: ActivityKind | string
  params: unknown
  url: string | null
  created_at: string
  /** `memory_noted` rows: the note the event is about (`activity.memory_id`). Without it, or deleted, the event is not shown. */
  memory?: { note: string; deleted_at: string | null } | null
}

export type FeedEvent = { id: string; text: string; href: string | null; at: string }

/** Names of the teammates the feed may print: from the white list, never from the stored text. */
const MEMORY_PERSONAS: Record<string, string> = { ana: "Ana", kai: "Kai", noor: "Noor" }
const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1)

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null)
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)
/** Same shape as the codes the ticket page accepts. */
const TICKET_CODE = /^[A-Z]+-\d+$/
const ticketHref = (code: string | null): string | null => (code && TICKET_CODE.test(code) ? `/app/ticket?ticket=${code}` : null)
const safeUrl = (url: string | null): string | null => (url && url.startsWith("https://github.com/") ? url : null)

/**
 * One feed line from a stored event (kind + params): text from `dashboardCopy.activity`, link to the ticket page
 * by params.ticket, otherwise the stored url; sprint events link to Board / Retro. A row with missing params is skipped (null).
 */
export function feedEvent(row: ActivityRow): FeedEvent | null {
  const p = (typeof row.params === "object" && row.params !== null ? row.params : {}) as Record<string, unknown>
  const ticket = str(p.ticket)
  const fromUrl = safeUrl(row.url)
  const make = (text: string | null, href: string | null): FeedEvent | null =>
    text === null ? null : { id: row.id, text, href: ticketHref(ticket) ?? fromUrl ?? href, at: row.created_at }

  switch (row.kind) {
    case "sprint_started": {
      const sprint = num(p.sprint)
      return make(sprint === null ? null : activity.sprintStarted(sprint), "/app/board")
    }
    case "joined": {
      const repo = str(p.repo)
      return make(repo === null ? null : activity.joined(repo), null)
    }
    case "branch_pushed": {
      const branch = str(p.branch)
      return make(branch === null ? null : activity.branchPushed(branch), null)
    }
    case "pr_opened": {
      const pr = num(p.pr)
      return make(pr === null || ticket === null ? null : activity.prOpened(pr, ticket), null)
    }
    case "kai_pr_opened": {
      const pr = num(p.pr)
      return make(pr === null || ticket === null ? null : activity.kaiPrOpened(pr, ticket), null)
    }
    case "pr_not_linked": {
      const pr = num(p.pr)
      const after = str(p.after)
      return make(pr === null || ticket === null || after === null ? null : activity.prNotLinked(pr, ticket, after), null)
    }
    case "tests_result": {
      const passed = num(p.passed)
      const total = num(p.total)
      return make(passed === null || total === null || ticket === null ? null : activity.testsResult(passed, total, ticket), null)
    }
    case "tests_build_failed":
      return make(ticket === null ? null : activity.testsBuildFailed(ticket), null)
    case "tests_no_report":
      return make(ticket === null ? null : activity.testsNoReport(ticket), null)
    case "tests_blocked": {
      // RL-30: params.reason (rows written before it have none: tests or CI).
      const text = p.reason === "secret_in_code" ? activity.testsBlockedSecret : p.reason === "diff_outside_ticket" ? activity.testsBlockedOutside : activity.testsBlocked
      return make(ticket === null ? null : text(ticket), null)
    }
    case "merged":
      return make(ticket === null ? null : activity.merged(ticket), null)
    case "merged_unpassed": {
      const pr = num(p.pr)
      return make(pr === null ? null : activity.mergedUnpassed(pr), null)
    }
    case "sprint_done": {
      const sprint = num(p.sprint)
      return make(sprint === null ? null : activity.sprintDone(sprint), "/app/retro")
    }
    case "review_approved":
      return make(ticket === null ? null : activity.reviewApproved(ticket), null)
    case "standup_posted":
      return make(activity.standupPosted, "/app/standup")
    case "memory_noted": {
      const persona = MEMORY_PERSONAS[str(p.persona) ?? ""]
      const note = row.memory && row.memory.deleted_at === null ? str(row.memory.note) : null
      return make(persona === undefined || note === null ? null : activity.memoryNoted(persona, lowerFirst(note)), "/app/team")
    }
    default:
      return null
  }
}

/** Second guard after the query (loadActivity already leaves out the events of deleted notes before its limit): drops an event whose note is gone or deleted. */
export function visibleActivity(rows: ReadonlyArray<ActivityRow>): ActivityRow[] {
  return rows.filter((r) => r.kind !== "memory_noted" || (r.memory != null && r.memory.deleted_at === null))
}

export const FEED_LIMIT = 8

/** Newest first, at most 8 lines (unrecognised rows are skipped). */
export function feedEvents(rows: ReadonlyArray<ActivityRow>): FeedEvent[] {
  return [...rows]
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .flatMap((row) => feedEvent(row) ?? [])
    .slice(0, FEED_LIMIT)
}
