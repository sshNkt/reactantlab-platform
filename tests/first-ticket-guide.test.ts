import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { TicketScreen } from "@/components/dashboard/ticket/ticket-screen"
import { dashboardCopy } from "@/lib/copy"
import {
  guideSteps,
  guideStorageKey,
  parseGuideState,
  readGuideRaw,
  serializeGuideState,
  showFirstTicketGuide,
  writeGuideRaw,
} from "@/lib/dashboard/first-ticket-guide"
import type { TicketItem } from "@/lib/dashboard/load-sprint"
import { ticketCommands } from "@/lib/dashboard/ticket-commands"
import { repoUrlFromName } from "@/lib/projects/repo-url"

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;")

const ticket = (over: Partial<TicketItem> = {}): TicketItem =>
  ({
    id: "tr1", user_id: "u1", sprint_run_id: "sr1", ticket_id: "t1", code: "SLOT-101", position: 1, status: "open",
    pr_number: null, head_sha: null, pr_branch: null, merged_head_sha: null, merged_pr_number: null, branch: null, read_at: "x",
    branch_pushed_at: null, pushed_at: null, attempts: 0, last_run_id: null, last_run_attempt: null, started_at: null, merged_at: null,
    tests_result: null, title: "T", type: "bugfix", description: "d", criteria: [], branchName: "slot-101-t", aiTip: null, mergedUnpassedPr: null,
    ...over,
  }) as TicketItem

const show = (over: Partial<TicketItem> = {}, sprintPosition = 1) => showFirstTicketGuide({ sprintPosition, ticket: ticket(over) })
const screen = (t: TicketItem, sprintPosition = 1) =>
  html(createElement(TicketScreen, { ticket: t, opensAfter: null, repo: "o/r", ticketPrefix: "SLOT", sprintRun: { id: "sr1", position: sprintPosition } }))

describe("showFirstTicketGuide", () => {
  it("first ticket of Sprint 1 without a push: yes", () => expect(show()).toBe(true))
  it.each([
    ["after the push", { branch_pushed_at: "2027-01-12T10:00:00Z" }],
    ["another ticket", { position: 2 }],
    ["locked", { status: "locked" }],
    ["done", { status: "done" }],
    ["code_review", { type: "code_review" }],
  ] as Array<[string, Partial<TicketItem>]>)("%s: no", (_n, over) => expect(show(over)).toBe(false))
  it("Sprint 2: no", () => expect(show({}, 2)).toBe(false))
})

describe("guideSteps", () => {
  const steps = guideSteps({ repo: "acme/slotly-ana", repoUrl: "https://github.com/acme/slotly-ana", branch: "slot-101-t", code: "SLOT-101" })
  it("six steps, texts verbatim, commands filled in", () => {
    expect(steps.map((s) => [s.title, s.text])).toEqual([
      ["Get the code", "Clone your repository, then open the folder in your editor."],
      ["Run the app", "Install and start it. You need Node.js 24."],
      ["Look around", "Open http://localhost:3000. This is the app you'll work on."],
      ["Create your branch", "Keep the app running. Open a second terminal in the same folder."],
      ["Find the problem", "Open http://localhost:3000/services. Keratin treatment and Hot stone massage are archived: the salon no longer offers them, but clients still see them. Then open app/services/page.tsx and find where the list comes from. Stuck? Ask Kai."],
      ["Commit and push", "Save your work and send it to GitHub. This page updates by itself."],
    ])
    expect(steps.map((s) => s.commands)).toEqual([
      ["git clone https://github.com/acme/slotly-ana.git", "cd slotly-ana"],
      ["npm ci", "npm run dev"],
      [],
      ["git checkout -b slot-101-t"],
      [],
      ["git add .", 'git commit -m "SLOT-101: first version"', "git push -u origin slot-101-t"],
    ])
  })
  it("no command rewrites package-lock.json (npm install / npm i): the lock is a protected file", () => {
    const all = steps.flatMap((s) => s.commands)
    expect(all.length).toBeGreaterThan(0)
    for (const c of all) {
      expect(c).not.toContain("npm install")
      expect(c).not.toMatch(/^npm i(\s|$)/)
    }
  })
  it("never names the file with the fix", () => {
    for (const s of steps) expect(JSON.stringify([s.title, s.text, s.commands])).not.toContain("lib/services")
  })
  it("uses the same commands as the Commands panel", () => {
    const panel = ticketCommands("bugfix", "slot-101-t", "https://github.com/acme/slotly-ana").map((c) => c.command)
    for (const c of [steps[0].commands[0], steps[3].commands[0], steps[5].commands[2]]) expect(panel).toContain(c)
  })
  it("without a repository step 1 has no commands", () => {
    const none = guideSteps({ repo: null, repoUrl: null, branch: "b", code: "SLOT-101" })
    expect(none).toHaveLength(6)
    expect(none[0].commands).toEqual([])
    expect(none[3].commands).toEqual(["git checkout -b b"])
  })
  it.each(["acme/x; rm -rf ~", "acme/$(id)", "acme/a b", "acme"])("unsafe repository name %j: no clone and no cd", (repo) => {
    const unsafe = guideSteps({ repo, repoUrl: repoUrlFromName(repo), branch: "b", code: "SLOT-101" })
    expect(unsafe[0].commands).toEqual([])
  })
})

describe("saved state", () => {
  it("parses a correct value", () => {
    expect(parseGuideState(serializeGuideState({ step: 4, hidden: true }))).toEqual({ step: 4, hidden: true })
    expect(parseGuideState('{"step":6}')).toEqual({ step: 6, hidden: false })
  })
  it.each([null, undefined, "", "abc", "null", "5", "[]", '{"step":0}', '{"step":7}', '{"step":2.5}', '{"step":"3"}', '{"hidden":true}'])(
    "garbage %j starts at step 1",
    (raw) => expect(parseGuideState(raw)).toEqual({ step: 1, hidden: false })
  )
  it("only literal true hides", () => expect(parseGuideState('{"step":2,"hidden":"yes"}')).toEqual({ step: 2, hidden: false }))
  it("a storage that throws or is missing gives step 1 and does not fall", () => {
    const boom = () => { throw new Error("blocked") }
    expect(parseGuideState(readGuideRaw(boom, "r1"))).toEqual({ step: 1, hidden: false })
    expect(parseGuideState(readGuideRaw(() => ({ getItem: boom }), "r1"))).toEqual({ step: 1, hidden: false })
    expect(readGuideRaw(() => null, "r1")).toBeNull()
    expect(writeGuideRaw(boom, "r1", { step: 2, hidden: false })).toBe(false)
    expect(writeGuideRaw(() => ({ setItem: boom }), "r1", { step: 2, hidden: false })).toBe(false)
  })
  it("round trip through a storage by the run id", () => {
    const data = new Map<string, string>()
    const st = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) }
    expect(writeGuideRaw(() => st, "r1", { step: 3, hidden: false })).toBe(true)
    expect(guideStorageKey("r1")).toBe("rl:first-ticket-guide:r1")
    expect(parseGuideState(readGuideRaw(() => st, "r1"))).toEqual({ step: 3, hidden: false })
    expect(parseGuideState(readGuideRaw(() => st, "r2"))).toEqual({ step: 1, hidden: false })
  })
})

describe("ticket page with the guide", () => {
  it("shows step 1 instead of the Branch hint", () => {
    const out = screen(ticket())
    expect(out).toContain("1 of 6")
    expect(out).toContain("Get the code")
    expect(out).toContain(esc("git clone https://github.com/o/r.git"))
    expect(out).toContain("Done, next")
    expect(out).toContain("Skip the guide")
    expect(out).not.toContain(">Back<")
    expect(out).not.toContain(dashboardCopy.ticket.branchHint)
  })
  it("also while the current step is Read", () => {
    expect(screen(ticket({ read_at: null }))).toContain("1 of 6")
  })
  it("after the push: ordinary hint, no guide", () => {
    const out = screen(ticket({ branch_pushed_at: "2027-01-12T10:00:00Z" }))
    expect(out).not.toContain("Skip the guide")
    expect(out).not.toContain("1 of 6")
    expect(out).toContain(dashboardCopy.ticket.pushHint)
  })
  it("another ticket or Sprint 2: the ordinary Branch hint", () => {
    expect(screen(ticket({ position: 2 }))).toContain(dashboardCopy.ticket.branchHint)
    const s2 = screen(ticket(), 2)
    expect(s2).toContain(dashboardCopy.ticket.branchHint)
    expect(s2).not.toContain("Skip the guide")
  })
  it("without sprintRun (as before): the ordinary hint", () => {
    const out = html(createElement(TicketScreen, { ticket: ticket(), opensAfter: null, repo: "o/r", ticketPrefix: "SLOT" }))
    expect(out).toContain(dashboardCopy.ticket.branchHint)
  })
  it("the Commands panel is the same with and without the guide", () => {
    const panel = (out: string) => out.slice(out.indexOf("<aside"))
    const withGuide = screen(ticket())
    const without = html(createElement(TicketScreen, { ticket: ticket(), opensAfter: null, repo: "o/r", ticketPrefix: "SLOT" }))
    expect(panel(withGuide)).toBe(panel(without))
  })
})
