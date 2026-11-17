import Link from "next/link"
import { ExternalLink } from "lucide-react"
import type { ComponentProps } from "react"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

type Variant = NonNullable<Parameters<typeof buttonVariants>[0]>["variant"]

/** A link that looks like a button. External links open in a new tab and show an icon. */
export function LinkButton({
  href,
  external = false,
  variant,
  className,
  children,
  ...rest
}: { href: string; external?: boolean; variant?: Variant } & Omit<ComponentProps<"a">, "href">) {
  const classes = cn(buttonVariants({ variant }), className)
  if (external) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={classes} {...rest}>
        {children}
        <ExternalLink aria-hidden="true" strokeWidth={1.5} />
      </a>
    )
  }
  return (
    <Link href={href} className={classes} {...rest}>
      {children}
    </Link>
  )
}
