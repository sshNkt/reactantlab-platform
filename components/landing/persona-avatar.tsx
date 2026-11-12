import { cn } from "@/lib/utils"

const PERSONA_FILL = {
  ana: "bg-persona-ana",
  kai: "bg-persona-kai",
  noor: "bg-persona-noor",
} as const

/** Circle with the first letter of the name (design system, "Персонажи"). */
export function PersonaAvatar({
  persona,
  name,
  className,
}: {
  persona: keyof typeof PERSONA_FILL
  name: string
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-full text-caption text-on-persona",
        PERSONA_FILL[persona],
        className
      )}
    >
      {name.charAt(0)}
    </span>
  )
}
