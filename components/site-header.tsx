import Link from "next/link"

import { buttonVariants } from "@/components/ui/button"
import { copy } from "@/lib/copy"

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-50 border-b border-border bg-bg/80 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-page items-center justify-between px-4 sm:px-8">
        <Link
          href="/"
          className="rounded-sm text-h3 font-semibold text-ink"
        >
          {copy.siteName}
        </Link>
        {/* Target #waitlist (block 12 form) does not exist yet. */}
        <a href="#waitlist" className={buttonVariants()}>
          {copy.header.joinBeta}
        </a>
      </div>
    </header>
  )
}
