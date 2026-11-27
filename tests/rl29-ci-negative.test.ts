import { expect, test } from "vitest"

// RL-29 negative check: must fail in CI. Never merge.
test("RL-29 CI negative check fails on purpose", () => {
  expect(1).toBe(2)
})
