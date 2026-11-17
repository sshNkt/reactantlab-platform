// Public env only: safe for the browser bundle.
// NEXT_PUBLIC_* must be read as literal property accesses so Next can inline them.
function missing(name: string): never {
  throw new Error(`Missing environment variable: ${name}`)
}

export function getPublicEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if (!url) missing("NEXT_PUBLIC_SUPABASE_URL")
  if (!publishableKey) missing("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY")
  return { url, publishableKey }
}
