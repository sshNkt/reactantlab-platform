import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { SettingsScreen } from "@/components/dashboard/settings/settings-screen"
import { hasTicketInWork } from "@/lib/dashboard/start-over"
import { startOverOf } from "@/lib/dashboard/ticket-commands"
import type { DashboardSession } from "@/lib/dashboard/session"
import type { RunView } from "@/lib/projects/start-project"

const ticket = (over: Partial<Parameters<typeof startOverOf>[0]> = {}) => ({
  type: "feature", status: "in_progress", branch: "slot-102-my-branch", branchName: "slot-102-free-slots", ...over,
})

describe("startOverOf", () => {
  it("four commands on the student's branch", () => {
    expect(startOverOf(ticket())).toEqual({
      kind: "commands",
      commands: [
        { id: "fetch", command: "git fetch origin" },
        { id: "switch", command: "git switch slot-102-my-branch" },
        { id: "reset", command: "git reset --hard origin/main" },
        { id: "force-push", command: "git push --force-with-lease origin slot-102-my-branch" },
      ],
    })
  })
  it("an unsafe or missing branch falls back to the ticket's branch name", () => {
    for (const branch of [null, "x; rm -rf /", "a b", "../x", "-x y", "$(id)"]) {
      const out = startOverOf(ticket({ branch }))
      expect(out?.kind === "commands" && out.commands[1].command, String(branch)).toBe("git switch slot-102-free-slots")
    }
  })
  it("a branch that starts with '-' is not used (git would read it as an option)", () => {
    const out = startOverOf(ticket({ branch: "-x" }))
    expect(out?.kind === "commands" && out.commands[1].command).toBe("git switch slot-102-free-slots")
    expect(startOverOf(ticket({ branch: "-x", branchName: "-y" }))).toBeNull()
    expect(startOverOf(ticket({ branch: null, branchName: "bad branch" }))).toBeNull()
  })
  it("in review also shows the commands", () => {
    expect(startOverOf(ticket({ status: "in_review" }))?.kind).toBe("commands")
  })
  it("code_review: a note instead of commands", () => {
    expect(startOverOf(ticket({ type: "code_review", branch: "kai/cancel-booking" }))).toEqual({ kind: "code_review" })
  })
  it("no section before work, when done or locked", () => {
    for (const status of ["locked", "open", "done"]) expect(startOverOf(ticket({ status }))).toBeNull()
  })
})

describe("hasTicketInWork", () => {
  it("asks only for the session user", async () => {
    const load = vi.fn(async () => ({ tickets: [{ status: "done" }, { status: "in_progress" }, { status: "locked" }] }))
    expect(await hasTicketInWork("user-1", load)).toBe(true)
    expect(load).toHaveBeenCalledExactlyOnceWith("user-1")
  })
  it("no project, nothing started, or all done -> false", async () => {
    expect(await hasTicketInWork("u", async () => null)).toBe(false)
    expect(await hasTicketInWork("u", async () => ({ tickets: [{ status: "open" }, { status: "locked" }] }))).toBe(false)
    expect(await hasTicketInWork("u", async () => ({ tickets: [{ status: "done" }, { status: "done" }] }))).toBe(false)
  })
})

describe("SettingsScreen", () => {
  const session = { userId: "u", githubId: 1, login: "octo", avatarUrl: null, email: null, accessStatus: "active" } as unknown as DashboardSession
  const run = (invite_status: string) => ({ repo: "acme/slotly-x", invite_status }) as unknown as RunView
  const html = (invite: string | null, ticketInWork: boolean) =>
    renderToStaticMarkup(createElement(SettingsScreen, { session, run: invite ? run(invite) : null, repoUrl: "https://github.com/acme/slotly-x", ticketInWork }))

  it("resend only when the invite expired", () => {
    expect(html("expired", true)).toContain("Resend invite")
    for (const status of ["pending", "accepted"]) expect(html(status, true)).not.toContain("Resend invite")
    expect(html(null, false)).not.toContain("Resend invite")
  })
  it("link to the reset section when a ticket is in work", () => {
    const out = html("accepted", true)
    expect(out).toContain('href="/app/ticket#start-over"')
    expect(out).not.toContain("once you&#x27;re working on one")
  })
  it("text instead of the button without a ticket in work", () => {
    const out = html("accepted", false)
    expect(out).toContain("You can start a ticket over once you&#x27;re working on one.")
    expect(out).not.toContain("/app/ticket#start-over")
  })
  it("delete account opens a confirmation dialog, no more \"not available\" note", () => {
    const out = html("accepted", false)
    expect(out).not.toContain("isn&#x27;t available")
    expect(out).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>Delete account/)
    expect(out).toContain("Type your GitHub login to confirm.")
    expect(out).toContain("To keep your code, fork it first.")
  })
})
