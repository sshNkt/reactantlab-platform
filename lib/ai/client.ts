import "server-only"
import { createAnthropicClient } from "./anthropic"
import { createStubAiClient } from "./stub"
import type { AiClient } from "./types"

/** Anthropic when ANTHROPIC_API_KEY is set, otherwise the stub. The key value is read here only and never logged (lib/chat/enabled.ts only checks that it is set). */
export function selectAiClient(env: Record<string, string | undefined> = process.env): AiClient {
  const key = env.ANTHROPIC_API_KEY?.trim()
  return key ? createAnthropicClient(key) : createStubAiClient()
}
