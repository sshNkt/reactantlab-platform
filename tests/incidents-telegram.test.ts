import { afterEach, describe, expect, it, vi } from "vitest"
import { createTelegramNotifier } from "@/lib/incidents/telegram"
import { notifyIncident } from "@/lib/incidents/incident"
import { NotifyError } from "@/lib/incidents/types"
import { incidentWorld } from "./stubs/incident-world"

// Fake values, not secrets: the tests stub the environment and the network.
const TOKEN = "test-bot-token-xyz"
const CHAT = "test-chat-id"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe("Telegram notifier", () => {
  it("variables missing: not configured, nothing is requested, send fails with a fixed reason", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "")
    vi.stubEnv("TELEGRAM_CHAT_ID", "")
    const fetchFn = vi.fn()
    const n = createTelegramNotifier(fetchFn as unknown as typeof fetch)
    expect(n.configured()).toBe(false)
    await expect(n.send("x")).rejects.toMatchObject({ reason: "not_configured" })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it("sends sendMessage with chat_id, plain text and no link preview; success needs ok: true", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", TOKEN)
    vi.stubEnv("TELEGRAM_CHAT_ID", CHAT)
    const fetchFn = vi.fn(async () => json({ ok: true, result: {} }))
    const n = createTelegramNotifier(fetchFn as unknown as typeof fetch)
    expect(n.configured()).toBe(true)
    await n.send("hello")
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`)
    expect(init.method).toBe("POST")
    expect(init.signal).toBeInstanceOf(AbortSignal)
    const body = JSON.parse(String(init.body))
    expect(body).toEqual({ chat_id: CHAT, text: "hello", link_preview_options: { is_disabled: true } })
    expect(body.parse_mode).toBeUndefined()
  })

  it("a refusal, a bad status, a bad body and a network error all become a NotifyError that holds neither the URL nor the token", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", TOKEN)
    vi.stubEnv("TELEGRAM_CHAT_ID", CHAT)
    const answers: (() => Promise<Response>)[] = [
      async () => json({ ok: false, description: `bad ${TOKEN}` }),
      async () => json({ ok: false }, 401),
      async () => new Response("not json"),
      async () => {
        throw new TypeError(`fetch failed https://api.telegram.org/bot${TOKEN}/sendMessage`)
      },
    ]
    const reasons: string[] = []
    for (const answer of answers) {
      const n = createTelegramNotifier((async () => answer()) as unknown as typeof fetch)
      const error = await n.send("x").catch((e: unknown) => e)
      expect(error).toBeInstanceOf(NotifyError)
      const e = error as NotifyError
      expect(`${e.message} ${e.stack ?? ""} ${e.reason}`).not.toContain(TOKEN)
      expect(e.cause).toBeUndefined()
      reasons.push(e.reason)
    }
    expect(reasons).toEqual(["api_refused", "http_401", "bad_answer", "network"])
  })

  it("a bad status releases the body of the answer", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", TOKEN)
    vi.stubEnv("TELEGRAM_CHAT_ID", CHAT)
    const res = new Response("oops", { status: 500 })
    const cancel = vi.spyOn(res.body!, "cancel")
    const n = createTelegramNotifier((async () => res) as unknown as typeof fetch)
    await expect(n.send("x")).rejects.toMatchObject({ reason: "http_500" })
    expect(cancel).toHaveBeenCalled()
  })

  it("the log of a failed message holds no token and no URL", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", TOKEN)
    vi.stubEnv("TELEGRAM_CHAT_ID", CHAT)
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined)
    const w = incidentWorld({ 900: { user_id: "ua", github_id: 42, login: "student-a", repo: "org/slotly-a" } })
    await w.store.record({ user_id: "ua", repo_id: 900, run_id: 1, path: "x.yml", event: "push", kind: "foreign_workflow", by_student: true })
    const notifier = createTelegramNotifier((async () => {
      throw new TypeError(`fetch failed https://api.telegram.org/bot${TOKEN}/sendMessage`)
    }) as unknown as typeof fetch)
    const ok = await notifyIncident({ ...w.incidents, notifier }, w.rows[0].id)
    expect(ok).toBe(false)
    const logged = [...err.mock.calls, ...info.mock.calls].flat().join(" ")
    expect(logged).toContain("reason=network")
    expect(logged).not.toContain(TOKEN)
    expect(logged).not.toContain("api.telegram.org")
    expect(w.rows[0].notified_at).toBeNull()
  })
})
