import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { Reveal } from "@/components/landing/Reveal"
import { copy } from "@/lib/copy"
import { cn } from "@/lib/utils"

const PERSONA_DOT = {
  ana: "bg-persona-ana",
  kai: "bg-persona-kai",
  noor: "bg-persona-noor",
} as const

export function Team() {
  const { team } = copy
  return (
    <section
      id="team"
      aria-labelledby="team-title"
      className="border-t border-border py-6 lg:py-8"
    >
      <Reveal className="mx-auto flex max-w-page flex-col gap-8 px-4 sm:px-8">
        <h2 id="team-title" className="max-w-prose text-h1 text-ink">
          {team.title}
        </h2>
        <ul className="grid gap-4 lg:grid-cols-3">
          {team.members.map((member) => (
            <li
              key={member.name}
              className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-6"
            >
              <div className="flex items-center gap-3">
                <PersonaAvatar persona={member.persona} name={member.name} />
                <div className="flex flex-col">
                  <h3 className="flex items-center gap-2 text-h3 text-ink">
                    <span
                      aria-hidden="true"
                      className={cn("size-2 rounded-full", PERSONA_DOT[member.persona])}
                    />
                    {member.name}
                  </h3>
                  <p className="text-body-sm text-ink-muted">{member.role}</p>
                </div>
              </div>
              <p className="text-body text-ink">{member.text}</p>
            </li>
          ))}
        </ul>
        <p className="max-w-prose text-body text-ink-muted">
          <strong className="font-semibold text-ink">{team.memoryLead}</strong>{" "}
          {team.memoryText}
        </p>
      </Reveal>
    </section>
  )
}
