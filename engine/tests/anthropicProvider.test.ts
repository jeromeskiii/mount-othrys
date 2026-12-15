import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnthropicProvider } from '../src/providers/AnthropicProvider'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('AnthropicProvider', () => {
  it('rejects a missing API key before making a request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(new AnthropicProvider({ apiKey: '   ' }).complete({ messages: [] }))
      .rejects.toThrow('The Anthropic provider needs ANTHROPIC_API_KEY')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends the Messages API request and parses text and usage', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      model: 'claude-test',
      content: [{ type: 'text', text: 'anthropic answer' }],
      usage: { input_tokens: 11, output_tokens: 7 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const provider = new AnthropicProvider({
      apiKey: 'test-key',
      baseUrl: 'https://example.test',
      defaultModel: 'claude-test',
    })
    const result = await provider.complete({
      messages: [
        { role: 'system', content: 'system instructions' },
        { role: 'user', content: 'review this design' },
      ],
      maxTokens: 1234,
      temperature: 0.2,
      metadata: { workdir: '/tmp/project' },
    })

    expect(result.content).toBe('anthropic answer')
    expect(result.model).toBe('claude-test')
    expect(result.usage).toEqual({ inputTokens: 11, outputTokens: 7, totalTokens: 18 })
    expect(result.metadata).toEqual({ workdir: '/tmp/project' })

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://example.test/v1/messages')
    expect(init.headers).toMatchObject({
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'x-api-key': 'test-key',
    })
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body).toMatchObject({
      model: 'claude-test',
      max_tokens: 1234,
      temperature: 0.2,
      system: 'system instructions',
      messages: [{ role: 'user', content: 'review this design' }],
    })
  })

  it('does not duplicate /v1 when the base URL already includes it', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      model: 'claude-test',
      content: [{ type: 'text', text: 'ok' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await new AnthropicProvider({ apiKey: 'test-key', baseUrl: 'https://example.test/v1' })
      .complete({ messages: [{ role: 'user', content: 'hello' }] })

    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://example.test/v1/messages')
  })

  it('requires a non-system message', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(new AnthropicProvider({ apiKey: 'test-key' }).complete({
      messages: [{ role: 'system', content: 'only system' }],
    })).rejects.toThrow('at least one user message')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports an API error with its status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('overloaded', { status: 529 })))

    await expect(new AnthropicProvider({ apiKey: 'test-key' }).complete({
      messages: [{ role: 'user', content: 'hello' }],
    })).rejects.toThrow('Anthropic request failed: 529')
  })

  it('accepts a caller cancellation signal', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      model: 'claude-test',
      content: [{ type: 'text', text: 'ok' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const provider = new AnthropicProvider({ apiKey: 'test-key' })

    await provider.complete({
      messages: [{ role: 'user', content: 'hello' }],
      signal: controller.signal,
    })

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    controller.abort()
  })
})
