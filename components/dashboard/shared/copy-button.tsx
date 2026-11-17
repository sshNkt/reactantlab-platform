"use client"

import { Check, Copy } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { dashboardCopy } from "@/lib/copy"

const COPIED_MS = 2000

/** Copies `value` to the clipboard; the label reads Copy, then Copied for a moment. */
export function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      return // clipboard blocked: stay on "Copy"
    }
    setCopied(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), COPIED_MS)
  }

  const Icon = copied ? Check : Copy
  return (
    <Button type="button" variant="secondary" size="sm" onClick={onCopy}>
      <Icon aria-hidden="true" strokeWidth={1.5} />
      <span aria-live="polite">{copied ? dashboardCopy.ticket.copied : dashboardCopy.ticket.copy}</span>
    </Button>
  )
}
