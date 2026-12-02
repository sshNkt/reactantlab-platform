import { existsSync, readFileSync, realpathSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

type Env = Record<string, string | undefined>

/** Injectable for tests: project root and realpath (both default to the real ones). */
export interface KeyPathDeps {
  root?: string
  realpath?: (path: string) => string
}

function readKeyFile(path: string): string {
  // The path is only known at runtime; the ignore comment keeps Turbopack from tracing the project
  // (and the .pem in it) into the server bundle.
  return readFileSync(/* turbopackIgnore: true */ resolve(path), "utf8")
}

function realpathNative(path: string): string {
  return realpathSync.native(/* turbopackIgnore: true */ path)
}

/** Nearest directory up from cwd that has package.json (so `cd scripts` does not change the root). */
function findProjectRoot(): string {
  const start = process.cwd()
  let dir = start
  for (;;) {
    if (existsSync(/* turbopackIgnore: true */ join(dir, "package.json"))) return dir
    const parent = dirname(dir)
    if (parent === dir) return start
    dir = parent
  }
}

function isInside(root: string, file: string): boolean {
  const rel = relative(root, file)
  if (rel === "") return true
  return !(rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
}

/**
 * Throws (without the path) if the key file is missing or lies inside the project.
 * Returns the checked realpath: the caller must read exactly this path (no symlink swap between check and read).
 */
function assertOutsideProject(path: string, deps: KeyPathDeps): string {
  const realpath = deps.realpath ?? realpathNative
  let root: string
  let file: string
  try {
    root = realpath(deps.root ?? findProjectRoot())
    file = realpath(resolve(path))
  } catch {
    throw new Error("GITHUB_APP_PRIVATE_KEY_PATH: file not found")
  }
  if (isInside(root, file)) {
    throw new Error("GITHUB_APP_PRIVATE_KEY_PATH must point outside the project")
  }
  return file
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
 * the file at GITHUB_APP_PRIVATE_KEY_PATH, which must lie outside the project. Error messages never
 * contain the key or the path.
 */
export function readPrivateKey(
  env: Env = process.env,
  readFile: (path: string) => string = readKeyFile,
  deps: KeyPathDeps = {},
): string {
  const inline = env.GITHUB_APP_PRIVATE_KEY?.trim()
  const path = env.GITHUB_APP_PRIVATE_KEY_PATH?.trim()
  let pem: string
  if (inline) pem = normalizePem(inline)
  else if (path) {
    pem = normalizePem(readFile(assertOutsideProject(path, deps)))
  } else throw new Error("Missing environment variable: GITHUB_APP_PRIVATE_KEY (or GITHUB_APP_PRIVATE_KEY_PATH)")
  if (!pem.startsWith("-----BEGIN") || !pem.includes("-----END")) {
    throw new Error("GitHub App private key is not in PEM format")
  }
  return pem
}
