import { Audience } from "@/components/landing/audience"
import { Build } from "@/components/landing/build"
import { Faq } from "@/components/landing/faq"
import { Features } from "@/components/landing/features"
import { Hero } from "@/components/landing/hero"
import { HowItWorks } from "@/components/landing/how-it-works"
import { Idea } from "@/components/landing/idea"
import { Join } from "@/components/landing/join"
import { LandingMotion } from "@/components/landing/landing-motion"
import { Pillars } from "@/components/landing/pillars"
import { Roadmap } from "@/components/landing/roadmap"
import { SiteFooter } from "@/components/landing/site-footer"
import { SiteHeader } from "@/components/landing/site-header"
import { Team } from "@/components/landing/team"

// Block 6 (Product) is not imported while SHOW_PRODUCT_BLOCK (lib/flags.ts) is false,
// so its client code stays out of the bundle. To enable: set the flag, import
// Product from "@/components/landing/product" and render it between Features and Build.
export default function Home() {
  return (
    <LandingMotion>
      <noscript>
        {/* Reveal wrappers start transparent until motion runs; without JS show them. */}
        <style>{"[data-reveal]{opacity:1 !important;transform:none !important}"}</style>
      </noscript>
      <SiteHeader />
      <main id="main">
        <Hero />
        <Idea />
        <Pillars />
        <HowItWorks />
        <Features />
        <Build />
        <Team />
        <Audience />
        <Roadmap />
        <Faq />
        <Join />
      </main>
      <SiteFooter />
    </LandingMotion>
  )
}
