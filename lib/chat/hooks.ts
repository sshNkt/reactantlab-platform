import "server-only"
import type { TicketDeps } from "@/lib/tickets/deps"
import { createSupabaseMemoryStore } from "@/lib/memory/store"
import { createSupabaseStandupWriter } from "@/lib/standup/store"
import { chatEnabled } from "./enabled"
import { offerHelpAfterSecondRed } from "./red-run"
import { createSupabaseChatStore } from "./store"

/** The RL-10 parts of `TicketDeps` (standup snapshot, offer of Kai after two red runs, team memory), for every place that builds the deps. */
export function createRl10Deps(): Pick<TicketDeps, "standups" | "onRedRun" | "memory"> {
  return {
    standups: createSupabaseStandupWriter(),
    // RL-11: team memory, recomputed when a ticket closes.
    memory: createSupabaseMemoryStore(),
    // Without a key the chat is hidden, so Kai's offer ("Ask me here") would point nowhere.
    onRedRun: chatEnabled() ? async (ticketRunId, userId) => void (await offerHelpAfterSecondRed(createSupabaseChatStore(), ticketRunId, userId)) : undefined,
  }
}
