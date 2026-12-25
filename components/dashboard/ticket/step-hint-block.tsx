import { CommandLine } from "@/components/dashboard/shared/command-line"

/** The hint under the steps: a line and, when the step has one, its command. */
export function StepHintBlock({ hint }: { hint: { text: string; command?: string } }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-body-sm text-ink-muted">{hint.text}</p>
      {hint.command ? <CommandLine command={hint.command} /> : null}
    </div>
  )
}
