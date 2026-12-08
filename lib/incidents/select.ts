import type { UnsentCandidate } from "./types"

/**
 * The fair choice of the incidents a cron call sends (RL-17 audit S1). Candidates come oldest first. Round 1 takes the oldest of every
 * repository, round 2 the second of every repository, and so on, until `limit` is reached, so one noisy repository cannot fill the batch.
 * Inside a round a `by_student` incident goes first, then the older one. Pure: no clock, no input is changed.
 */
export function pickFairly(candidates: readonly UnsentCandidate[], limit: number): string[] {
  const queues = new Map<number, UnsentCandidate[]>()
  for (const c of [...candidates].sort((a, b) => a.created_at - b.created_at)) {
    const queue = queues.get(c.repo_id)
    if (queue) queue.push(c)
    else queues.set(c.repo_id, [c])
  }
  const picked: string[] = []
  const max = Math.max(0, Math.floor(limit))
  for (let round = 0; picked.length < max; round++) {
    const layer = [...queues.values()].map((q) => q[round]).filter((c): c is UnsentCandidate => c !== undefined)
    if (layer.length === 0) break
    layer.sort((a, b) => Number(b.by_student) - Number(a.by_student) || a.created_at - b.created_at)
    for (const c of layer) {
      if (picked.length >= max) break
      picked.push(c.id)
    }
  }
  return picked
}
