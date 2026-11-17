import { CopyButton } from "./copy-button"

/** A shell command in a code block with a copy button. */
export function CommandLine({ command }: { command: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-raised p-2">
      <code className="min-w-0 flex-1 break-all font-mono text-mono-sm text-ink">{command}</code>
      <CopyButton value={command} />
    </div>
  )
}
