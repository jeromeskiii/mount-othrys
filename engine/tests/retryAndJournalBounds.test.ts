import { describe, expect, it } from 'vitest'
import { WorkflowRunner, boundForJournal, workflowSucceeded } from '../src/workflow/runner'
import { TitanMode } from '../src/modes/types'
import type { TitanAdapter, TitanInput, TitanOutput } from '../src/adapters/types'

/**
 * Retry classification, exercised through the runner rather than the predicate.
 *
 * `--retries` exists for transient provider failures. Before this coverage the
 * predicate matched only the words "timed out", "temporarily", and
 * "unavailable", so a rate limit and a dropped connection — the failures the
 * flag is for — never retried. Every case below runs the real work path and
 * counts the adapter's invocations.
 */

class CountingAdapter implements TitanAdapter {
  name = 'Counting'
  mode = TitanMode.TALOS
  calls = 0

  constructor(private readonly detail: string) {}

  async execute(_input: TitanInput): Promise<TitanOutput> {
    this.calls += 1
    return {
      output: this.detail,
      metadata: {},
      passed: false,
      checks: [{ name: 'spawn', passed: false, detail: this.detail }],
    }
  }
}

async function attemptsFor(detail: string, maxAttempts = 3): Promise<number> {
  const adapter = new CountingAdapter(detail)
  const runner = new WorkflowRunner(
    new Map([[TitanMode.TALOS, adapter as unknown as TitanAdapter]]),
    { rootDir: process.cwd(), workdir: process.cwd() },
  )
  await runner.run('probe', {
    rootDir: process.cwd(),
    workdir: process.cwd(),
    maxAttempts,
    retryDelayMs: 0,
  })
  return adapter.calls
}

describe('transient provider failures retry', () => {
  const transient = [
    'openai.RateLimitError: 429 Too Many Requests',
    'anthropic.APIConnectionError: Connection error.',
    'openai.APIError: The server is overloaded',
    'Error: 503 Service Unavailable',
    'Error: 502 Bad Gateway',
    'read ECONNRESET',
    'connect ECONNREFUSED 127.0.0.1:8080',
    'getaddrinfo EAI_AGAIN api.openai.com',
    'Process timed out',
  ]

  for (const detail of transient) {
    it(`retries: ${detail}`, async () => {
      expect(await attemptsFor(detail)).toBe(3)
    })
  }
})

describe('permanent failures do not retry', () => {
  const permanent = [
    'Runtime or worker binary not found: python3 / python3',
    'Error: Invalid API key',
    'openai.AuthenticationError: 401 Incorrect API key provided',
    'openai.NotFoundError: 404 model not found',
    'Error: Unsupported LLM provider: foo',
  ]

  for (const detail of permanent) {
    it(`does not retry: ${detail}`, async () => {
      expect(await attemptsFor(detail)).toBe(1)
    })
  }
})

describe('aggregate worker budget', () => {
  // gstack-timing-ok: the 50ms budget is the behavior under test, not a perf bound.
  it('cancels a running worker instead of treating a late answer as success', async () => {
    const adapter: TitanAdapter = {
      name: 'Slow Talos', mode: TitanMode.TALOS,
      async execute(input: TitanInput): Promise<TitanOutput> {
        await new Promise<void>(resolve => input.signal?.addEventListener('abort', () => resolve(), { once: true }))
        return { output: 'late answer', metadata: {}, passed: true, status: 'completed', checks: [] }
      },
    }
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), { rootDir: process.cwd() })
    const result = await runner.run('probe', { rootDir: process.cwd(), maxWorkerSeconds: 0.05 })
    expect(result.status).toBe('failed')
    expect(result.metadata.workerBudgetExceeded).toBe(true)
    expect(workflowSucceeded(result)).toBe(false)
  })

  // gstack-timing-ok: same 50ms budget drives the retry-delay cancellation.
  it('bounds retry delays with the same budget rather than resetting the clock', async () => {
    const adapter = new CountingAdapter('openai.RateLimitError: 429 Too Many Requests')
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), { rootDir: process.cwd() })
    const result = await runner.run('probe', {
      rootDir: process.cwd(), maxAttempts: 4, retryDelayMs: 1_000, maxWorkerSeconds: 0.05,
    })
    expect(adapter.calls).toBe(1)
    expect(result.metadata.workerBudgetExceeded).toBe(true)
    expect(result.status).toBe('failed')
  })
})

describe('journal output bound', () => {
  it('leaves output at the limit untouched', () => {
    const short = 'x'.repeat(16_000)
    expect(boundForJournal(short)).toBe(short)
  })

  it('states the loss when it truncates instead of dropping silently', () => {
    const long = 'y'.repeat(20_000)
    const bounded = boundForJournal(long)

    expect(bounded.length).toBeGreaterThan(16_000)
    expect(bounded).toContain('journal truncated 4000 of 20000 chars')
    expect(bounded.startsWith('y'.repeat(16_000))).toBe(true)
  })
})
