/** A grade run is "counted" if it is the last counted one or older (same run id: same or lower attempt). */
export function isRunCounted(last: { id: number | null; attempt: number | null }, run: { id: number; attempt: number }): boolean {
  if (last.id === null) return false
  if (run.id !== last.id) return run.id < last.id
  return run.attempt <= (last.attempt ?? 0)
}
