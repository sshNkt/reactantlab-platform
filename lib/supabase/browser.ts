import { createBrowserClient } from "@supabase/ssr"
import { getPublicEnv } from "./env"

export function createClient() {
  const { url, publishableKey } = getPublicEnv()
  return createBrowserClient(url, publishableKey)
}
