import { Suspense } from "react"
import Image from "next/image"
import { redirect } from "next/navigation"
import { CircleCheck, Clock } from "lucide-react"
import { Button } from "@/components/ui/button"
import { createClient } from "@/lib/supabase/server"
import { signOut } from "@/app/auth/actions"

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
    .select("github_login, avatar_url, access_status")
    .eq("id", user.id)
    .maybeSingle()
  if (!profile) redirect("/login?error=profile")

  return (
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
