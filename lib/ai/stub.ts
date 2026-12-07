import "server-only"
import { BYTES_PER_TOKEN_ESTIMATE } from "./config"
import type { AiClient, AiRequest, AiResponse } from "./types"

const tokens = (text: string) => Math.ceil(Buffer.byteLength(text, "utf8") / BYTES_PER_TOKEN_ESTIMATE)

/** Deterministic stand-in used until a key exists and in tests: the same request gives the same answer and usage. */
export function createStubAiClient(): AiClient {
  return {
    provider: "stub",
    async complete(req: AiRequest): Promise<AiResponse> {
      const input = tokens(req.system) + req.messages.reduce((n, m) => n + tokens(m.content), 0)
      const text = "[stub] AI is not configured."
      return {
        text,
        usage: { input, cacheRead: 0, cacheWrite: tokens(req.cacheablePrefix), output: tokens(text) },
        stopReason: "end_turn",
      }
    },
  }
}
