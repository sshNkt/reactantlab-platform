import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { betaTelegramUrl, parseBetaTelegramUrl } from "@/lib/dashboard/beta-telegram"
import { NextStepCard } from "@/components/dashboard/home/next-step-card"
import { dashboardCopy } from "@/lib/copy"

describe("parseBetaTelegramUrl", () => {
  it.each(["https://t.me/<group>", "https://t.me/+AbCdEf123", "  https://t.me/joinchat/abc  "])("accepts %s", (value) => {
    expect(parseBetaTelegramUrl(value)).toMatch(/^https:\/\/t\.me\//)
  })

  it.each([
    ["not set", undefined],
    ["empty", ""],
    ["blank", "   "],
    ["not a URL", "t.me/group"],
    ["a lookalike host", "https://t.me.evil.com/x"],
    ["a user-info trick", "https://t.me@evil.com/x"],
    ["user-info with t.me as host", "https://user:pass@t.me/x"],
    ["plain http", "http://t.me/x"],
    ["another scheme", "javascript:alert(1)"],
    ["a port", "https://t.me:8443/x"],
    ["another host", "https://telegram.org/x"],
    ["a subdomain", "https://web.t.me/x"],
    ["no path", "https://t.me"],
    ["only a slash", "https://t.me/"],
  ])("treats %s as not set", (_name, value) => {
    expect(parseBetaTelegramUrl(value)).toBeNull()
  })
})

describe("betaTelegramUrl", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("reads BETA_TELEGRAM_URL and validates it", () => {
    vi.stubEnv("BETA_TELEGRAM_URL", "https://t.me/+AbCdEf123")
    expect(betaTelegramUrl()).toBe("https://t.me/+AbCdEf123")
    vi.stubEnv("BETA_TELEGRAM_URL", "https://t.me.evil.com/x")
    expect(betaTelegramUrl()).toBeNull()
    vi.stubEnv("BETA_TELEGRAM_URL", "")
    expect(betaTelegramUrl()).toBeNull()
  })
})

describe("the waiting block", () => {
  const html = (telegramUrl?: string | null) =>
    renderToStaticMarkup(createElement(NextStepCard, { accessStatus: "waiting", run: null, telegramUrl })).replace(/&#x27;/g, "'")

  it("with a group address: the new text and a safe underlined link", () => {
    const out = html("https://t.me/+AbCdEf123")
    expect(out).toContain("Your access isn't open yet. We'll post in the beta Telegram group when it opens.")
    expect(out).toContain('href="https://t.me/+AbCdEf123"')
    expect(out).toContain('rel="noopener noreferrer"')
    expect(out).toContain('target="_blank"')
    expect(out).toContain("underline")
    expect(out).toContain(">Join the Telegram group<")
  })

  it.each([undefined, null])("without an address (%s): the old text and no link", (value) => {
    const out = html(value)
    expect(out).toContain("Your access isn't open yet. We'll let you know when it opens.")
    expect(out).not.toContain("Telegram")
    expect(out).not.toContain("<a ")
  })

  it("the texts are the approved ones", () => {
    expect(dashboardCopy.nextStep.waiting).toBe("Your access isn't open yet. We'll let you know when it opens.")
    expect(dashboardCopy.nextStep.waitingWithGroup).toBe("Your access isn't open yet. We'll post in the beta Telegram group when it opens.")
    expect(dashboardCopy.nextStep.joinTelegram).toBe("Join the Telegram group")
  })

  it("an active user does not see the group link", () => {
    const out = renderToStaticMarkup(createElement(NextStepCard, { accessStatus: "active", run: null, telegramUrl: "https://t.me/x" }))
    expect(out).not.toContain("t.me")
  })
})
