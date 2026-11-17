/** "January 12, 2027" from an ISO date (UTC, so server and browser agree). */
export function formatLongDate(iso: string, locale = "en"): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(iso))
}

/** "Jan 12" from an ISO date. */
export function formatShortDate(iso: string, locale = "en"): string {
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(iso))
}
