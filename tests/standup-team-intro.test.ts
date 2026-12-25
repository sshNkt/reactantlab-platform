import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { PersonaLine } from "@/components/dashboard/shared/persona-line"
import { StandupScreen } from "@/components/dashboard/standup/standup-screen"
import { showTeamIntro } from "@/components/dashboard/standup/team-intro"
import { copy, dashboardCopy } from "@/lib/copy"
import type { StandupView } from "@/lib/dashboard/types"

// The real accordion keeps a closed panel out of the markup; render everything so "Earlier" is visible to the test.
vi.mock("@/components/ui/accordion", async () => {
  const { createElement: h, Fragment } = await import("react")
  const passthrough = ({ children }: { children?: React.ReactNode }) => h(Fragment, null, children)
  return { Accordion: passthrough, AccordionItem: passthrough, AccordionTrigger: passthrough, AccordionContent: passthrough }
})

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const AI_LINE = "Your teammates are AI. The code, the pull requests and the tests are real."

const standup = (sprint: number, day: number, id = `s${sprint}d${day}`): StandupView => ({
  id, sprint, day, date: "2027-01-12",
  lines: [
    { persona: "ana", text: "ANA-LINE" },
    { persona: "kai", text: "KAI-LINE" },
    { persona: "noor", text: "NOOR-LINE" },
  ],
})
const screen = (today: StandupView | null, earlier: StandupView[] = []) =>
  html(createElement(StandupScreen, { position: { day: 1, sprint: 1 }, today, earlier }))

describe("team intro on the standup", () => {
  it("shows for Sprint 1 · Day 1 today: title, all three, the AI line, above the replies", () => {
    const out = screen(standup(1, 1))
    expect(out).toContain(copy.team.title)
    for (const m of copy.team.members) {
      expect(out).toContain(m.name)
      expect(out).toContain(m.role)
      expect(out).toContain(m.text.replace(/'/g, "&#x27;"))
    }
    expect(out).toContain(AI_LINE)
    expect(out.indexOf(copy.team.title)).toBeLessThan(out.indexOf("ANA-LINE"))
    expect(out.indexOf("Standup · Day 1 · Sprint 1")).toBeLessThan(out.indexOf(copy.team.title))
  })
  it.each([[1, 2], [2, 1]])("no block for Sprint %i · Day %i", (sprint, day) => {
    const out = screen(standup(sprint, day))
    expect(out).not.toContain(copy.team.title)
    expect(out).not.toContain(AI_LINE)
  })
  it("no block without today's standup", () => {
    expect(screen(null)).not.toContain(copy.team.title)
  })
  it("no block inside earlier standups", () => {
    const old = { ...standup(1, 1, "old"), lines: [{ persona: "ana" as const, text: "OLD-ANA-LINE" }] }
    const out = screen(standup(1, 2), [old])
    expect(out).toContain("OLD-ANA-LINE")
    expect(out).not.toContain(copy.team.title)
    expect(out).not.toContain(AI_LINE)
  })
  it("condition is a pure function", () => {
    expect(showTeamIntro(null)).toBe(false)
    expect(showTeamIntro({ sprint: 1, day: 1 })).toBe(true)
    expect(showTeamIntro({ sprint: 1, day: 2 })).toBe(false)
    expect(showTeamIntro({ sprint: 2, day: 1 })).toBe(false)
  })
})

describe("role next to the name", () => {
  it("is in the replies of today's standup", () => {
    const out = screen(standup(1, 2))
    for (const p of Object.values(copy.personas)) expect(out).toContain(`>${p.role}</span>`)
  })
  it("is in the replies of earlier standups", () => {
    const old = { ...standup(1, 1, "old"), lines: [{ persona: "ana" as const, text: "OLD-ANA-LINE" }, { persona: "kai" as const, text: "OLD-KAI-LINE" }] }
    const out = screen(null, [old])
    expect(out).toContain("OLD-ANA-LINE")
    expect(out).toContain(`>${copy.personas.ana.role}</span>`)
    expect(out).toContain(`>${copy.personas.kai.role}</span>`)
  })
  it("PersonaLine shows the role only with showRole", () => {
    expect(html(createElement(PersonaLine, { persona: "kai", text: "x", showRole: true }))).toContain(">Engineer</span>")
    expect(html(createElement(PersonaLine, { persona: "kai", text: "x" }))).not.toContain("Engineer")
  })
})

describe("one source of the AI line", () => {
  it("FAQ answer and standup copy are the same approved text", () => {
    const faq = copy.faq.items.find((i) => i.q === "Is the team real?")
    expect(faq?.a).toBe(AI_LINE)
    expect(dashboardCopy.standup.teamIsAi).toBe(AI_LINE)
  })
})
