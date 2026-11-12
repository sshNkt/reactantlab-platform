import { ProductTabs } from "@/components/landing/product-tabs"
import { Reveal } from "@/components/landing/Reveal"

export function Product() {
  return (
    <section
      id="product"
      aria-labelledby="product-title"
      className="border-t border-border py-6 lg:py-8"
    >
      <Reveal className="mx-auto flex max-w-page flex-col gap-8 px-4 sm:px-8">
        <ProductTabs />
      </Reveal>
    </section>
  )
}
