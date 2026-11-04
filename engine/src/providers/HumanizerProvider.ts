import { createHash } from 'node:crypto'
import type { LLMProvider, LLMRequest, LLMResponse } from './LLMProvider.js'

export const HUMANIZER_INSTRUCTION =
  'Rewrite the text below so it reads like a person wrote it, not a language model.\n\n' +
  'Reorganize it as you see fit. Vary sentence length on purpose. Cut hedging,\n' +
  'throat-clearing, and any sentence that only announces what comes next.\n' +
  'Prefer the concrete word over the abstract one. It is fine to sound uneven.\n\n' +
  'Every fact, number, unit, date, name and quotation must survive unchanged.'

export const HUMANIZER_SEPARATOR = '\n\n### Rewritten:\n\n'

export const HUMANIZER_PROMPT_FINGERPRINT = 'cc51d66b4c593fbe'

export function buildHumanizerPrompt(draft: string): string {
  return `${HUMANIZER_INSTRUCTION}\n\n${draft.trim()}${HUMANIZER_SEPARATOR}`
}

export function verifyHumanizerPromptFingerprint(): boolean {
  const hash = createHash('sha256').update(buildHumanizerPrompt('X'), 'utf8').digest('hex')
  return hash.slice(0, 16) === HUMANIZER_PROMPT_FINGERPRINT
}

export interface HumanizerProviderOptions {
  baseUrl?: string
  defaultModel?: string
  timeoutMs?: number
}

interface HumanizerCompletionResponse {
  content?: string
  tokens_evaluated?: number
  tokens_predicted?: number
  model?: string
}

export class HumanizerProvider implements LLMProvider {
  name = 'humanizer'
  private baseUrl: string
  private defaultModel: string
  private timeoutMs: number

  constructor(options: HumanizerProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'http://127.0.0.1:8080').replace(/\/+$/, '')
    this.defaultModel = options.defaultModel ?? 'humanizer-12b-Q8_0'
    this.timeoutMs = Math.max(1, options.timeoutMs ?? 120_000)
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    const draft =
      request.messages.length > 0
        ? request.messages[request.messages.length - 1].content
        : ''

    const prompt = buildHumanizerPrompt(draft)
    const model = request.model ?? this.defaultModel
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs)
    const signal = request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal

    const response = await fetch(`${this.baseUrl}/completion`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      signal,
      body: JSON.stringify({
        prompt,
        temperature: 1.0,
        top_p: 0.95,
        top_k: 0,
        min_p: 0.0,
        repeat_penalty: 1.0,
        n_predict: request.maxTokens ?? 2048,
      }),
    })

    if (!response.ok) {
      throw new Error(`Humanizer request failed: ${response.status} ${await response.text()}`)
    }

    const data = (await response.json()) as HumanizerCompletionResponse
    const content = data.content ?? ''

    return {
      content,
      model: data.model ?? model,
      usage: {
        inputTokens: data.tokens_evaluated,
        outputTokens: data.tokens_predicted,
        totalTokens: (data.tokens_evaluated ?? 0) + (data.tokens_predicted ?? 0),
      },
      metadata: {
        fingerprint: HUMANIZER_PROMPT_FINGERPRINT,
      },
    }
  }
}
