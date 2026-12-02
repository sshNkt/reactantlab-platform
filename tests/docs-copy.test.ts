import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

/**
 * `content/slotly/docs/` is a byte-for-byte copy of `docs/` of the Slotly template (reactantlab-dev/slotly-template, tag v0 of the reference).
 * The constants are git blob SHA-1 of the template files. When the template is updated, the copy and these hashes change in one commit.
 * No network: the hash is computed locally ("blob <length>\0" + bytes).
 */
const FILES = ["product-brief", "screens", "api", "data-model", "conventions"] as const
// Same order as FILES.
const BLOB_SHA = [
  "823ca3034383cacf3ca026dd8137afd761f3ce87",
  "6a71a773414dde8f82fc6b0cb7cbd9165e341075",
  "f7a9881285502b8967c767edd81d01567182db24",
  "f5ffa8468382025560dcba0531d1a427ac2cb5bf",
  "d925a1ce0fdc0acc7e985317fda27eb5bbc8de2d",
] as const

const gitBlobSha = (bytes: Buffer) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex")

describe("content/slotly/docs", () => {
  FILES.forEach((name, i) => {
    const sha = BLOB_SHA[i]
    it(`${name}.md matches the template (git blob SHA)`, () => {
      expect(gitBlobSha(readFileSync(join(process.cwd(), "content/slotly/docs", `${name}.md`)))).toBe(sha)
    })
  })
})
