export type Obj = Record<string, unknown>
export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
export const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null)
export const int = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null)
export const obj = (v: unknown): Obj => (isObj(v) ? v : {})
