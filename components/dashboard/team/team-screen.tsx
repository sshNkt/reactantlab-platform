import Link from "next/link"
import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { copy, dashboardCopy } from "@/lib/copy"
import type { MockNote } from "@/lib/mock"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { MemoryNotes } from "./memory-notes"

const { team } = dashboardCopy

export function TeamScreen({ notes }: { notes: ReadonlyArray<MockNote> }) {
  return (
    <div className="flex flex-col gap-6">
      <PageTitle>{dashboardCopy.nav.team}</PageTitle>
      <p className="max-w-prose text-body text-ink-muted">{team.explainer}</p>
      <ul className="grid gap-4 lg:grid-cols-3">
        {copy.team.members.map((member) => (
          <li key={member.persona}>
            <article
              aria-labelledby={`member-${member.persona}`}
              className="flex h-full flex-col gap-4 rounded-lg border border-border bg-surface p-4"
            >
              <div className="flex items-start gap-3">
                <PersonaAvatar persona={member.persona} name={member.name} />
                <div className="flex min-w-0 flex-col">
                  <h2 id={`member-${member.persona}`} className="text-h3 text-ink">
                    {member.name}
                  </h2>
                  <p className="text-body-sm text-ink-muted">{member.role}</p>
                </div>
              </div>
              <p className="text-body text-ink">{member.text}</p>
              {member.persona === "kai" ? (
                <Link href="/app/ticket" className="self-start rounded-sm text-body-sm text-primary underline-offset-4 hover:underline">
                  {team.askKai}
                </Link>
              ) : null}
              <div className="flex flex-col gap-3 border-t border-border pt-4">
                <h3 className="text-caption text-ink-muted">{team.remembers}</h3>
                <MemoryNotes notes={notes.filter((note) => note.persona === member.persona)} />
              </div>
            </article>
          </li>
        ))}
      </ul>
    </div>
  )
}
