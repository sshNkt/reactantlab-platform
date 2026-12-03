import { Suspense } from "react"
import { redirect } from "next/navigation"
import { connection } from "next/server"
import { Clock } from "lucide-react"
import { signOut } from "@/app/auth/actions"
import { Button } from "@/components/ui/button"
import { copy, dashboardCopy } from "@/lib/copy"
import { createClient } from "@/lib/supabase/server"
import { RetryDeletionButton } from "./retry-button"

/**
 * RL-16: the screen of a user whose deletion was confirmed but did not finish. Outside the dashboard shell (the shell and every page
 * send a marked user here). Not marked -> /app; no session -> /login.
 */
async function Deleting() {
  await connection()
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  const { data: profile } = await supabase.from("users").select("deletion_started_at").eq("id", user.id).maybeSingle()
  if (!profile) redirect("/login")
  if (profile.deletion_started_at === null) redirect("/app")

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-4">
      <h1 className="text-h1 text-ink">{copy.siteName}</h1>
      <div className="flex max-w-prose flex-col gap-4 rounded-md border border-border bg-surface p-4">
        <p role="status" className="flex items-start gap-2 text-body-sm text-ink">
          <Clock aria-hidden="true" strokeWidth={1.5} className="mt-0.5 size-4 shrink-0 text-warning" />
          {dashboardCopy.deleting.still}
        </p>
        <div className="flex flex-wrap items-start gap-3">
          <RetryDeletionButton />
          <form action={signOut}>
            <Button type="submit" variant="secondary">
              {dashboardCopy.deleting.signOut}
            </Button>
          </form>
        </div>
      </div>
    </main>
  )
}

export default function DeletingPage() {
  return (
    <Suspense fallback={null}>
      <Deleting />
    </Suspense>
  )
}
