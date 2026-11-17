import { getDashboardSession } from "@/lib/dashboard/session"
import { mockRepo, mockTicketDetail } from "@/lib/mock"
import { TicketScreen } from "@/components/dashboard/ticket/ticket-screen"

export default async function TicketPage() {
  const session = await getDashboardSession()
  const detail = mockTicketDetail(session.login)
  // Placeholder: the repository page until the Codespace link is wired to the real repo.
  const codespaceHref = `https://github.com/${mockRepo(session.login)}`
  return <TicketScreen detail={detail} codespaceHref={codespaceHref} />
}
