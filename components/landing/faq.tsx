import { Reveal } from "@/components/landing/Reveal"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import { copy } from "@/lib/copy"

const faqJsonLd = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: copy.faq.items.map((item) => ({
    "@type": "Question",
    name: item.q,
    acceptedAnswer: { "@type": "Answer", text: item.a },
  })),
}).replace(/</g, "\\u003c")

export function Faq() {
  const { faq } = copy
  return (
    <section
      id="faq"
      aria-labelledby="faq-title"
      className="border-t border-border py-6 lg:py-8"
    >
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: faqJsonLd }}
      />
      <Reveal className="mx-auto flex max-w-page flex-col gap-8 px-4 sm:px-8">
        <h2 id="faq-title" className="max-w-prose text-h1 text-ink">
          {faq.title}
        </h2>
        <Accordion className="max-w-prose">
          {faq.items.map((item) => (
            <AccordionItem key={item.q} value={item.q}>
              <AccordionTrigger>{item.q}</AccordionTrigger>
              <AccordionContent>
                <p>{item.a}</p>
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </Reveal>
    </section>
  )
}
