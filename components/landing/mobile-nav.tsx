"use client"

import Menu from "lucide-react/icons/menu"
import X from "lucide-react/icons/x"
import { useEffect, useId, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { copy } from "@/lib/copy"

/** Below lg the anchor links live in a disclosure menu. */
export function MobileNav() {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false)
        buttonRef.current?.focus()
      }
    }
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener("keydown", onKey)
    document.addEventListener("pointerdown", onPointer)
    return () => {
      document.removeEventListener("keydown", onKey)
      document.removeEventListener("pointerdown", onPointer)
    }
  }, [open])

  const Icon = open ? X : Menu
  return (
    <div ref={rootRef} className="lg:hidden">
      <Button
        ref={buttonRef}
        variant="ghost"
        size="icon"
        className="size-10"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={open ? copy.header.closeMenu : copy.header.openMenu}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon aria-hidden="true" strokeWidth={1.5} />
      </Button>
      <nav
        id={panelId}
        aria-label={copy.header.mainNav}
        hidden={!open}
        className="absolute inset-x-0 top-full border-b border-border bg-bg"
      >
        <ul className="mx-auto flex max-w-page flex-col px-4 py-2 sm:px-8">
          {copy.header.nav.map((link) => (
            <li key={link.href}>
              <a
                href={link.href}
                onClick={() => setOpen(false)}
                className="flex h-10 items-center rounded-sm text-body text-ink-muted transition-[color] duration-150 ease-out hover:text-ink"
              >
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  )
}
