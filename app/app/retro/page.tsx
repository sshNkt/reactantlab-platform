import { mockRetro } from "@/lib/mock"
import { RetroScreen } from "@/components/dashboard/retro/retro-screen"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

export default function RetroPage() {
  return <RetroScreen data={mockRetro} />
}
