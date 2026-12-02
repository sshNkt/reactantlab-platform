import type { ComponentProps } from "react"
import Markdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import { linkClass } from "@/components/dashboard/shared/inline-text"
import { rehypeHeadingIds } from "@/lib/docs/heading-ids"
import { resolveDocLink } from "@/lib/docs/links"

type Props = { markdown: string; tab: string; repoUrl: string | null }

/** react-markdown passes the syntax-tree `node` to every component; it must not reach the DOM element. */
function clean<P extends { node?: unknown }>(props: P): Omit<P, "node"> {
  const rest = { ...props }
  delete rest.node
  return rest
}

const heading = "scroll-mt-20 text-ink"

/**
 * One docs file as markdown, rendered on the server (no client JS). No raw HTML (`skipHtml`), no images (an image shows its alt text),
 * and links go through `resolveDocLink`. Elements are styled with tokens only.
 * https://github.com/remarkjs/react-markdown#api
 */
export function DocsMarkdown({ markdown, tab, repoUrl }: Props) {
  const components: Components = {
    h1: (p) => <h2 {...clean(p)} className={`${heading} mt-8 mb-3 text-h1 first:mt-0`} />,
    h2: (p) => <h3 {...clean(p)} className={`${heading} mt-8 mb-3 border-b border-border pb-2 text-h2`} />,
    h3: (p) => <h4 {...clean(p)} className={`${heading} mt-6 mb-2 text-h3`} />,
    h4: (p) => <h5 {...clean(p)} className={`${heading} mt-4 mb-2 text-body font-semibold`} />,
    h5: (p) => <h6 {...clean(p)} className={`${heading} mt-4 mb-2 text-body-sm font-semibold`} />,
    h6: (p) => <h6 {...clean(p)} className={`${heading} mt-4 mb-2 text-body-sm font-semibold`} />,
    p: (p) => <p {...clean(p)} className="my-3 text-body text-ink" />,
    ul: (p) => <ul {...clean(p)} className="my-3 list-disc pl-6 text-body text-ink marker:text-ink-muted" />,
    ol: (p) => <ol {...clean(p)} className="my-3 list-decimal pl-6 text-body text-ink marker:text-ink-muted" />,
    li: (p) => <li {...clean(p)} className="my-1" />,
    blockquote: (p) => <blockquote {...clean(p)} className="my-3 border-l-2 border-border-control pl-4 text-ink-muted" />,
    hr: (p) => <hr {...clean(p)} className="my-6 border-border" />,
    pre: (p) => (
      <pre
        {...clean(p)}
        tabIndex={0}
        className="my-3 overflow-x-auto rounded-md border border-border bg-surface-raised p-3 font-mono text-mono text-ink [&>code]:bg-transparent [&>code]:p-0"
      />
    ),
    code: (p) => <code {...clean(p)} className="rounded-sm bg-surface-raised px-1 font-mono text-mono-sm text-ink" />,
    table: (p) => (
      <div tabIndex={0} className="my-3 overflow-x-auto rounded-sm">
        <table {...clean(p)} className="w-full border-collapse text-body-sm text-ink" />
      </div>
    ),
    th: (p) => <th {...clean(p)} className="border border-border bg-surface px-3 py-2 text-left font-semibold" />,
    td: (p) => <td {...clean(p)} className="border border-border px-3 py-2 align-top" />,
    img: ({ alt }) => (alt ? <span>{alt}</span> : null),
    a: ({ href, children }: ComponentProps<"a">) => {
      const link = resolveDocLink(href, tab, repoUrl)
      if (link.kind === "tab") return <a href={`#${link.hash}`} className={linkClass}>{children}</a>
      if (link.kind === "repo" || link.kind === "external") {
        return (
          <a href={link.href} target="_blank" rel="noopener noreferrer" className={linkClass}>
            {children}
          </a>
        )
      }
      return <>{children}</>
    },
  }
  return (
    <Markdown skipHtml remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHeadingIds, { tab }]]} components={components}>
      {markdown}
    </Markdown>
  )
}
