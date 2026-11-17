import { Coffee, Flag, FolderGit, House, Settings, SquareKanban, Ticket, Users, type LucideIcon } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"

const { nav } = dashboardCopy

export type NavItem = { href: string; label: string; Icon: LucideIcon }

/** Sidebar entries. "Ticket" leads to the current ticket. */
export const NAV_ITEMS: ReadonlyArray<NavItem> = [
  { href: "/app", label: nav.home, Icon: House },
  { href: "/app/board", label: nav.board, Icon: SquareKanban },
  { href: "/app/ticket", label: nav.ticket, Icon: Ticket },
  { href: "/app/standup", label: nav.standup, Icon: Coffee },
  { href: "/app/team", label: nav.team, Icon: Users },
  { href: "/app/retro", label: nav.retro, Icon: Flag },
  { href: "/app/project", label: nav.project, Icon: FolderGit },
  { href: "/app/settings", label: nav.settings, Icon: Settings },
]
