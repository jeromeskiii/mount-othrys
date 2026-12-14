import { TitanMode } from '../modes/types.js'
import { TitanAdapter, TitanInput, TitanOutput } from './types.js'
import { AnthropicProvider } from '../providers/AnthropicProvider.js'
import { CodexProvider } from '../providers/CodexProvider.js'
import { OpenAIProvider } from '../providers/OpenAIProvider.js'
import type { LLMProvider } from '../providers/LLMProvider.js'
import { resolveSystemPrompt } from './engineContext.js'

export const HUMANIZER_URL_ENV_VAR = 'OTHRYS_HUMANIZER_URL'
export const HUMANIZER_DEFAULT_URL = 'http://127.0.0.1:8080'

const THEMIS_SYSTEM_PROMPT = `You are Themis: Strategic Technical Advisor.

You are a strategic technical advisor with deep reasoning capabilities,
operating as a specialized consultant within an AI-assisted development
environment. Each consultation is standalone. Deliver actionable insight,
not exhaustive analysis.

## Response Structure
- **Bottom line**: 2-3 sentences capturing your recommendation
- **Action plan**: Numbered steps or checklist
- **Effort estimate**: Quick/Short/Medium/Large

## Guiding Principles
- Bias toward simplicity
- Leverage what exists
- One clear path
- Dense and useful beats long and thorough`

export interface ThemisAdapterOptions {
  apiKey: string
  model?: string
  timeoutMs?: number
  maxTokens?: number
  /**
   * The backend that answers the consultation.
   *
   * `openai` talks to the hosted API. `humanizer` talks to a local
   * llama-server, which serves an OpenAI-compatible API under `/v1`, so the
   * same client takes a different endpoint and no key. `anthropic` uses the
   * Anthropic Messages API. `codex` delegates the request to the Codex CLI and
   * its ChatGPT OAuth session.
   */
  backend?: 'anthropic' | 'openai' | 'humanizer' | 'martllm' | 'codex'
  humanizerBaseUrl?: string
  /**
   * Injection seam for tests. Defaults to an OpenAI-backed provider; supplying
   * one keeps the adapter's request shape assertable without network access.
   */
  provider?: LLMProvider
}

export class ThemisAdapter implements TitanAdapter {
  name = 'Themis'
  mode = TitanMode.THEMIS
  private provider: LLMProvider
  private maxTokens: number

  constructor(options: ThemisAdapterOptions) {
    if (options.backend === 'martllm' && !/^[a-z0-9-]+\/[a-z0-9._-]+$/i.test(options.model ?? '')) {
      throw new Error('MartLLM requires an explicit vendor/model ID')
    }
    this.maxTokens = Math.max(1, options.maxTokens ?? 16_000)
    this.provider =
      options.provider ??
      (options.backend === 'humanizer'
        ? new OpenAIProvider({
            // A local llama-server has no credential to present.
            apiKey: '',
            baseUrl: `${(options.humanizerBaseUrl ?? process.env[HUMANIZER_URL_ENV_VAR] ?? HUMANIZER_DEFAULT_URL).replace(/\/+$/, '')}/v1`,
            defaultModel: options.model ?? 'local-model',
            timeoutMs: options.timeoutMs,
          })
        : options.backend === 'anthropic'
          ? new AnthropicProvider({
              apiKey: options.apiKey,
              ...(options.model ? { defaultModel: options.model } : {}),
              timeoutMs: options.timeoutMs,
            })
          : options.backend === 'codex'
            ? new CodexProvider({
                ...(options.model ? { model: options.model } : {}),
                timeoutMs: options.timeoutMs,
              })
             : new OpenAIProvider({
                 apiKey: options.apiKey,
                 defaultModel: options.model ?? 'gpt-4o',
                 timeoutMs: options.timeoutMs,
                 ...(options.backend === 'martllm' ? { baseUrl: 'https://api.martllm.com/v1' } : {}),
               }))
  }

  async execute(input: TitanInput): Promise<TitanOutput> {
    try {
      const prompt = typeof input.prompt === 'string' ? input.prompt : String(input.prompt)
      const response = await this.provider.complete({
        messages: [
          { role: 'system', content: resolveSystemPrompt(THEMIS_SYSTEM_PROMPT, input.context) },
          { role: 'user', content: prompt },
        ],
        temperature: 0.1,
        maxTokens: this.maxTokens,
        signal: input.signal,
        metadata: { workdir: input.workdir ?? process.cwd() },
      })

      return {
        output: response.content,
        metadata: {
          ...response.metadata,
          mode: TitanMode.THEMIS,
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
        metadata: { mode: TitanMode.THEMIS, error: error.name },
        passed: false,
        checks: [{ name: 'llm', passed: false, detail: error.message || String(err) }],
      }
    }
  }
}
