import { copy } from "@/lib/copy"

export function SiteFooter() {
  const { footer } = copy
  return (
    <footer className="border-t border-border py-6 lg:py-8">
      <div className="page-container flex flex-col gap-2">
        <p className="text-body-sm text-ink">{footer.legal}</p>
        <p className="text-body-sm text-ink-muted">{footer.data}</p>
      </div>
    </footer>
  )
}
