/**
 * Fake keys for the tests of RL-30. Every one is assembled from pieces at run time, so that no key-shaped string stands in the source
 * (gitleaks, the pre-commit hook and the CI check, must not fire on the tests). None of them is a real key.
 */
const pad = (n: number, ch = "a"): string => ch.repeat(n)

export const FAKE = {
  aws: () => ["AKIA", "IOSFODNN7", "EXAMPLE"].join(""),
  github: () => ["gh", "p_", pad(36, "b")].join(""),
  githubPat: () => ["github", "_pat_", pad(30, "c")].join(""),
  slack: () => ["xo", "xb-", "1234567890", "-abcdefghij"].join(""),
  stripe: () => ["sk", "_live_", pad(24, "d")].join(""),
  google: () => ["AI", "za", pad(35, "e")].join(""),
  anthropic: () => ["sk", "-ant-", pad(30, "f")].join(""),
  openai: () => ["sk", "-", pad(48, "g")].join(""),
  openaiProject: () => ["sk", "-proj-", pad(40, "h")].join(""),
  awsTemp: () => ["AS", "IA", "IOSFODNN7", "EXAMPLE"].join(""),
  stripeTest: () => ["sk", "_test_", pad(24, "d")].join(""),
  stripeRestrictedTest: () => ["rk", "_test_", pad(24, "d")].join(""),
  openaiServiceAccount: () => ["sk", "-svcacct-", pad(40, "i")].join(""),
  openaiAdmin: () => ["sk", "-admin-", pad(40, "j")].join(""),
  pgpPrivateKey: () => ["-----BEGIN ", "PGP PRIVATE", " KEY BLOCK-----"].join(""),
  privateKey: () => ["-----BEGIN ", "RSA PRIVATE", " KEY-----"].join(""),
} as const

/** A patch as GitHub returns it: hunk header, a context line, and the given lines as added ones. */
export const addedPatch = (...lines: string[]): string => ["@@ -1,2 +1,3 @@", " const a = 1", ...lines.map((l) => `+${l}`)].join("\n")
