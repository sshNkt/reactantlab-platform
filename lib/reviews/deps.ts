import "server-only"
import { callAi } from "@/lib/ai/call-ai"
import type { RatePause } from "@/lib/github/rate-pause"
import type { InstallationClient } from "@/lib/github/server"
import { resolveAppBot } from "@/lib/tickets/kai-bot"
import { loadMemoryBlock } from "@/lib/memory/load"
import { anaReviewPrompt } from "./ana-prompt"
import { REVIEW_PIPELINE_LIVE } from "./config"
import { createReviewGithub } from "./github"
import { createReviewHooks, type ReviewHookOptions, type ReviewHooks } from "./on-grade"
import { createSupabaseReviewStore } from "./supabase-store"
import type { ReviewDeps } from "./types"

/** `TicketDeps.reviews` with the real store. `schedule` gets the id of every pending review (the webhook runs the worker after the response). */
export function createReviewRecorder(schedule?: ReviewHookOptions["schedule"]): ReviewHooks {
  return createReviewHooks({ store: createSupabaseReviewStore(), schedule })
}

/** The worker with the real store, GitHub and AI. The installation client is created on first use and kept for this worker. */
export function createReviewWorkerDeps(getClient: () => Promise<InstallationClient>, pause?: RatePause): ReviewDeps {
  let client: Promise<InstallationClient> | null = null
  const shared = () => (client ??= getClient())
  return {
    live: REVIEW_PIPELINE_LIVE,
    store: createSupabaseReviewStore(),
    github: createReviewGithub(shared),
    bot: () => resolveAppBot(shared),
    prompt: anaReviewPrompt,
    memory: (userId) => loadMemoryBlock("ana", userId),
    callAi: (params) => callAi(params),
    pause,
  }
}
