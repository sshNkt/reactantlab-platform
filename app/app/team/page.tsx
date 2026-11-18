import { TeamScreen } from "@/components/dashboard/team/team-screen"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

/** Memory notes are not written yet (RL-13): every teammate shows the empty state. */
export default function TeamPage() {
  return <TeamScreen notes={[]} />
}
