import { logError } from "@/lib/tickets/errors"
import { withTimeout } from "./with-timeout"

/**
 * Runs a reconcile for a screen without ever throwing: a failure (the GitHub rate limit included) is logged as a code and a status,
 * and the page shows the stored state. The rejection is handled before `defer` (Next.js `after`) and the wait see it. The wait is
 * limited to `waitMs`; the work itself goes on and is kept alive by `defer`.
 */
export async function guardedReconcile(start: () => Promise<unknown>, defer: (task: () => Promise<unknown>) => void, waitMs: number): Promise<void> {
  try {
    const pending = start().then(
      () => undefined,
      (error: unknown) => logError("dashboard reconcile", error),
    )
    defer(() => pending)
    await withTimeout(pending, waitMs, undefined)
  } catch (error) {
    logError("dashboard reconcile", error)
  }
}
