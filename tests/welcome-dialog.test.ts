import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { NextStepCard } from "@/components/dashboard/home/next-step-card"
import { dashboardCopy } from "@/lib/copy"
import { markWelcomeSeen, shouldOpenWelcome, welcomeStorageKey } from "@/lib/dashboard/welcome"

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;")
const { welcome } = dashboardCopy.nextStep

const memoryStorage = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  }
}
const throwing = () => {
  throw new Error("blocked")
}

describe("welcome storage", () => {
  it("key depends on the user", () => {
    expect(welcomeStorageKey("u1")).toBe("rl:welcome-seen:u1")
    expect(welcomeStorageKey("u1")).not.toBe(welcomeStorageKey("u2"))
  })
  it("opens without a mark, not with one", () => {
    const s = memoryStorage()
    expect(shouldOpenWelcome(() => s, "u1")).toBe(true)
    expect(markWelcomeSeen(() => s, "u1")).toBe(true)
    expect(shouldOpenWelcome(() => s, "u1")).toBe(false)
    expect(shouldOpenWelcome(() => s, "u2")).toBe(true)
  })
  it("garbage in the storage counts as no mark", () => {
    for (const raw of ["", "0", "true", "{\"a\":1}", "null"]) {
      expect(shouldOpenWelcome(() => memoryStorage({ [welcomeStorageKey("u1")]: raw }), "u1")).toBe(true)
    }
  })
  it("a missing or throwing storage opens and does not crash", () => {
    expect(shouldOpenWelcome(() => null, "u1")).toBe(true)
    expect(shouldOpenWelcome(throwing, "u1")).toBe(true)
    expect(shouldOpenWelcome(() => ({ getItem: throwing }), "u1")).toBe(true)
    expect(markWelcomeSeen(() => null, "u1")).toBe(false)
    expect(markWelcomeSeen(throwing, "u1")).toBe(false)
    expect(markWelcomeSeen(() => ({ setItem: throwing }), "u1")).toBe(false)
  })
})

describe("welcome copy", () => {
  it("slides and buttons are verbatim", () => {
    expect(welcome.slides).toEqual([
      { title: "Welcome to Slotly", text: "You're the new junior developer on a small team. You'll build a real product, one ticket at a time." },
      { title: "How a ticket works", text: "Read the ticket, write the code on your computer, push it to GitHub. Tests check it, Ana reviews it, you merge it." },
      { title: "Before you start", text: "You need Git, Node.js 24 and a code editor, such as VS Code or Cursor." },
    ])
    expect([welcome.next, welcome.back, welcome.skip, welcome.finish, welcome.open]).toEqual(["Next", "Back", "Skip", "Let's start", "How it works"])
  })
})

describe("Home next step and the welcome dialog", () => {
  const run = (invite: string) => ({ invite_status: invite, repo: "r" }) as never
  it("start state: link, first slide and Start project", () => {
    const out = html(createElement(NextStepCard, { accessStatus: "active", run: null, userId: "u1" }))
    expect(out).toContain(welcome.open)
    expect(out).toContain("<dialog")
    expect(out).toContain(esc(welcome.slides[0].title))
    expect(out).toContain(esc(welcome.slides[0].text))
    expect(out).toContain(esc(welcome.next))
    expect(out).not.toContain(esc(welcome.back))
    expect(out).toContain("Start project")
  })
  it("waiting: no link, no dialog", () => {
    const out = html(createElement(NextStepCard, { accessStatus: "waiting", run: null, userId: "u1" }))
    expect(out).not.toContain(welcome.open)
    expect(out).not.toContain("<dialog")
  })
  it("invited or started project: no link, no dialog", () => {
    for (const invite of ["pending", "accepted"]) {
      const out = html(createElement(NextStepCard, { accessStatus: "active", run: run(invite), userId: "u1" }))
      expect(out).not.toContain(welcome.open)
      expect(out).not.toContain("<dialog")
    }
  })
})
