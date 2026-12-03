import type { LLMProvider, LLMRequest, LLMResponse } from './LLMProvider.js'

export interface AnthropicProviderOptions {
  apiKey: string
  baseUrl?: string
  defaultModel?: string
  timeoutMs?: number
}

interface AnthropicResponse {
  model?: string
  content?: Array<{ type?: string; text?: string }>
  usage?: {
    input_tokens?: number
    output_tokens?: number
  }
}

const ANTHROPIC_VERSION = '2023-06-01'
const DEFAULT_MODEL = 'claude-opus-4-5'

export class AnthropicProvider implements LLMProvider {
  name = 'anthropic'
  private readonly apiKey: string
  private readonly baseUrl: string
  private readonly defaultModel: string
  private readonly timeoutMs: number

  constructor(options: AnthropicProviderOptions) {
    this.apiKey = options.apiKey
    this.baseUrl = (options.baseUrl ?? process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com')
      .replace(/\/+$/, '')
    this.defaultModel = options.defaultModel ?? DEFAULT_MODEL
    this.timeoutMs = Math.max(1, options.timeoutMs ?? 120_000)
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    if (!this.apiKey.trim()) {
      throw new Error('The Anthropic provider needs ANTHROPIC_API_KEY')
    }

    const system = request.messages
      .filter(message => message.role === 'system')
      .map(message => message.content)
      .join('\n\n')
    const messages = request.messages
      .filter(message => message.role !== 'system')
      .map(message => ({ role: message.role, content: message.content }))
    if (messages.length === 0) {
      throw new Error('The Anthropic provider needs at least one user message')
    }

    const timeoutSignal = AbortSignal.timeout(this.timeoutMs)
    const signal = request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal
    const model = request.model ?? this.defaultModel
    const response = await fetch(this.messagesUrl(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': ANTHROPIC_VERSION,
        'x-api-key': this.apiKey,
      },
      signal,
      body: JSON.stringify({
        model,
        max_tokens: request.maxTokens ?? 16_000,
        temperature: request.temperature ?? 0.1,
        ...(system ? { system } : {}),
        messages,
      }),
    })

    if (!response.ok) {
      throw new Error(`Anthropic request failed: ${response.status} ${await response.text()}`)
    }

    const data = (await response.json()) as AnthropicResponse
    const content = (data.content ?? [])
      .filter(block => block.type === 'text' && typeof block.text === 'string')
      .map(block => block.text)
      .join('')
      .trim()

    return {
      content,
      model: data.model ?? model,
      usage: {
        inputTokens: data.usage?.input_tokens,
        outputTokens: data.usage?.output_tokens,
        totalTokens: (data.usage?.input_tokens ?? 0) + (data.usage?.output_tokens ?? 0),
      },
      metadata: request.metadata ?? {},
    }
  }

  private messagesUrl(): string {
    return this.baseUrl.endsWith('/v1') ? `${this.baseUrl}/messages` : `${this.baseUrl}/v1/messages`
  }
}
