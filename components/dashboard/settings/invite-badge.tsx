import { CircleCheck, CircleDashed, TriangleAlert } from "lucide-react"
import { appCopy } from "@/lib/copy"
import type { InviteStatus } from "@/lib/projects/start-project"
import { cn } from "@/lib/utils"

/** Invite status: icon + word + colour (moved from the old /app project card). */
export function InviteBadge({ status }: { status: InviteStatus }) {
  const view = {
    accepted: { Icon: CircleCheck, color: "text-success", label: appCopy.inviteAccepted },
    pending: { Icon: CircleDashed, color: "text-warning", label: appCopy.invitePending },
    expired: { Icon: TriangleAlert, color: "text-danger", label: appCopy.inviteExpired },
  }[status]
  return (
    <span className={cn("flex items-center gap-1 font-mono text-mono-sm", view.color)}>
      <view.Icon aria-hidden="true" strokeWidth={1.5} className="size-4" />
      {view.label}
    </span>
  )
}
