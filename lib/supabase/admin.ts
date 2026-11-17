import "server-only"
import { createClient } from "@supabase/supabase-js"
import { getPublicEnv } from "./env"
import { getSecretKey } from "./env.server"

// Uses the secret key (bypasses RLS). `server-only` fails the build if this is imported from client code.
export function createAdminClient() {
  const { url } = getPublicEnv()
  return createClient(url, getSecretKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}
