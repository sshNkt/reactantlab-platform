import { join, resolve } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { readPrivateKey } from "@/lib/github/private-key"

const PEM = "-----BEGIN RSA PRIVATE KEY-----\nabc\ndef\n-----END RSA PRIVATE KEY-----"

describe("readPrivateKey", () => {
  it("reads PEM contents from GITHUB_APP_PRIVATE_KEY", () => {
    const readFile = vi.fn()
    expect(readPrivateKey({ GITHUB_APP_PRIVATE_KEY: PEM }, readFile)).toBe(PEM)
    expect(readFile).not.toHaveBeenCalled()
  })

  it("restores newlines from a single-line value with literal \\n, with or without quotes", () => {
    const oneLine = PEM.replace(/\n/g, "\\n")
    expect(readPrivateKey({ GITHUB_APP_PRIVATE_KEY: oneLine })).toBe(PEM)
    expect(readPrivateKey({ GITHUB_APP_PRIVATE_KEY: `"${oneLine}"` })).toBe(PEM)
  })

  it("prefers the variable over the file path", () => {
    const readFile = vi.fn()
    readPrivateKey({ GITHUB_APP_PRIVATE_KEY: PEM, GITHUB_APP_PRIVATE_KEY_PATH: "/x.pem" }, readFile)
    expect(readFile).not.toHaveBeenCalled()
  })

  describe("GITHUB_APP_PRIVATE_KEY_PATH", () => {
    const ROOT = "/work/reactantlab"
    const deps = { root: ROOT, realpath: (p: string) => p }

    function readAt(path: string, d = deps) {
      const readFile = vi.fn(() => PEM + "\n")
      const run = () => readPrivateKey({ GITHUB_APP_PRIVATE_KEY_PATH: path }, readFile, d)
      return { readFile, run }
    }

    it.each(["/x/key.pem", "/work/reactantlab-x/key.pem"])("reads a file outside the project: %s", (path) => {
      const { readFile, run } = readAt(path)
      expect(run()).toBe(PEM)
      expect(readFile).toHaveBeenCalledWith(path)
    })

    it("reads the checked realpath, not the original path", () => {
      const real = { root: ROOT, realpath: (p: string) => (p === ROOT ? p : p.replace("/links", "/real")) }
      const { readFile, run } = readAt("/links/key.pem", real)
      expect(run()).toBe(PEM)
      expect(readFile).toHaveBeenCalledTimes(1)
      expect(readFile).toHaveBeenCalledWith("/real/key.pem")
    })

    it("reads a relative path that leads outside (../key.pem, sibling directory)", () => {
      const cwd = process.cwd()
      const outside = { root: resolve(cwd, "root"), realpath: (p: string) => p }
      expect(readAt("../key.pem", outside).run()).toBe(PEM)
      expect(readAt("../reactantlab-x/key.pem", outside).run()).toBe(PEM)
    })

    it.each([
      join(ROOT, "key.pem"),
      join(ROOT, "sub", "key.pem"),
      join(ROOT, "..foo", "key.pem"),
      ROOT,
    ])("rejects a path inside the project without reading it: %s", (path) => {
      const { readFile, run } = readAt(path)
      expect(run).toThrow("GITHUB_APP_PRIVATE_KEY_PATH must point outside the project")
      expect(readFile).not.toHaveBeenCalled()
      try {
        run()
      } catch (e) {
        expect((e as Error).message).not.toContain(path)
      }
    })

    it("rejects a relative path that stays inside the project", () => {
      const inside = { root: process.cwd(), realpath: (p: string) => p }
      const { readFile, run } = readAt("./key.pem", inside)
      expect(run).toThrow(/outside the project/)
      expect(readFile).not.toHaveBeenCalled()
    })

    it("compares real paths: a symlink or another letter case inside the project is rejected", () => {
      const real = { root: ROOT, realpath: (p: string) => (p.startsWith("/links") ? p.replace("/links", ROOT) : p) }
      const link = readAt("/links/key.pem", real)
      expect(link.run).toThrow(/outside the project/)
      expect(link.readFile).not.toHaveBeenCalled()
      const mac = { root: ROOT, realpath: (p: string) => p.replace("/WORK/REACTANTLAB", ROOT) }
      expect(readAt("/WORK/REACTANTLAB/key.pem", mac).run).toThrow(/outside the project/)
    })

    it("fails without the path or the original error when the file does not exist", () => {
      const missing = {
        root: ROOT,
        realpath: (p: string) => {
          if (p === ROOT) return p
          throw new Error(`ENOENT: no such file ${p}`)
        },
      }
      const { readFile, run } = readAt("/secret/place/key.pem", missing)
      expect(run).toThrow("GITHUB_APP_PRIVATE_KEY_PATH: file not found")
      expect(readFile).not.toHaveBeenCalled()
      try {
        run()
      } catch (e) {
        expect((e as Error).message).not.toContain("secret")
        expect((e as Error).message).not.toContain("ENOENT")
      }
    })

    it("fails without the path when reading the file throws (EACCES, EISDIR)", () => {
      const readFile = vi.fn(() => {
        throw new Error("EACCES: permission denied, open '/secret/place/key.pem'")
      })
      const run = () => readPrivateKey({ GITHUB_APP_PRIVATE_KEY_PATH: "/secret/place/key.pem" }, readFile, deps)
      expect(run).toThrow("GITHUB_APP_PRIVATE_KEY_PATH: file not readable")
      try {
        run()
      } catch (e) {
        expect((e as Error).message).not.toContain("secret")
        expect((e as Error).message).not.toContain("EACCES")
      }
    })

    it("throws without the path when no package.json is found up from cwd", () => {
      const cwd = vi.spyOn(process, "cwd").mockReturnValue("/nonexistent-root-dir/a/b")
      try {
        const run = () => readPrivateKey({ GITHUB_APP_PRIVATE_KEY_PATH: "/x/key.pem" }, vi.fn(), { realpath: (p) => p })
        expect(run).toThrow("GITHUB_APP_PRIVATE_KEY_PATH: project root not found")
      } finally {
        cwd.mockRestore()
      }
    })

    it("uses the project root found from cwd by default (key inside the repo is rejected)", () => {
      const inside = join(process.cwd(), "some", "key-file")
      const readFile = vi.fn()
      expect(() => readPrivateKey({ GITHUB_APP_PRIVATE_KEY_PATH: inside }, readFile, { realpath: (p) => p })).toThrow(
        /outside the project/,
      )
      expect(readFile).not.toHaveBeenCalled()
    })

    it("does not leak the key when the file is not a PEM", () => {
      const run = () =>
        readPrivateKey({ GITHUB_APP_PRIVATE_KEY_PATH: "/x/key.pem" }, () => "super-secret-value", deps)
      expect(run).toThrow("not in PEM format")
      try {
        run()
      } catch (e) {
        expect((e as Error).message).not.toContain("super-secret-value")
        expect((e as Error).message).not.toContain("/x/key.pem")
      }
    })
  })

  it("throws without leaking the value when neither is set or the value is not a PEM", () => {
    expect(() => readPrivateKey({}, vi.fn())).toThrow(/GITHUB_APP_PRIVATE_KEY/)
    try {
      readPrivateKey({ GITHUB_APP_PRIVATE_KEY: "super-secret-value" })
      expect.unreachable()
    } catch (e) {
      expect((e as Error).message).not.toContain("super-secret-value")
    }
  })
})
