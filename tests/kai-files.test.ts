import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { KAI_FILES_DIR, KAI_FILE_PATHS, loadKaiFiles } from "@/lib/tickets/kai-files"

const root = join(process.cwd(), KAI_FILES_DIR)
const walk = (dir: string, base = ""): string[] =>
  readdirSync(dir).flatMap((name) => {
    const rel = base ? `${base}/${name}` : name
    return statSync(join(dir, name)).isDirectory() ? walk(join(dir, name), rel) : [rel]
  })

describe("Kai's files (copy of faa35e6)", () => {
  it("are exactly the four files of the reference commit, nothing else", () => {
    expect(walk(root).sort()).toEqual(
      ["app/api/bookings/[id]/cancel/route.ts", "app/my-bookings/[id]/page.tsx", "components/account/CancelBookingButton.tsx", "lib/cancel-booking.ts"].sort(),
    )
    expect([...KAI_FILE_PATHS].sort()).toEqual(walk(root).sort())
  })

  it("loadKaiFiles returns the text of every file under its path in the student's repository", async () => {
    const files = await loadKaiFiles()
    expect(files.map((f) => f.path)).toEqual([...KAI_FILE_PATHS])
    for (const f of files) {
      expect(f.content.length).toBeGreaterThan(0)
      expect(f.content).toBe(readFileSync(join(root, f.path), "utf8"))
    }
    expect(files.find((f) => f.path === "lib/cancel-booking.ts")?.content).toContain("cancelBooking")
  })
})

describe("the folder is not checked as platform code", () => {
  it("is excluded from tsc and eslint", () => {
    expect(JSON.parse(readFileSync(join(process.cwd(), "tsconfig.json"), "utf8")).exclude).toContain("content/slotly")
    expect(readFileSync(join(process.cwd(), "eslint.config.mjs"), "utf8")).toContain("content/slotly/**")
  })
})
