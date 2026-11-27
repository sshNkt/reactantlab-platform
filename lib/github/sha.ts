/** A git object id as GitHub sends it: 40 hex characters (SHA-1) or 64 (SHA-256). Lowercase only. */
export const REAL_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/
