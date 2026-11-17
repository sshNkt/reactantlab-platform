"use client"

import { Menu, X } from "lucide-react"
import { useRef, useState } from "react"
import { signOut } from "@/app/auth/actions"
import { Button } from "@/components/ui/button"
import { dashboardCopy } from "@/lib/copy"
import { NavLinks } from "./nav-links"

/**
 * Below lg the navigation lives in a native modal <dialog>: the browser traps focus,
 * Esc closes it and focus returns to the opener.
 */
export function MobileMenu() {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)

  const show = () => {
    dialogRef.current?.showModal()
    setOpen(true)
  }
  const hide = () => dialogRef.current?.close()

  return (
    <div className="lg:hidden">
      <Button
        variant="ghost"
        size="icon"
        className="size-10"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={dashboardCopy.nav.openMenu}
        title={dashboardCopy.nav.openMenu}
        onClick={show}
      >
        <Menu aria-hidden="true" strokeWidth={1.5} />
      </Button>
      <dialog
        ref={dialogRef}
        aria-label={dashboardCopy.nav.label}
        onClose={() => setOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) hide()
        }}
        className="m-0 mr-auto h-dvh max-h-none w-72 max-w-full border-r border-border bg-bg p-0 text-ink shadow-popover backdrop:bg-bg/80"
      >
        <div className="flex flex-col gap-4 p-4">
          <Button variant="ghost" size="icon" className="size-10 self-end" aria-label={dashboardCopy.nav.closeMenu} title={dashboardCopy.nav.closeMenu} onClick={hide}>
            <X aria-hidden="true" strokeWidth={1.5} />
          </Button>
          <NavLinks onNavigate={hide} />
          <form action={signOut}>
            <Button type="submit" variant="secondary" className="w-full">
              {dashboardCopy.nav.signOut}
            </Button>
          </form>
        </div>
      </dialog>
    </div>
  )
}
