import "server-only"
import type { ModelId, Usage } from "./pricing"

export interface AiMessage {
  role: "user" | "assistant"
  content: string
}

export interface AiRequest {
  model: ModelId
  /** Constant part of the system prompt (instruction, ticket spec, reference). Marked for prompt caching. */
  cacheablePrefix: string
  /** Variable part of the system prompt. */
  system: string
  messages: AiMessage[]
  maxOutputTokens: number
  timeoutMs: number
  /** Aborted by callAi when its own deadline passes. */
  signal?: AbortSignal
}

export interface AiResponse {
  text: string
  usage: Usage
  stopReason: string | null
}

export interface AiClient {
  /** Written to the journal: "anthropic" or "stub". */
  readonly provider: string
  /** Throws AiClientError on failure; the message never carries text from the provider. */
  complete(req: AiRequest): Promise<AiResponse>
}

/** A failed AI request. `code` is a fixed label (timeout, http_429, provider_error, ...), never provider text. */
export class AiClientError extends Error {
  readonly code: string
  constructor(code: string) {
    super(`ai client error: ${code}`)
    this.name = "AiClientError"
    this.code = code
  }
}
