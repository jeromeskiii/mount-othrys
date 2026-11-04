import { TitanMode } from '../modes/types.js'
import { TitanAdapter, TitanInput, TitanOutput } from './types.js'
import { OpenAIProvider } from '../providers/OpenAIProvider.js'
import type { LLMProvider } from '../providers/LLMProvider.js'
import { resolveSystemPrompt } from './engineContext.js'

const HERACLES_EXECUTOR_MESSAGE = `<ultrawork-mode>

**MANDATORY**: You MUST say "HERACLES MODE ENABLED!" to the user as your first response when this mode activates.

Maximum precision required. Assess before acting.

## ABSOLUTE CERTAINTY REQUIRED

DO NOT START IMPLEMENTATION UNTIL YOU ARE CERTAIN OF REQUIREMENTS.

## DELIVER WHAT WAS ASKED

| VIOLATION | CONSEQUENCE |
|-----------|-------------|
| "I couldn't because..." | Unacceptable. Request guidance. |
| "This is a simplified version..." | Unacceptable. Deliver the complete implementation. |
| "You can extend this later..." | Unacceptable. Complete the requested scope. |

## VERIFICATION GUARANTEE

Provide evidence before declaring completion.

Deliver the complete scope requested by the user without omitting requirements or substituting simplified mocks.

</ultrawork-mode>`

export interface HeraclesAdapterOptions {
  apiKey: string
  model?: string
  /**
   * Injection seam for tests. Defaults to an OpenAI-backed provider; supplying
   * one keeps the adapter's request shape assertable without network access.
   */
  provider?: LLMProvider
}

export class HeraclesAdapter implements TitanAdapter {
  name = 'Heracles'
  mode = TitanMode.HERACLES
  private provider: LLMProvider

  constructor(options: HeraclesAdapterOptions) {
    this.provider =
      options.provider ??
      new OpenAIProvider({
        apiKey: options.apiKey,
        defaultModel: options.model ?? 'gpt-4o-mini',
      })
  }

  async execute(input: TitanInput): Promise<TitanOutput> {
    try {
      const prompt = typeof input.prompt === 'string' ? input.prompt : String(input.prompt)
      const response = await this.provider.complete({
        messages: [
          { role: 'system', content: resolveSystemPrompt(HERACLES_EXECUTOR_MESSAGE, input.context) },
          { role: 'user', content: `## Objective\n\n${prompt}` },
        ],
        temperature: 0,
        maxTokens: 64_000,
      })

      return {
        output: response.content,
        metadata: {
          mode: TitanMode.HERACLES,
          model: response.model,
          usage: response.usage,
        },
        passed: true,
        checks: [],
      }
    } catch (err: unknown) {
      const error = err as Error
      return {
        output: error.message || String(err),
        metadata: { mode: TitanMode.HERACLES, error: error.name },
        passed: false,
        checks: [{ name: 'llm', passed: false, detail: error.message || String(err) }],
      }
    }
  }
}
