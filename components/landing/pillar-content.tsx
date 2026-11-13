import Bot from "lucide-react/icons/bot"
import GitPullRequest from "lucide-react/icons/git-pull-request"
import Layers from "lucide-react/icons/layers"

import { copy } from "@/lib/copy"

const ICONS = [Layers, GitPullRequest, Bot] as const

type PillarItem = (typeof copy.pillars.items)[number]

/** Outer box of a pillar card. */
const PILLAR_CARD_CLASS =
  "flex h-full w-full flex-col rounded-md border border-border bg-surface"

const PILLAR_LIST_CLASS = "grid gap-4 lg:grid-cols-3"

/** Card inner content: icon, h3, text. */
function PillarContent({ item, index }: { item: PillarItem; index: number }) {
  const Icon = ICONS[index]
  return (
    <div className="flex w-full flex-1 flex-col gap-3 p-6">
      <Icon
        aria-hidden="true"
        strokeWidth={1.5}
        className="size-5 text-primary"
      />
      <h3 className="text-h3 text-ink">{item.title}</h3>
      <p className="text-body text-ink-muted">{item.text}</p>
    </div>
  )
}

export function PlainPillarList() {
  return (
    <ul className={PILLAR_LIST_CLASS}>
      {copy.pillars.items.map((item, index) => (
        <li key={item.title} className="flex">
          <div className={PILLAR_CARD_CLASS}>
            <PillarContent item={item} index={index} />
          </div>
        </li>
      ))}
    </ul>
  )
}
