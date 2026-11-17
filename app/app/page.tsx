import { Suspense } from "react"
import Image from "next/image"
import { redirect } from "next/navigation"
import { CircleCheck, Clock } from "lucide-react"
import { Button } from "@/components/ui/button"
import { createClient } from "@/lib/supabase/server"
import { signOut } from "@/app/auth/actions"
import { createAdminClient } from "@/lib/supabase/admin"
import { getInstallationClient } from "@/lib/github/server"
import { createSupabaseStartStore } from "@/lib/projects/store"
import { reconcileInvite } from "@/lib/projects/reconcile"
import type { RunView } from "@/lib/projects/start-project"
import { ProjectCard } from "./project-card"

function AccessStatus({ status }: { status: string }) {
  const isActive = status === "active"
  const Icon = isActive ? CircleCheck : Clock
  return (
    <p
      className={`flex items-center gap-1 font-mono text-mono-sm ${isActive ? "text-success" : "text-warning"}`}
    >
      <Icon aria-hidden="true" className="size-4" />
      {status}
    </p>
  )
}

type ProjectSectionProps = { userId: string; githubId: number; login: string; canStart: boolean }

async function ProjectSection({ userId, githubId, login, canStart }: ProjectSectionProps) {
  const supabase = await createClient()
  // RLS limits this to the user's own runs.
  const { data } = await supabase
    .from("sprint_runs")
    .select("id, repo, repo_id, invite_status, invited_at, invite_checked_at")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle()

  // repo_id is set only when setup finished; a reserved-but-unfinished run shows the start button again.
  let run: RunView | null =
    data?.repo && data.repo_id !== null
      ? {
          id: data.id,
          repo: data.repo,
          repo_id: Number(data.repo_id),
          invite_status: data.invite_status as RunView["invite_status"],
          invited_at: data.invited_at,
          invite_checked_at: data.invite_checked_at,
        }
      : null
  if (run) {
    const current = run
    const store = createSupabaseStartStore(createAdminClient())
    const invite_status = await reconcileInvite(current, { id: githubId, login }, {
      getGh: () => getInstallationClient(),
      setStatus: (status) => store.setInviteStatus(userId, current.repo_id, status),
      markChecked: (at) => store.touchInviteChecked(userId, current.repo_id, at),
    })
    run = { ...current, invite_status }
  }
  return <ProjectCard run={run} canStart={canStart} />
}

async function Profile() {
  const supabase = await createClient()
  // Re-check here: the proxy is only an optimistic check.
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  // RLS limits this to the signed-in user's own row.
  const { data: profile } = await supabase
    .from("users")
    .select("github_id, github_login, avatar_url, access_status")
    .eq("id", user.id)
    .maybeSingle()
  if (!profile) redirect("/login?error=profile")

  return (
    <div className="flex flex-col gap-6">
      <section className="flex items-center gap-4 rounded-md border border-border bg-surface p-4">
        {profile.avatar_url ? (
          <Image
            src={profile.avatar_url}
            alt=""
            width={32}
            height={32}
            className="size-8 rounded-full border border-border"
          />
        ) : (
          <span
            aria-hidden="true"
            className="flex size-8 items-center justify-center rounded-full bg-surface-raised text-caption text-ink"
          >
            {profile.github_login.charAt(0).toUpperCase()}
          </span>
        )}
        <div className="flex min-w-0 flex-col">
          <h1 className="truncate font-mono text-mono text-ink">{profile.github_login}</h1>
          <AccessStatus status={profile.access_status} />
        </div>
        <form action={signOut} className="ml-auto">
          <Button type="submit" variant="secondary">
            Sign out
          </Button>
        </form>
      </section>
      <Suspense fallback={null}>
        <ProjectSection
          userId={user.id}
          githubId={Number(profile.github_id)}
          login={profile.github_login}
          canStart={profile.access_status === "active"}
        />
      </Suspense>
    </div>
  )
}

export default function AppPage() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-prose flex-col justify-center px-4 py-8">
      <Suspense fallback={<div className="h-24 rounded-md border border-border bg-surface" />}>
        <Profile />
      </Suspense>
    </main>
  )
}
