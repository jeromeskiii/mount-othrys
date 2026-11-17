import type { LLMProvider, LLMRequest, LLMResponse } from './LLMProvider.js'

interface OpenAIProviderOptions {
  apiKey: string
  baseUrl?: string
  defaultModel?: string
  timeoutMs?: number
}

interface OpenAIResponse {
  model: string
  choices?: Array<{ message?: { content?: string } }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
  }
}

/** Hosts that serve a model without a credential, such as a local llama-server. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

export class OpenAIProvider implements LLMProvider {
  name = 'openai'
  private apiKey: string
  private baseUrl: string
  private defaultModel: string
  private timeoutMs: number
  private localEndpoint: boolean

  constructor(options: OpenAIProviderOptions) {
    this.apiKey = options.apiKey
    this.baseUrl = options.baseUrl ?? 'https://api.openai.com/v1'
    this.defaultModel = options.defaultModel ?? 'gpt-4o-mini'
    this.timeoutMs = Math.max(1, options.timeoutMs ?? 120_000)
    // A local llama-server has no credential, so requiring one there would
    // only mean inventing a fake secret to satisfy the client.
    this.localEndpoint = LOOPBACK_HOSTS.has(new URL(this.baseUrl).hostname)
  }

  async complete(request: LLMRequest): Promise<LLMResponse> {
    if (!this.apiKey.trim() && !this.localEndpoint) {
      throw new Error('OPENAI_API_KEY is required for the OpenAI provider')
    }
    const model = request.model ?? this.defaultModel
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs)
    const signal = request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.apiKey.trim()) {
      headers.authorization = `Bearer ${this.apiKey}`
    }
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model,
        messages: request.messages,
        temperature: request.temperature,
        max_tokens: request.maxTokens,
      }),
    })

    if (!response.ok) {
      throw new Error(`OpenAI request failed: ${response.status} ${await response.text()}`)
    }

    const data = (await response.json()) as OpenAIResponse
    const content = data.choices?.[0]?.message?.content ?? ''

    return {
      content,
      model: data.model ?? model,
      usage: {
        inputTokens: data.usage?.prompt_tokens,
        outputTokens: data.usage?.completion_tokens,
        totalTokens: data.usage?.total_tokens,
      },
      metadata: request.metadata ?? {},
    }
  }
}
