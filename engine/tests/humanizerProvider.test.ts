import { describe, expect, it, vi } from 'vitest'
import {
  HumanizerProvider,
  buildHumanizerPrompt,
  verifyHumanizerPromptFingerprint,
  HUMANIZER_PROMPT_FINGERPRINT,
} from '../src/providers/HumanizerProvider'

describe('HumanizerProvider', () => {
  it('verifies the byte-for-byte prompt fingerprint matches cc51d66b4c593fbe', () => {
    expect(HUMANIZER_PROMPT_FINGERPRINT).toBe('cc51d66b4c593fbe')
    expect(verifyHumanizerPromptFingerprint()).toBe(true)
  })

  it('builds the prompt with the exact instruction, stripped draft, and separator', () => {
    const draft = '   This is an AI draft.   '
    const prompt = buildHumanizerPrompt(draft)
    expect(prompt).toContain('Rewrite the text below so it reads like a person wrote it')
    expect(prompt).toContain('This is an AI draft.')
    expect(prompt.endsWith('\n\n### Rewritten:\n\n')).toBe(true)
  })

  it('sends an exact completion request with strict sampling parameters', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        content: 'This reads naturally.',
        tokens_evaluated: 42,
        tokens_predicted: 12,
        model: 'humanizer-12b-Q8_0',
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const provider = new HumanizerProvider({ baseUrl: 'http://127.0.0.1:8080' })
    const response = await provider.complete({
      messages: [{ role: 'user', content: 'Draft to rewrite' }],
      maxTokens: 512,
    })

    expect(response.content).toBe('This reads naturally.')
    expect(response.model).toBe('humanizer-12b-Q8_0')
    expect(response.usage?.inputTokens).toBe(42)
    expect(response.usage?.outputTokens).toBe(12)
    expect(response.usage?.totalTokens).toBe(54)
    expect(response.metadata.fingerprint).toBe('cc51d66b4c593fbe')

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8080/completion',
      expect.objectContaining({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: buildHumanizerPrompt('Draft to rewrite'),
          temperature: 1.0,
          top_p: 0.95,
          top_k: 0,
          min_p: 0.0,
          repeat_penalty: 1.0,
          n_predict: 512,
        }),
      }),
    )

    vi.unstubAllGlobals()
  })

  it('handles non-OK HTTP responses with an error', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'Service Unavailable',
    })
    vi.stubGlobal('fetch', fetchMock)

    const provider = new HumanizerProvider()
    await expect(
      provider.complete({ messages: [{ role: 'user', content: 'Draft' }] }),
    ).rejects.toThrow('Humanizer request failed: 503 Service Unavailable')

    vi.unstubAllGlobals()
  })

  it('propagates cancellation signals to the fetch call', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ content: 'done' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const controller = new AbortController()
    const provider = new HumanizerProvider({ timeoutMs: 1000 })

    await provider.complete({
      messages: [{ role: 'user', content: 'test' }],
      signal: controller.signal,
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8080/completion',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )

    controller.abort()
    vi.unstubAllGlobals()
  })
})
