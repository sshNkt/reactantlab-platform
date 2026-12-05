import { createElement, isValidElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ownerOf, USER_TABLES } from "./stubs/fake-supabase"
import { env } from "./stubs/isolation-harness"
import { buildWorld, type World } from "./stubs/two-users-world"

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => env.admin?.client }))
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: env.sessionUser ? { id: env.sessionUser } : null } }) },
    from: (t: string) => env.session?.client.from(t),
  }),
}))
vi.mock("next/server", () => ({ connection: async () => undefined, after: () => undefined }))
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
  unstable_rethrow: (e: unknown) => {
    throw e
  },
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, replace: () => undefined }),
  usePathname: () => "/app",
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@/lib/github/server", () => ({ getInstallationClient: () => Promise.reject(new Error("no GitHub")), getOrg: () => "org" }))
vi.mock("@/lib/chat/enabled", () => ({ chatEnabled: () => true }))
// the sync with GitHub is outside a read: the screens only read what is stored
vi.mock("@/lib/tickets/reconcile", () => ({ reconcile: async () => undefined }))
vi.mock("@/lib/tickets/standups", () => ({ ensureStandupsSafe: async () => undefined }))
vi.mock("@/lib/projects/reconcile", () => ({ reconcileInvite: async (run: { invite_status: string }) => run.invite_status }))

import BoardPage from "@/app/app/board/page"
import HomePage from "@/app/app/page"
import ProjectPage from "@/app/app/project/page"
import RetroPage from "@/app/app/retro/page"
import SettingsPage from "@/app/app/settings/page"
import StandupPage from "@/app/app/standup/page"
import TeamPage from "@/app/app/team/page"
import TicketPage from "@/app/app/ticket/page"

/**
 * RL-39 (S3): the screens as B, with A's rows next to B's. The main check is the JOURNAL of the fake: every row of a student table that any query
 * of the page matched is B's (an id-only read matches rows of the ticket run the page derived from B's own run, so it is B's too). The second check
 * is the HTML: no marker and no id of A. The HTML does not show the props of client components, hence the journal first. Then a differential
 * check: B's screen is the same as in a world where A does not exist at all.
 */
type Page = {
  name: string
  render: (w: World) => Promise<ReactNode>
  world?: Parameters<typeof buildWorld>[0]
  /** Called on the fresh world: makes B's page differ from A's where the two would otherwise look alike. */
  prep?: (w: World) => void
  /** POSITIVE CONTROL: what B's own page must show (a page that shows an empty or error state under B must not pass). */
  mustShow: string[]
  /** Why the canary cannot redden this page. */
  noCanary?: string
}
const screen = (c: (p: never) => Promise<ReactNode> | ReactNode, props: unknown = {}) => async () => c(props as never)

const PAGES: Page[] = [
  { name: "Home", render: screen(HomePage), mustShow: ["slotly-bravo"] },
  {
    name: "Board",
    render: screen(BoardPage),
    // the board shows only content and statuses: A's last ticket is done, B's is still locked, so only B's page says "Opens after"
    prep: (w) => w.fake.tables.ticket_runs.forEach((r) => { if (r.id === w.A.tr[2]) r.status = "done" }),
    mustShow: ["Opens after SLOT-102"],
  },
  { name: "Ticket (current)", render: screen(TicketPage, { searchParams: Promise.resolve({}) }), mustShow: ["BravoQuestion0", "Ticket 2"] },
  { name: "Ticket ?ticket=SLOT-102 (a code both users have)", render: screen(TicketPage, { searchParams: Promise.resolve({ ticket: "SLOT-102" }) }), mustShow: ["BravoQuestion0", "Ticket 2"] },
  { name: "Ticket ?ticket=SLOT-999 (unknown)", render: screen(TicketPage, { searchParams: Promise.resolve({ ticket: "SLOT-999" }) }), mustShow: ["BravoQuestion0", "Ticket 2"] },
  { name: "Standup", render: screen(StandupPage), mustShow: ["BravoStandup1"] },
  { name: "Team", render: screen(TeamPage), mustShow: ["BravoNote0"] },
  { name: "Retro (finished sprint)", world: { a: "finished", b: "finished" }, render: screen(RetroPage), mustShow: ["1 red run this sprint", "Ticket"] },
  { name: "Project", render: screen(ProjectPage), mustShow: ["slotly-bravo"], noCanary: "reads only through loadRun, the client of the session: its isolation is the RLS (supabase/tests/rl39_isolation_smoke.sql; tests/isolation-session.test.ts)" },
  { name: "Settings", render: screen(SettingsPage), mustShow: ["bravologin"] },
]

const html = (node: ReactNode): string => renderToStaticMarkup(isValidElement(node) ? node : createElement("div", null, node))

/** The session client of a user sees what the policies let through: here only the profile, run and ticket-run rows of that user. */
function policyView(w: World, user: string) {
  const out: Record<string, Record<string, unknown>[]> = {}
  for (const [name, rows] of Object.entries(w.fake.tables)) out[name] = structuredClone(rows.filter((r) => (USER_TABLES as readonly string[]).includes(name) && ownerOf(name, r) === user))
  return out
}

async function renderAs(w: World, side: "a" | "b", page: Page): Promise<string> {
  const user = side === "a" ? w.A.user : w.B.user
  env.admin = w.fake
  env.sessionUser = user
  const { FakeSupabase } = await import("./stubs/fake-supabase")
  env.session = new FakeSupabase(policyView(w, user))
  page.prep?.(w)
  w.fake.clearJournal()
  return html(await page.render(w))
}

describe("the screens as B", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
  })

  it.each(PAGES.map((p) => [p.name, p] as const))("%s: every row read is B's, no marker or id of A in the page", async (_name, page) => {
    const w = buildWorld(page.world)
    const out = await renderAs(w, "b", page)
    for (const e of w.fake.journal) {
      if (!(USER_TABLES as readonly string[]).includes(e.table)) continue
      for (const row of e.matched) expect(ownerOf(e.table, row), `${e.op} ${e.table} matched a row of A`).toBe(w.B.user)
    }
    for (const m of w.markersOf("a")) expect(out).not.toContain(m)
    // positive control: the page is B's own, not an empty or an error state
    for (const m of page.mustShow) expect(out, `B's page does not show "${m}"`).toContain(m)
  })

  it.each(PAGES.map((p) => [p.name, p] as const))("%s: the same page as in a world without A (differential)", async (_name, page) => {
    const both = buildWorld(page.world)
    const alone = buildWorld({ ...page.world, a: "none" })
    expect(await renderAs(both, "b", page)).toBe(await renderAs(alone, "b", page))
  })

  it.each(PAGES.filter((p) => p.noCanary === undefined).map((p) => [p.name, p] as const))("%s: CANARY - with the user filters off the page shows A or reads A's rows", async (_name, page) => {
    const w = buildWorld(page.world)
    w.fake.canary = true
    let out = ""
    let thrown: string | null = null
    try {
      out = await renderAs(w, "b", page)
    } catch (error) {
      thrown = error instanceof Error ? error.message : String(error)
    }
    // the proof is a leak in the journal or in the HTML; an exception alone proves nothing (the journal stays after it)
    const leaked = w.fake.journal.some((e) => (USER_TABLES as readonly string[]).includes(e.table) && e.matched.some((r) => ownerOf(e.table, r) !== w.B.user))
    expect(leaked || w.markersOf("a").some((m) => out.includes(m)), thrown === null ? "no leak seen" : `the page threw (${thrown}) and no row of A is in the journal: the canary check FAILED`).toBe(true)
  })

  it("Ticket ?ticket=SLOT-999 (a code nobody has) shows B's current ticket, the same page as without the parameter", async () => {
    const w1 = buildWorld()
    const w2 = buildWorld()
    expect(await renderAs(w1, "b", PAGES[4])).toBe(await renderAs(w2, "b", PAGES[2]))
  })

  it("positive control: the page of A shows A's data", async () => {
    const w = buildWorld()
    const out = await renderAs(w, "a", PAGES[0])
    expect(out).toContain("slotly-alpha")
  })
})
