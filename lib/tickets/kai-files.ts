import "server-only"
import { readFile } from "node:fs/promises"
import path from "node:path"
import type { KaiFile } from "./kai-github"

/** Folder of Kai's change in this repository: the files are an exact copy of commit faa35e6 of the Slotly reference (v4), not code of the platform. */
export const KAI_FILES_DIR = "content/slotly/kai-cancel-booking"

/** Paths in the student's repository (= paths under `KAI_FILES_DIR`). The folder holds exactly these files (tests/kai-files.test.ts). */
export const KAI_FILE_PATHS: readonly string[] = [
  "app/api/bookings/[id]/cancel/route.ts",
  "app/my-bookings/[id]/page.tsx",
  "components/account/CancelBookingButton.tsx",
  "lib/cancel-booking.ts",
]

/** Reads the files from disk (`outputFileTracingIncludes` in next.config.ts puts the folder into the server bundles that need it). */
export async function loadKaiFiles(): Promise<KaiFile[]> {
  const root = path.join(process.cwd(), KAI_FILES_DIR)
  return Promise.all(KAI_FILE_PATHS.map(async (p) => ({ path: p, content: await readFile(path.join(root, p), "utf8") })))
}
