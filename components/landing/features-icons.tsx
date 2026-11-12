import Coffee from "lucide-react/icons/coffee"
import FileText from "lucide-react/icons/file-text"
import Flag from "lucide-react/icons/flag"
import GitPullRequest from "lucide-react/icons/git-pull-request"
import ListChecks from "lucide-react/icons/list-checks"
import MessageSquareCode from "lucide-react/icons/message-square-code"
import MessagesSquare from "lucide-react/icons/messages-square"
import Users from "lucide-react/icons/users"
import type { LucideIcon } from "lucide-react"

import type { copy } from "@/lib/copy"

export type FeatureIcon = (typeof copy.features.items)[number]["icon"]

export const FEATURE_ICONS: Record<FeatureIcon, LucideIcon> = {
  users: Users,
  coffee: Coffee,
  "file-text": FileText,
  "git-pull-request": GitPullRequest,
  "list-checks": ListChecks,
  "message-square-code": MessageSquareCode,
  "messages-square": MessagesSquare,
  flag: Flag,
}

export function FeatureIconMark({ name }: { name: FeatureIcon }) {
  const Icon = FEATURE_ICONS[name]
  return (
    <Icon aria-hidden="true" strokeWidth={1.5} className="size-5 text-primary" />
  )
}
