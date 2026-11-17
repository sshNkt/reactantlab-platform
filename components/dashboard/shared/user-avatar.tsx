import Image from "next/image"
import { cn } from "@/lib/utils"

/** GitHub avatar, or the first letter of the login when there is none. */
export function UserAvatar({ login, url, className }: { login: string; url: string | null; className?: string }) {
  return url ? (
    <Image src={url} alt="" width={32} height={32} className={cn("size-8 rounded-full border border-border", className)} />
  ) : (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-8 items-center justify-center rounded-full bg-surface-raised text-caption text-ink",
        className
      )}
    >
      {login.charAt(0).toUpperCase()}
    </span>
  )
}
