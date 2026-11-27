import { LEASE_SECONDS } from "./config"
import type { ReviewDeps } from "./types"

export const nowOf = (deps: Pick<ReviewDeps, "now">): Date => deps.now?.() ?? new Date()

/** The end of a fresh lease from now, as the ISO string of the column lease_until. */
export const leaseEnd = (deps: Pick<ReviewDeps, "now">): string => new Date(nowOf(deps).getTime() + LEASE_SECONDS * 1000).toISOString()
