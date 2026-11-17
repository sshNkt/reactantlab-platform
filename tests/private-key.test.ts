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

  it("falls back to the file at GITHUB_APP_PRIVATE_KEY_PATH", () => {
    const readFile = vi.fn(() => PEM + "\n")
    expect(readPrivateKey({ GITHUB_APP_PRIVATE_KEY_PATH: "./key.pem" }, readFile)).toBe(PEM)
    expect(readFile).toHaveBeenCalledWith("./key.pem")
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
