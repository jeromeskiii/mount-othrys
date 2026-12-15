import { describe, expect, it, vi } from 'vitest'
import { ThemisAdapter } from '../src/adapters/themis-adapter'
import { TitanMode } from '../src/modes/types'
import type { TitanInput } from '../src/adapters/types'

/**
 * Which backend answers the consultation.
 *
 * `provider=humanizer` has to reach a local llama-server. Before this was
 * wired, the setting was accepted by the CLI, ignored by the native adapter
 * and fatal for every Python worker.
 */
const input: TitanInput = { prompt: 'Give one recommendation.' }

describe('themis provider selection', () => {
  it('uses the hosted OpenAI API by default', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      model: 'gpt-4o',
      choices: [{ message: { content: 'hosted answer' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = new ThemisAdapter({ apiKey: 'test-key', model: 'gpt-4o' })
    const result = await adapter.execute(input)

    expect(result.passed).toBe(true)
    expect(result.output).toBe('hosted answer')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.openai.com/v1/chat/completions')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-key')
  })

  it('uses a local llama-server when the humanizer backend is selected', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      model: 'local-model',
      choices: [{ message: { content: 'local answer' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = new ThemisAdapter({
      apiKey: '',
      backend: 'humanizer',
      humanizerBaseUrl: 'http://127.0.0.1:8080',
      model: 'local-model',
    })
    const result = await adapter.execute(input)

    expect(result.passed).toBe(true)
    expect(result.output).toBe('local answer')
    const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:8080/v1/chat/completions')
  })

  it('uses MartLLM only when explicitly selected', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      model: 'vendor/model',
      choices: [{ message: { content: 'martllm answer' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = new ThemisAdapter({
      apiKey: 'test-martllm-key',
      backend: 'martllm',
      model: 'vendor/model',
    })
    const result = await adapter.execute(input)
    expect(result.output).toBe('martllm answer')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.martllm.com/v1/chat/completions')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-martllm-key')
    expect(JSON.parse(init.body as string).model).toBe('vendor/model')
  })

  it('uses the Anthropic Messages API when the Anthropic backend is selected', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      model: 'claude-test',
      content: [{ type: 'text', text: 'anthropic answer' }],
      usage: { input_tokens: 3, output_tokens: 2 },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = new ThemisAdapter({
      apiKey: 'anthropic-key',
      backend: 'anthropic',
      model: 'claude-test',
    })
    const result = await adapter.execute(input)

    expect(result.passed).toBe(true)
    expect(result.output).toBe('anthropic answer')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.anthropic.com/v1/messages')
    expect((init.headers as Record<string, string>)['x-api-key']).toBe('anthropic-key')
    vi.unstubAllGlobals()
  })

  it('does not need a credential for the local server', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      model: 'local-model',
      choices: [{ message: { content: 'local answer' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const adapter = new ThemisAdapter({
      apiKey: '',
      backend: 'humanizer',
      humanizerBaseUrl: 'http://127.0.0.1:8080',
    })
    const result = await adapter.execute(input)

    expect(result.passed).toBe(true)
    expect(result.metadata.mode).toBe(TitanMode.THEMIS)
  })
})
