import { HowItWorks } from "@/components/landing/how-it-works"
import { Hero } from "@/components/landing/hero"
import { Idea } from "@/components/landing/idea"
import { LandingMotion } from "@/components/landing/landing-motion"
import { Pillars } from "@/components/landing/pillars"
import { SiteHeader } from "@/components/landing/site-header"

export default function Home() {
  return (
    <LandingMotion>
      <SiteHeader />
      <main id="main">
        <Hero />
        <Idea />
        <Pillars />
        <HowItWorks />
      </main>
    </LandingMotion>
  )
}
