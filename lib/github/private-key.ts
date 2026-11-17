import { readFileSync } from "node:fs"
import { resolve } from "node:path"

type Env = Record<string, string | undefined>

function readKeyFile(path: string): string {
  // The path is only known at runtime; the ignore comment keeps Turbopack from tracing the project
  // (and the .pem in it) into the server bundle.
  return readFileSync(/* turbopackIgnore: true */ resolve(path), "utf8")
}

/** Accepts PEM with real newlines or a single line with literal "\n" (typical for env values). */
export function normalizePem(raw: string): string {
  let value = raw.trim()
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    value = value.slice(1, -1)
  }
  return value.replace(/\\n/g, "\n").trim()
}

/**
 * GitHub App private key. Primary: GITHUB_APP_PRIVATE_KEY (PEM contents). Fallback for local work:
 * the file at GITHUB_APP_PRIVATE_KEY_PATH. Error messages never contain the key.
 */
export function readPrivateKey(env: Env = process.env, readFile: (path: string) => string = readKeyFile): string {
  const inline = env.GITHUB_APP_PRIVATE_KEY?.trim()
  const path = env.GITHUB_APP_PRIVATE_KEY_PATH?.trim()
  let pem: string
  if (inline) pem = normalizePem(inline)
  else if (path) pem = normalizePem(readFile(path))
  else throw new Error("Missing environment variable: GITHUB_APP_PRIVATE_KEY (or GITHUB_APP_PRIVATE_KEY_PATH)")
  if (!pem.startsWith("-----BEGIN") || !pem.includes("-----END")) {
    throw new Error("GitHub App private key is not in PEM format")
  }
  return pem
}
