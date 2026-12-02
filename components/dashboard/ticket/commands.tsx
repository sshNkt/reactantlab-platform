"use client"

import { useEffect, useState } from "react"
import { ExternalLink } from "lucide-react"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { dashboardCopy } from "@/lib/copy"
import { START_OVER_ID } from "@/lib/dashboard/start-over-id"
import type { StartOver } from "@/lib/dashboard/ticket-commands"
import { CommandLine } from "@/components/dashboard/shared/command-line"

type Props = { commands: ReadonlyArray<{ id: string; command: string }>; codespaceHref: string | null; startOver: StartOver }

const ITEM = "commands"
const { startOver: startOverCopy } = dashboardCopy.ticket

/**
 * Collapsed list of git commands with copy buttons, the reset instruction and the Codespace link. The link `#start-over` (from Settings)
 * opens the panel and scrolls to the reset section.
 */
export function Commands({ commands, codespaceHref, startOver }: Props) {
  const [open, setOpen] = useState<string[]>([])

  useEffect(() => {
    if (!startOver) return
    const sync = () => {
      if (window.location.hash !== `#${START_OVER_ID}`) return
      setOpen([ITEM])
      // The panel opens with a height transition: look the section up on the next frame.
      requestAnimationFrame(() => {
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
        document.getElementById(START_OVER_ID)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" })
      })
    }
    sync()
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [startOver])

  return (
    <Accordion value={open} onValueChange={setOpen} className="rounded-md border border-border bg-surface px-4">
      <AccordionItem value={ITEM} className="border-0">
        <AccordionTrigger className="py-3 text-caption text-ink-muted">{dashboardCopy.ticket.commands}</AccordionTrigger>
        <AccordionContent className="flex flex-col gap-2">
          {commands.map(({ id, command }) => (
            <CommandLine key={id} command={command} />
          ))}
          {codespaceHref ? (
            <a
              href={codespaceHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 self-start rounded-sm text-body-sm text-primary underline-offset-4 hover:underline"
            >
              {dashboardCopy.ticket.codespace}
              <ExternalLink aria-hidden="true" strokeWidth={1.5} className="size-4" />
            </a>
          ) : null}
          {startOver ? (
            <section id={START_OVER_ID} aria-labelledby="start-over-title" className="mt-2 flex scroll-mt-20 flex-col gap-2 border-t border-border pt-4">
              <h3 id="start-over-title" className="text-body-sm font-semibold text-ink">
                {startOverCopy.title}
              </h3>
              {startOver.kind === "code_review" ? (
                <p className="text-body-sm text-ink-muted">{startOverCopy.codeReview}</p>
              ) : (
                <>
                  <p className="text-body-sm text-ink-muted">{startOverCopy.explainer}</p>
                  {startOver.commands.map(({ id, command }) => (
                    <CommandLine key={id} command={command} />
                  ))}
                </>
              )}
            </section>
          ) : null}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}
