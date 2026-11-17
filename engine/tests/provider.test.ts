import { describe, expect, it, vi } from 'vitest'
import { OpenAIProvider } from '../src/providers/OpenAIProvider'

describe('OpenAIProvider configuration', () => {
  it('rejects a missing API key before making a request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(new OpenAIProvider({ apiKey: '   ' }).complete({ messages: [] })).rejects.toThrow(
      'The OpenAI provider needs OPENAI_API_KEY',
    )
    expect(fetchMock).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('sends a configured request and parses the response', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        model: 'test-model',
        choices: [{ message: { content: 'ok' } }],
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await new OpenAIProvider({ apiKey: 'test-key', baseUrl: 'https://example.test' }).complete({
      messages: [{ role: 'user', content: 'hello' }],
    })

    expect(result.content).toBe('ok')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://example.test/chat/completions',
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: 'Bearer test-key' }),
        signal: expect.any(AbortSignal),
      }),
    )
    vi.unstubAllGlobals()
  })

  it('accepts a caller cancellation signal alongside the provider timeout', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ model: 'test-model', choices: [{ message: { content: 'ok' } }] }),
    })
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    const provider = new OpenAIProvider({ apiKey: 'test-key', timeoutMs: 1000 })

    await provider.complete({ messages: [{ role: 'user', content: 'hello' }], signal: controller.signal })

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    controller.abort()
    vi.unstubAllGlobals()
  })
})
