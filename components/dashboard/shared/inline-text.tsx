import { Fragment, useId } from "react"
import Link from "next/link"
import { ExternalLink } from "lucide-react"
import { dashboardCopy } from "@/lib/copy"
import { docsBlobUrl, docsTabHref, isDocsHref, parseInline, type InlineToken } from "@/lib/dashboard/inline-markdown"

const codeClass = "font-mono text-mono-sm text-ink"
export const linkClass = "rounded-sm text-primary underline underline-offset-4 hover:text-accent-hover"

function Tokens({ tokens, repoUrl, idPrefix }: { tokens: ReadonlyArray<InlineToken>; repoUrl: string | null; idPrefix: string }) {
  return (
    <>
      {tokens.map((token, i) => {
        if (token.kind === "text") return <Fragment key={i}>{token.text}</Fragment>
        if (token.kind === "code") return <code key={i} className={codeClass}>{token.text}</code>
        const blob = docsBlobUrl(token.href, repoUrl)
        const tab = docsTabHref(token.href)
        const label = <Tokens tokens={token.label} repoUrl={repoUrl} idPrefix={`${idPrefix}-${i}`} />
        // RL-15: a docs link opens the section on the Project screen; a spare link to the same file in the student's repository sits next to it.
        if (tab) {
          return (
            <Fragment key={i}>
              <Link id={`${idPrefix}-${i}`} href={tab} className={linkClass}>
                {label}
              </Link>
              {blob ? (
                <a
                  href={blob}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={dashboardCopy.project.openInRepo}
                  aria-describedby={`${idPrefix}-${i}`}
                  title={dashboardCopy.project.openInRepo}
                  className="ml-1 inline-flex rounded-sm align-middle text-ink-muted hover:text-ink"
                >
                  <ExternalLink aria-hidden="true" strokeWidth={1.5} className="size-3.5" />
                </a>
              ) : null}
            </Fragment>
          )
        }
        if (blob) {
          return (
            <a key={i} href={blob} target="_blank" rel="noopener noreferrer" className={linkClass}>
              {label}
            </a>
          )
        }
        // A docs link without a repository is shown as code; any other URL is shown as plain text.
        return isDocsHref(token.href) ? <code key={i} className={codeClass}>{label}</code> : <Fragment key={i}>{label}</Fragment>
      })}
    </>
  )
}

/** Renders `code` and docs links of a ticket text as React nodes. A docs link opens the Project screen; the file in the student's repository is a second link. */
export function InlineText({ text, repoUrl }: { text: string; repoUrl: string | null }) {
  const idPrefix = `doc-link${useId()}`
  return <Tokens tokens={parseInline(text)} repoUrl={repoUrl} idPrefix={idPrefix} />
}
