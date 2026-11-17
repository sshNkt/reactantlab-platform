const UNITS: ReadonlyArray<{ unit: Intl.RelativeTimeFormatUnit; ms: number }> = [
  { unit: "day", ms: 86_400_000 },
  { unit: "hour", ms: 3_600_000 },
  { unit: "minute", ms: 60_000 },
]

/**
 * "5 minutes ago", "yesterday". `now` is passed in (pure function, no clock access) so
 * prerendered pages and tests stay deterministic.
 */
export function formatRelativeTime(from: Date | string | number, now: Date | number, locale = "en"): string {
  const diff = new Date(from).getTime() - new Date(now).getTime()
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
  const abs = Math.abs(diff)
  for (const { unit, ms } of UNITS) {
    if (abs >= ms) return formatter.format(Math.trunc(diff / ms), unit)
  }
  return formatter.format(0, "minute")
}
