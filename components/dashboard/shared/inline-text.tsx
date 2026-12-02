import { Fragment } from "react"
import { docsBlobUrl, isDocsHref, parseInline, type InlineToken } from "@/lib/dashboard/inline-markdown"

const codeClass = "font-mono text-mono-sm text-ink"
export const linkClass = "rounded-sm text-primary underline underline-offset-4 hover:text-accent-hover"

function Tokens({ tokens, repoUrl }: { tokens: ReadonlyArray<InlineToken>; repoUrl: string | null }) {
  return (
    <>
      {tokens.map((token, i) => {
        if (token.kind === "text") return <Fragment key={i}>{token.text}</Fragment>
        if (token.kind === "code") return <code key={i} className={codeClass}>{token.text}</code>
        const href = docsBlobUrl(token.href, repoUrl)
        const label = <Tokens tokens={token.label} repoUrl={repoUrl} />
        if (href) {
          return (
            <a key={i} href={href} target="_blank" rel="noopener noreferrer" className={linkClass}>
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

/** Renders `code` and docs links of a ticket text as React nodes. Links lead to the file in the student's repository. */
export function InlineText({ text, repoUrl }: { text: string; repoUrl: string | null }) {
  return <Tokens tokens={parseInline(text)} repoUrl={repoUrl} />
}
