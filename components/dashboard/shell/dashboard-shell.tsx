import Link from "next/link"
import type { ReactNode } from "react"
import { copy, dashboardCopy } from "@/lib/copy"
import { getDashboardSession } from "@/lib/dashboard/session"
import { UserAvatar } from "@/components/dashboard/shared/user-avatar"
import { MobileMenu } from "./mobile-menu"
import { NavLinks } from "./nav-links"

/** Header, sidebar and content frame. Loads the profile once; pages reuse it through the cache. */
export async function DashboardShell({ children }: { children: ReactNode }) {
  const session = await getDashboardSession()
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 border-b border-border bg-bg">
        <div className="page-container flex h-14 items-center gap-3">
          <MobileMenu />
          <Link href="/app" className="rounded-sm text-h3 text-ink">
            {copy.siteName}
          </Link>
          <Link
            href="/app/settings"
            aria-label={dashboardCopy.nav.accountSettings}
            className="ml-auto flex size-10 items-center justify-center rounded-full"
          >
            <UserAvatar login={session.login} url={session.avatarUrl} />
          </Link>
        </div>
      </header>
      <div className="page-container flex gap-8">
        <aside className="sticky top-14 hidden h-fit w-56 shrink-0 py-6 lg:block">
          <NavLinks />
        </aside>
        <main className="min-w-0 flex-1 py-6 lg:py-8">{children}</main>
      </div>
    </div>
  )
}
