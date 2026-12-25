import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { copy, dashboardCopy } from "@/lib/copy"

/** The team intro goes to the standup of Sprint 1 · Day 1 only, while it is today's one (RL-65). */
export const TEAM_INTRO_SPRINT = 1
export const TEAM_INTRO_DAY = 1

export const showTeamIntro = (today: { sprint: number; day: number } | null): boolean =>
  today !== null && today.sprint === TEAM_INTRO_SPRINT && today.day === TEAM_INTRO_DAY

/** Static block above the replies: who Ana, Kai and Noor are. Strings come from the landing copy (one source). */
export function TeamIntro() {
  return (
    <section aria-labelledby="team-intro-title" className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-4">
      <h2 id="team-intro-title" className="text-h3 text-ink">
        {copy.team.title}
      </h2>
      <ul className="flex flex-col gap-4">
        {copy.team.members.map((member) => (
          <li key={member.persona} className="flex items-start gap-3">
            <PersonaAvatar persona={member.persona} name={member.name} />
            <div className="flex min-w-0 flex-col gap-1">
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-h3 text-ink">{member.name}</span>
                <span className="text-body-sm text-ink-muted">{member.role}</span>
              </p>
              <p className="text-body text-ink">{member.text}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="text-body-sm text-ink-muted">{dashboardCopy.standup.teamIsAi}</p>
    </section>
  )
}
