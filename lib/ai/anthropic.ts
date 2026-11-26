import "server-only"
import Anthropic from "@anthropic-ai/sdk"
import { AiClientError, type AiClient, type AiRequest, type AiResponse } from "./types"

/** Maps an SDK error to a fixed code. Nothing from the error message or body is kept. */
function toCode(e: unknown): string {
  if (e instanceof Anthropic.APIConnectionTimeoutError) return "timeout"
  if (e instanceof Anthropic.APIConnectionError) return "connection"
  if (e instanceof Anthropic.APIError && typeof e.status === "number") return `http_${e.status}`
  return "provider_error"
}

/**
 * Messages API, non-streaming. https://platform.claude.com/docs/en/api/messages
 * - `system` as text blocks; the constant prefix carries `cache_control: {type: "ephemeral"}` (5-minute cache),
 *   https://platform.claude.com/docs/en/build-with-claude/prompt-caching
 * - no temperature/top_p/top_k (Sonnet 5.5 rejects them); reasoning is left at the default, only `max_tokens` is set.
 * - `maxRetries: 0`: a retry would hide a cost and break the timeout budget; callAi decides what failure means.
 * - per-request `timeout` (ms) and `signal` (AbortSignal): https://github.com/anthropics/anthropic-sdk-typescript#timeouts (`signal` is in the SDK RequestOptions type, internal/request-options.d.ts)
 */
export function createAnthropicClient(apiKey: string): AiClient {
  const sdk = new Anthropic({ apiKey, maxRetries: 0 })
  return {
    provider: "anthropic",
    async complete(req: AiRequest): Promise<AiResponse> {
      const system = [
        ...(req.cacheablePrefix === "" ? [] : [{ type: "text" as const, text: req.cacheablePrefix, cache_control: { type: "ephemeral" as const } }]),
        ...(req.system === "" ? [] : [{ type: "text" as const, text: req.system }]),
      ]
      try {
        const msg = await sdk.messages.create(
          { model: req.model, max_tokens: req.maxOutputTokens, system, messages: req.messages },
          { timeout: req.timeoutMs, signal: req.signal },
        )
        const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("")
        return {
          text,
          usage: {
            input: msg.usage.input_tokens,
            cacheRead: msg.usage.cache_read_input_tokens ?? 0,
            cacheWrite: msg.usage.cache_creation_input_tokens ?? 0,
            output: msg.usage.output_tokens,
          },
          stopReason: msg.stop_reason,
        }
      } catch (e) {
        throw new AiClientError(toCode(e))
      }
    },
  }
}
