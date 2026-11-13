import CircleCheck from "lucide-react/icons/circle-check"
import GitPullRequest from "lucide-react/icons/git-pull-request"
import CircleX from "lucide-react/icons/circle-x"
import type { ReactNode } from "react"

import type { FeatureIcon } from "@/components/landing/features-icons"
import { PersonaAvatar } from "@/components/landing/persona-avatar"
import { copy } from "@/lib/copy"
import { cn } from "@/lib/utils"

// Decorative mini interface fragments for block 5 (aria-hidden: the meaning
// is already in the card title and text). Server components, no JS.

const { illustrations: t } = copy.features

function Well({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex h-28 flex-col justify-center gap-1 overflow-hidden rounded-md border border-border bg-surface-raised p-2",
        className
      )}
    >
      {children}
    </div>
  )
}

function Bubble({ persona, children }: { persona: "ana" | "kai"; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <PersonaAvatar persona={persona} name={copy.personas[persona].name} className="size-6" />
      <p className="min-w-0 rounded-md border border-border bg-surface px-2 py-1 text-caption text-ink">
        {children}
      </p>
    </div>
  )
}

function Memory() {
  return (
    <Well>
      <div className="flex gap-1">
        <PersonaAvatar persona="ana" name="A" className="size-6" />
        <PersonaAvatar persona="kai" name="K" className="size-6" />
        <PersonaAvatar persona="noor" name="N" className="size-6" />
      </div>
      <p className="line-clamp-2 rounded-md border border-border bg-surface px-2 py-1 text-caption text-ink">
        {t.memory}
      </p>
    </Well>
  )
}

function Spec() {
  return (
    <Well>
      <p className="truncate text-caption text-ink">{t.spec}</p>
      <div className="flex flex-col gap-2">
        <span className="h-2 w-full rounded-sm bg-border" />
        <span className="h-2 w-4/5 rounded-sm bg-border" />
        <span className="h-2 w-3/5 rounded-sm bg-border" />
        <span className="h-2 w-2/3 rounded-sm bg-border" />
      </div>
    </Well>
  )
}

function PullRequest() {
  return (
    <Well className="items-start">
      <span className="max-w-full truncate text-mono-sm text-ink">
        {copy.how.stepBranch} → {copy.how.stepBase}
      </span>
      <span className="inline-flex items-center gap-1 rounded-sm border border-border px-2 py-1 text-caption text-success">
        <GitPullRequest aria-hidden="true" strokeWidth={1.5} className="size-4" />
        {t.prOpen}
      </span>
    </Well>
  )
}

function TestFail() {
  return (
    <Well>
      <div className="flex items-start gap-2">
        <CircleX aria-hidden="true" strokeWidth={1.5} className="mt-1 size-4 shrink-0 text-danger" />
        <div className="flex min-w-0 flex-col">
          <span className="text-caption text-ink">{t.testFail}</span>
          <span className="text-mono-sm text-ink-muted">{t.testDetail}</span>
        </div>
      </div>
    </Well>
  )
}

function Review() {
  return (
    <Well className="gap-1">
      <code className="whitespace-normal break-words rounded-sm bg-surface px-2 py-0 text-mono-sm text-success">
        {t.diff}
      </code>
      <Bubble persona="ana">{t.reviewComment}</Bubble>
    </Well>
  )
}

function Retro() {
  return (
    <Well>
      <p className="flex items-center gap-2 text-caption text-ink">
        <CircleCheck aria-hidden="true" strokeWidth={1.5} className="size-4 shrink-0 text-success" />
        {t.retro[0]}
      </p>
      <p className="text-mono-sm text-ink-muted">{t.retro[1]}</p>
      <p className="text-caption text-ink">{t.retro[2]}</p>
    </Well>
  )
}

const ILLUSTRATIONS: Record<FeatureIcon, () => ReactNode> = {
  users: Memory,
  coffee: () => (
    <Well>
      <Bubble persona="ana">{t.standup}</Bubble>
    </Well>
  ),
  "file-text": Spec,
  "git-pull-request": PullRequest,
  "list-checks": TestFail,
  "message-square-code": Review,
  "messages-square": () => (
    <Well>
      <Bubble persona="kai">{t.kai}</Bubble>
    </Well>
  ),
  flag: Retro,
}

export function FeatureIllustration({ name }: { name: FeatureIcon }) {
  const Illustration = ILLUSTRATIONS[name]
  return <Illustration />
}
