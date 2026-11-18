export type Obj = Record<string, unknown>
export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v)
export const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null)
/** Ids, numbers and attempts of GitHub objects (repository id, PR number, run id, run attempt): whole numbers from 1; 0, negatives and fractions are not valid. */
export const int = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 1 ? v : null)
export const obj = (v: unknown): Obj => (isObj(v) ? v : {})
