import { ExternalLink } from "lucide-react"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { dashboardCopy } from "@/lib/copy"
import { CommandLine } from "@/components/dashboard/shared/command-line"

type Props = { commands: ReadonlyArray<{ id: string; command: string }>; codespaceHref: string | null }

/** Collapsed list of git commands with copy buttons, plus the Codespace link. */
export function Commands({ commands, codespaceHref }: Props) {
  return (
    <Accordion className="rounded-md border border-border bg-surface px-4">
      <AccordionItem value="commands" className="border-0">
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
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  )
}
