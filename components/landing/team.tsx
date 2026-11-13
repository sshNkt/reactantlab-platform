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
      <Reveal className="mx-auto grid max-w-page gap-8 px-4 sm:px-8 lg:grid-cols-2 lg:gap-16">
        <div className="flex flex-col gap-8">
          <h2 id="team-title" className="max-w-prose text-h1 text-ink">
            {team.title}
          </h2>
          <p className="max-w-prose text-body text-ink-muted">
            <strong className="font-semibold text-ink">{team.memoryLead}</strong>{" "}
            {team.memoryText}
          </p>
          <ul className="flex flex-col gap-6">
            {team.members.map((member) => (
              <li key={member.name} className="flex items-start gap-3">
                <PersonaAvatar persona={member.persona} name={member.name} />
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-x-2 text-h3 text-ink">
                    <span
                      aria-hidden="true"
                      className={cn("size-2 rounded-full", PERSONA_DOT[member.persona])}
                    />
                    {member.name}
                    <span className="text-body-sm font-normal text-ink-muted">
                      {member.role}
                    </span>
                  </p>
                  <p className="text-body text-ink">{member.text}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <ul className="flex flex-col gap-6 lg:pt-12">
          {team.chat.map((line) => {
            const { name } = copy.personas[line.persona]
            return (
              <li key={line.persona} className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <PersonaAvatar persona={line.persona} name={name} className="size-6" />
                  <span className="text-h3 text-ink">{name}</span>
                </div>
                <p className="rounded-lg border border-border bg-surface p-4 text-body text-ink">
                  {line.text}
                </p>
              </li>
            )
          })}
        </ul>
      </Reveal>
    </section>
  )
}
