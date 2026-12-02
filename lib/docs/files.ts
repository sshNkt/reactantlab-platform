import "server-only"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { dashboardCopy } from "@/lib/copy"

/**
 * The five docs of the Slotly template, a byte-for-byte copy of `docs/` of reactantlab-dev/slotly-template (tag v0 of the reference).
 * They are read from disk, never from GitHub; `outputFileTracingIncludes` in next.config.ts puts the folder into the bundle of `/app/**`.
 * https://nextjs.org/docs/app/api-reference/config/next-config-js/output#caveats
 */
export const DOCS_DIR = "content/slotly/docs"

export async function loadDocs(): Promise<Record<string, string>> {
  const root = path.join(process.cwd(), DOCS_DIR)
  const entries = await Promise.all(
    dashboardCopy.project.tabs.map(async (tab) => [tab.value, await readFile(path.join(root, `${tab.value}.md`), "utf8")] as const),
  )
  return Object.fromEntries(entries)
}
