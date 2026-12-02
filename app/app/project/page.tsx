import { dashboardCopy } from "@/lib/copy"
import { getDashboardSession } from "@/lib/dashboard/session"
import { loadRun } from "@/lib/projects/load-run"
import { repoUrlOf } from "@/lib/projects/repo-url"
import { LinkButton } from "@/components/dashboard/shared/link-button"
import { PageTitle } from "@/components/dashboard/shared/page-title"
import { ProjectTabs } from "@/components/dashboard/project/project-tabs"
import { DocsMarkdown } from "@/components/dashboard/project/docs-markdown"
import { loadDocs } from "@/lib/docs/files"

/** Signed-in screen, read per request (session, database): blocking is intended, so no instant-navigation validation (Next docs: authentication-with-cache-components, "Migrating an existing app"). */
export const instant = false

export default async function ProjectPage() {
  const session = await getDashboardSession()
  const run = await loadRun(session.userId, session.githubId, session.login)
  const repoUrl = repoUrlOf(run)
  const files = await loadDocs()
  const docs = Object.fromEntries(
    dashboardCopy.project.tabs.map((tab) => [tab.value, <DocsMarkdown key={tab.value} markdown={files[tab.value]} tab={tab.value} repoUrl={repoUrl} />]),
  )
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PageTitle>{dashboardCopy.nav.project}</PageTitle>
        {repoUrl ? (
          <LinkButton href={`${repoUrl}/tree/main/docs`} external variant="secondary">
            {dashboardCopy.project.openInRepo}
          </LinkButton>
        ) : null}
      </div>
      <ProjectTabs docs={docs} />
    </div>
  )
}
