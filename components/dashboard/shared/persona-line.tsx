import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { copy } from "@/lib/copy"
import type { PersonaKey } from "@/lib/dashboard/types"

/** Persona message: avatar and name above a surface card (design system, "Персонажи"). */
export function PersonaLine({ persona, text, showRole = false }: { persona: PersonaKey; text: string; showRole?: boolean }) {
  const { name, role } = copy.personas[persona]
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <PersonaAvatar persona={persona} name={name} className="size-6" />
        <span className="text-h3 text-ink">{name}</span>
        {showRole ? <span className="text-body-sm text-ink-muted">{role}</span> : null}
      </div>
      <p className="rounded-lg border border-border bg-surface p-4 text-body text-ink">{text}</p>
    </div>
  )
}
