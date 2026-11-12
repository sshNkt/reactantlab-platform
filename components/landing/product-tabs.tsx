"use client"

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { copy } from "@/lib/copy"

/** Block 6. Hidden on the page until real platform screenshots exist (SHOW_PRODUCT_BLOCK). */
export function ProductTabs() {
  const { product } = copy
  return (
    <>
      <h2 id="product-title" className="max-w-prose text-h1 text-ink">
        {product.title}
      </h2>
      <Tabs defaultValue={product.tabs[0].value}>
        <TabsList>
          {product.tabs.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value}>
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {product.tabs.map((tab) => (
          <TabsContent key={tab.value} value={tab.value} className="flex flex-col gap-3">
            {/* empty frame: screenshot goes here once the platform exists */}
            <div
              aria-hidden="true"
              className="aspect-video w-full rounded-lg border border-border bg-surface"
            />
            <p className="max-w-prose text-body text-ink-muted">{tab.caption}</p>
          </TabsContent>
        ))}
      </Tabs>
    </>
  )
}
