import { afterEach, describe, expect, it, vi } from "vitest"
import { requireP1RepoArg } from "@/lib/github/repos"

afterEach(() => vi.restoreAllMocks())

describe("requireP1RepoArg", () => {
  it("an allowed name is returned", () => {
    expect(requireP1RepoArg("p1-check-20261116")).toBe("p1-check-20261116")
  })

  it("a name that is not allowed exits with code 1 and a fixed text; the argument is not printed", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined)
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit")
    }) as never)
    const bad = "evil-repo-ghs_SECRET123"
    expect(() => requireP1RepoArg(bad)).toThrow("exit")
    expect(exit).toHaveBeenCalledWith(1)
    const printed = err.mock.calls.map((c) => c.join(" ")).join("\n")
    expect(printed).toContain("Repository name must be")
    expect(printed).not.toContain(bad)
    expect(printed).not.toContain("not allowed")
  })

  it("a missing argument exits with code 1", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit")
    }) as never)
    expect(() => requireP1RepoArg(undefined)).toThrow("exit")
    expect(exit).toHaveBeenCalledWith(1)
  })
})
