import { HeroBackground } from "@/components/landing/HeroBackground"
import { TicketMock } from "@/components/landing/ticket-mock"
import { buttonVariants } from "@/components/ui/button"
import { copy } from "@/lib/copy"

export function Hero() {
  const { hero } = copy
  return (
    <section
      aria-labelledby="hero-title"
      className="relative isolate overflow-hidden lg:flex lg:min-h-[85svh] lg:items-center"
    >
      <HeroBackground />
      {/* Short fade into the page at the bottom. Text legibility comes from
          the blurred panel under the text column, not from an overlay. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-12 bg-linear-to-b from-transparent to-bg"
      />
      <div className="mx-auto grid w-full max-w-page gap-12 px-4 pt-12 pb-6 sm:px-8 lg:grid-cols-5 lg:items-center lg:gap-16 lg:py-8">
        <div className="flex flex-col items-start gap-6 rounded-lg bg-bg/80 p-4 backdrop-blur-md sm:p-6 lg:col-span-3">
          <span className="rounded-sm border border-border bg-bg px-2 py-1 text-caption text-ink-muted">
            {hero.badge}
          </span>
          <h1
            id="hero-title"
            className="text-display-mobile text-ink lg:text-display"
          >
            {hero.title}
          </h1>
          <p className="max-w-prose text-body text-ink-muted">
            {hero.subtitle}
          </p>
          {/* Placeholder: the waitlist form replaces this button later. */}
          <div className="flex flex-col items-start gap-3">
            <a href="#join" className={buttonVariants()}>
              {hero.cta}
            </a>
            <p className="text-body-sm text-ink-muted">{hero.note}</p>
            <a
              href="#how-it-works"
              className="rounded-sm text-body-sm text-primary underline-offset-4 hover:text-accent-hover hover:underline"
            >
              {hero.secondary}
            </a>
          </div>
        </div>
        <div className="lg:col-span-2">
          <TicketMock />
        </div>
      </div>
    </section>
  )
}
