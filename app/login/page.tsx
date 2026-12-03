import { Suspense } from "react"
import { CircleX } from "lucide-react"
import { redirect } from "next/navigation"
import { Button } from "@/components/ui/button"
import { copy, dashboardCopy } from "@/lib/copy"
import { createClient } from "@/lib/supabase/server"
import { signInWithGitHub } from "@/app/auth/actions"

async function LoginForm() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (user) redirect("/app")

  return (
    <form action={signInWithGitHub}>
      <Button type="submit">Sign in with GitHub</Button>
    </form>
  )
}

const LOGIN_ERRORS = ["auth", "profile"]

async function LoginError({ searchParams }: { searchParams: Promise<{ error?: string | string[] }> }) {
  const { error } = await searchParams
  if (typeof error !== "string" || !LOGIN_ERRORS.includes(error)) return null
  return (
    <p role="alert" className="flex items-center gap-2 text-body-sm text-danger">
      <CircleX aria-hidden="true" className="size-4" />
      Sign-in failed. Try again.
    </p>
  )
}

/** RL-16: `?deleted=1` only switches on a fixed notice; nothing from the URL is printed. */
async function LoginNotice({ searchParams }: { searchParams: Promise<{ deleted?: string | string[] }> }) {
  const { deleted } = await searchParams
  if (deleted !== "1") return null
  return (
    <p role="status" className="text-body-sm text-ink-muted">
      {dashboardCopy.login.deleted}
    </p>
  )
}

export default function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; deleted?: string | string[] }>
}) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 px-4">
      <h1 className="text-h1 text-ink">{copy.siteName}</h1>
      <Suspense fallback={null}>
        <LoginNotice searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={null}>
        <LoginError searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={<div className="h-8" />}>
        <LoginForm />
      </Suspense>
    </main>
  )
}
