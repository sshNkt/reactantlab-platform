import { describe, expect, it, vi } from "vitest"
import { GITHUB_ACTIONS_APP_ID, protectMain } from "@/lib/github/repos"

describe("protectMain", () => {
  it("sends checks pinned to GitHub Actions (no contexts), 1 approval, dismiss stale reviews, enforce admins", async () => {
    const request = vi.fn(async () => ({ data: {} }))
    await protectMain({ request } as never, "org", "repo")

    const [route, body] = request.mock.calls[0] as unknown as [string, Record<string, unknown>]
    expect(route).toBe("PUT /repos/{owner}/{repo}/branches/{branch}/protection")
    expect(body).toMatchObject({
      owner: "org",
      repo: "repo",
      branch: "main",
      enforce_admins: true,
      restrictions: null,
      required_status_checks: { strict: false, checks: [{ context: "grade", app_id: 15368 }] },
      required_pull_request_reviews: { required_approving_review_count: 1, dismiss_stale_reviews: true },
    })
    expect(body.required_status_checks).not.toHaveProperty("contexts")
    expect(GITHUB_ACTIONS_APP_ID).toBe(15368)
  })
})
