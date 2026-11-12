import Link from "next/link"

import { MobileNav } from "@/components/landing/mobile-nav"
import { buttonVariants } from "@/components/ui/button"
import { copy } from "@/lib/copy"

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-50 border-b border-border bg-bg/80 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-page items-center gap-6 px-4 sm:px-8">
        <Link href="/" className="rounded-sm text-h3 text-ink">
          {copy.siteName}
        </Link>
        <nav aria-label={copy.header.mainNav} className="hidden lg:block">
          <ul className="flex items-center gap-6">
            {copy.header.nav.map((link) => (
              <li key={link.href}>
                <a
                  href={link.href}
                  className="rounded-sm text-body-sm text-ink-muted transition-[color] duration-150 ease-out hover:text-ink"
                >
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <a href="#join" className={buttonVariants()}>
            {copy.header.joinBeta}
          </a>
          <MobileNav />
        </div>
      </div>
    </header>
  )
}
