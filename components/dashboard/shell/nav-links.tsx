"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { dashboardCopy } from "@/lib/copy"
import { cn } from "@/lib/utils"
import { NAV_ITEMS } from "./nav-items"

function isActive(pathname: string, href: string): boolean {
  return href === "/app" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`)
}

/** The dashboard navigation: the active entry carries aria-current="page". */
export function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname()
  return (
    <nav aria-label={dashboardCopy.nav.label}>
      <ul className="flex flex-col gap-1">
        {NAV_ITEMS.map(({ href, label, Icon }) => {
          const active = isActive(pathname, href)
          return (
            <li key={href}>
              <Link
                href={href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-10 items-center gap-3 rounded-sm px-3 text-body-sm transition-[background-color,color] duration-150 ease-out motion-reduce:transition-none",
                  active ? "bg-surface-raised text-primary" : "text-ink-muted hover:bg-surface-raised hover:text-ink"
                )}
              >
                <Icon aria-hidden="true" strokeWidth={1.5} className="size-5 shrink-0" />
                {label}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
