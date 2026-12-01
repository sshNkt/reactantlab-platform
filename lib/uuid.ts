/** Strict textual uuid (8-4-4-4-12 hex digits). One rule for every place that puts an id into a query or a filter string. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value)

/** Keeps only the strict uuids (anything else must never reach a PostgREST filter string). */
export const onlyUuids = (values: readonly string[]): string[] => values.filter(isUuid)
