import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { TICKET_CONTENT_COLUMNS } from "@/lib/dashboard/ticket-columns"

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : /\.(ts|tsx)$/.test(name) ? [path] : []
  })

describe("review_notes stays on the server", () => {
  it("is not in the column list that the screens read", () => {
    expect(TICKET_CONTENT_COLUMNS.split(",").map((c) => c.trim())).not.toContain("review_notes")
    expect(TICKET_CONTENT_COLUMNS).not.toContain("*")
  })

  // The one place that reads it: the review prompt loader (service role). It must stay a server-only module.
  const LOADER = join("lib", "reviews", "supabase-store.ts")

  it("is not mentioned in app, components or lib, except in the server-only loader of the review prompt", () => {
    const hits = ["app", "components", "lib"].flatMap(walk).filter((f) => readFileSync(f, "utf8").includes("review_notes"))
    expect(hits).toEqual([LOADER])
    expect(readFileSync(LOADER, "utf8")).toContain('import "server-only"')
  })

  it("no query of the tickets table selects everything", () => {
    const bad = ["app", "components", "lib"].flatMap(walk).filter((f) => /from\("tickets"\)\s*\.select\(\s*(["'`]\*["'`])?\s*\)/.test(readFileSync(f, "utf8")))
    expect(bad).toEqual([])
  })

  it("no select of another table embeds all columns of tickets", () => {
    const bad = ["app", "components", "lib"].flatMap(walk).filter((f) => /tickets(?:!\w+)?\(\s*\*/.test(readFileSync(f, "utf8")))
    expect(bad).toEqual([])
  })
})
