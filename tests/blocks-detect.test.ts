import { describe, expect, it } from "vitest"
import { decideBlock, filesOutside, matchesMask } from "@/lib/tickets/blocks"
import type { PullFile, PullFiles } from "@/lib/tickets/github"
import { scanSecrets, secretRuleByName, secretRuleInPatch } from "@/lib/tickets/secrets"
import { FAKE, addedPatch } from "./stubs/fake-secrets"

const file = (path: string, over: Partial<PullFile> = {}): PullFile => ({ path, previousPath: null, status: "modified", changes: 1, patch: null, ...over })
const listing = (files: PullFile[], truncated = false): PullFiles => ({
  paths: files.flatMap((f) => (f.previousPath ? [f.path, f.previousPath] : [f.path])),
  files,
  truncated,
})

describe("secret rules by content (added lines only)", () => {
  it.each([
    ["aws_access_key", () => `const k = "${FAKE.aws()}"`],
    ["github_token", () => `token = ${FAKE.github()}`],
    ["github_token", () => `token = ${FAKE.githubPat()}`],
    ["slack_token", () => FAKE.slack()],
    ["stripe_key", () => `STRIPE=${FAKE.stripe()}`],
    ["google_api_key", () => `key: ${FAKE.google()}`],
    ["anthropic_key", () => `ANTHROPIC=${FAKE.anthropic()}`],
    ["openai_key", () => `OPENAI=${FAKE.openai()}`],
    ["openai_key", () => `OPENAI=${FAKE.openaiProject()}`],
    ["private_key", () => FAKE.privateKey()],
    ["aws_access_key", () => `AWS_KEY=${FAKE.awsTemp()}`],
    ["stripe_key", () => `STRIPE=${FAKE.stripeTest()}`],
    ["stripe_key", () => `STRIPE=${FAKE.stripeRestrictedTest()}`],
    ["openai_key", () => `OPENAI=${FAKE.openaiServiceAccount()}`],
    ["openai_key", () => `OPENAI=${FAKE.openaiAdmin()}`],
    ["private_key", () => FAKE.pgpPrivateKey()],
  ])("%s", (rule, line) => {
    expect(secretRuleInPatch(addedPatch(line()))).toBe(rule)
  })

  it("a secret on a context or removed line is not an added secret", () => {
    const patch = ["@@ -1,3 +1,2 @@", ` const a = "${FAKE.aws()}"`, `-const b = "${FAKE.github()}"`, "+const c = 1"].join("\n")
    expect(secretRuleInPatch(patch)).toBeNull()
  })

  it("a hunk header that looks like a key is not an added line", () => {
    expect(secretRuleInPatch(`@@ -1 +1 @@ ${FAKE.aws()}\n+ok`)).toBeNull()
  })

  it("ordinary code, a password assignment and look-alikes are not secrets", () => {
    for (const line of ['const password = "hunter2"', "const task-list = 1", `// ${"AKIA"}short`, "sk-short", "ghp_tooshort", "const x = process.env.OPENAI_API_KEY"]) {
      expect(secretRuleInPatch(addedPatch(line))).toBeNull()
    }
  })

  it("`task-` followed by a long word is not an OpenAI key (the sk- must start a word)", () => {
    expect(secretRuleInPatch(addedPatch(`task-${"a".repeat(40)}`))).toBeNull()
  })
})

describe("OpenAI-looking words that are not keys", () => {
  it.each([
    "sk-learn-tutorial-for-beginners-2024",
    "see https://example.com/sk-learn-tutorial-for-beginners-2024-and-more-words",
    "/sk-learn-tutorial-for-beginners-2024-and-more-words",
    ".sk-button-primary-large-with-a-very-long-class-name-here",
    "slug: my-sk-" + "learn-tutorial-for-beginners-2024-and-more-words",
    "task-" + "a".repeat(60),
    "sk-" + "abcdefgh-".repeat(8),
    "sk-" + "a".repeat(47),
  ])("%s", (line) => {
    expect(secretRuleInPatch(addedPatch(line))).toBeNull()
  })
  it("the real formats are still caught, built at run time", () => {
    for (const key of [FAKE.openai(), FAKE.openaiProject(), FAKE.openaiServiceAccount(), FAKE.openaiAdmin()]) {
      expect(secretRuleInPatch(addedPatch(`k = "${key}"`))).toBe("openai_key")
    }
    expect(secretRuleInPatch(addedPatch(FAKE.anthropic()))).toBe("anthropic_key")
  })
})

describe("secret rules by file name", () => {
  it.each([".env", ".env.local", "apps/web/.env.production", "certs/server.pem", "id_rsa.key", "ENV/.ENV.local"])("%s is a secret file", (path) => {
    expect(secretRuleByName(path)).not.toBeNull()
  })
  it.each([".env.example", "web/.env.sample", "x/.env.template", "src/env.ts", "keyboard.ts", "docs/pem.md", "monkey.keys"])("%s is not", (path) => {
    expect(secretRuleByName(path)).toBeNull()
  })

  it("works without a patch; a deleted file is not a secret; a rename counts by the new name", () => {
    const scan = scanSecrets([file(".env", { status: "added" }), file("old/.env", { status: "removed" }), file("config/prod.pem", { status: "renamed", previousPath: "config/prod.txt" })])
    expect(scan.findings.map((f) => f.path)).toEqual([".env", "config/prod.pem"])
  })
})

describe("scanSecrets", () => {
  it("returns only the path and the rule: the value of the key is nowhere in the result", () => {
    const key = FAKE.github()
    const scan = scanSecrets([file("src/a.ts", { patch: addedPatch(`const t = "${key}"`) })])
    expect(scan.findings).toEqual([{ path: "src/a.ts", rule: "github_token" }])
    expect(JSON.stringify(scan)).not.toContain(key)
    expect(JSON.stringify(scan)).not.toContain(key.slice(0, 12))
  })

  it("a file without a patch (too large or binary) is skipped without a block and counted; no changes = nothing to read", () => {
    const scan = scanSecrets([file("big.js", { patch: null, changes: 5000 }), file("img.png", { patch: null, changes: 0 })])
    expect(scan).toEqual({ findings: [], skipped: 1 })
  })

  it("one finding per file", () => {
    const scan = scanSecrets([file("a.ts", { patch: addedPatch(FAKE.aws(), FAKE.github()) })])
    expect(scan.findings).toHaveLength(1)
  })
})

describe("masks", () => {
  it("`*` stays inside one folder, `**` goes any depth", () => {
    expect(matchesMask("lib/a.ts", "lib/*.ts")).toBe(true)
    expect(matchesMask("lib/sub/a.ts", "lib/*.ts")).toBe(false)
    expect(matchesMask("lib/sub/deep/a.ts", "lib/**")).toBe(true)
    expect(matchesMask("components/a/b/c.tsx", "components/**")).toBe(true)
    expect(matchesMask("xcomponents/a.tsx", "components/**")).toBe(false)
    expect(matchesMask("lib/axts", "lib/*.ts")).toBe(false) // the dot is a dot
  })
  it("special characters of the path are not regular expressions", () => {
    expect(matchesMask("app/(group)/page.tsx", "app/(group)/**")).toBe(true)
    expect(matchesMask("app/[id]/page.tsx", "app/[id]/**")).toBe(true)
  })
})

describe("filesOutside", () => {
  const masks = ["app/services/**", "lib/*.ts"]
  it("counts files outside all masks, once each; the files that tests_or_ci handles are not counted", () => {
    const files = [file("app/services/page.tsx"), file("README.md"), file("README.md"), file("docs/a.md"), file("tests/x.ts"), file(".github/w.yml"), file("package.json"), file("package-lock.json")]
    expect(filesOutside(files, masks)).toEqual(["README.md", "docs/a.md"])
  })
  it("a nested package.json is outside (only the root one is skipped)", () => {
    expect(filesOutside([file("docs/package.json")], masks)).toEqual(["docs/package.json"])
  })
})

describe("decideBlock: order and limits", () => {
  const scope = ["app/services/**"]
  const four = ["a.md", "b.md", "c.md", "d.md"].map((p) => file(p))

  it("no scope: no check outside the ticket (Kai's ticket), a secret is still found", () => {
    expect(decideBlock(listing(four), null, 3).block).toBeNull()
    const withSecret = [...four, file("src/k.ts", { patch: addedPatch(FAKE.aws()) })]
    expect(decideBlock(listing(withSecret), null, 3).block).toMatchObject({ reason: "secret_in_code" })
  })

  it("the limit: at the limit passes, above it blocks, with the count and the paths", () => {
    expect(decideBlock(listing(four.slice(0, 3)), scope, 3).block).toBeNull()
    expect(decideBlock(listing(four), scope, 3).block).toEqual({ reason: "diff_outside_ticket", detail: { paths: ["a.md", "b.md", "c.md", "d.md"], count: 4, limit: 3 } })
    expect(decideBlock(listing(four.slice(0, 1)), scope, 0).block).toMatchObject({ reason: "diff_outside_ticket" })
  })

  it("a rename counts once, a deletion counts", () => {
    const renamed = file("new/a.md", { status: "renamed", previousPath: "old/a.md" })
    const removed = file("gone.md", { status: "removed" })
    // the renamed file is ONE file (its old path is not counted), the deleted one is counted: 3 files, limit 3 passes
    expect(decideBlock(listing([renamed, removed, file("x.md")]), scope, 3).block).toBeNull()
    expect(decideBlock(listing([renamed, removed, file("x.md")]), scope, 2).block).toMatchObject({ detail: { count: 3, paths: ["new/a.md", "gone.md", "x.md"] } })
  })

  it("order: secret, then tests or CI, then outside the ticket", () => {
    const secret = file("src/k.ts", { patch: addedPatch(FAKE.stripe()) })
    const ci = file(".github/workflows/grade.yml")
    expect(decideBlock(listing([...four, ci, secret]), scope, 3).block?.reason).toBe("secret_in_code")
    expect(decideBlock(listing([...four, ci]), scope, 3).block?.reason).toBe("tests_or_ci_modified")
    expect(decideBlock(listing(four), scope, 3).block?.reason).toBe("diff_outside_ticket")
  })

  it("a secret in the file that tests_or_ci watches is still a secret first", () => {
    const secretInTests = file("tests/a.test.ts", { patch: addedPatch(FAKE.github()) })
    expect(decideBlock(listing([secretInTests]), scope, 3).block?.reason).toBe("secret_in_code")
  })

  it("a cut list of files is a tests_or_ci block unless a secret was found in the part that was read", () => {
    expect(decideBlock(listing([file("a.md")], true), scope, 3).block?.reason).toBe("tests_or_ci_modified")
    expect(decideBlock(listing([file("a.ts", { patch: addedPatch(FAKE.aws()) })], true), scope, 3).block?.reason).toBe("secret_in_code")
  })

  it("the detail of a secret holds paths only; many files are cut to 20 but counted", () => {
    const many = Array.from({ length: 25 }, (_, i) => file(`k/${i}.pem`, { status: "added" }))
    const { block } = decideBlock(listing(many), scope, 3)
    expect(block?.detail?.paths).toHaveLength(20)
    expect(block?.detail).toMatchObject({ count: 25, limit: null })
  })

  it("reports the files it could not read, once", () => {
    expect(decideBlock(listing([file("big.js", { changes: 900, patch: null })]), scope, 3)).toEqual({ block: null, scanSkipped: 1 })
  })
})
