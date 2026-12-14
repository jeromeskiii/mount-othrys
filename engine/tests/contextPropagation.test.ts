import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  CONTEXT_ENV_VAR,
  DIRECTIVE_SEPARATOR,
  buildEngineContext,
  buildTitanInvocation,
  resolveSystemPrompt,
  spawnPythonTitan,
} from '../src/adapters'
import { ThemisAdapter } from '../src/adapters/themis-adapter'
import { TITAN_REGISTRY } from '../src/modes/registry'
import type { TitanConfig } from '../src/modes/types'
import type { TitanInput } from '../src/adapters/types'
import type { LLMProvider, LLMRequest } from '../src/providers/LLMProvider'

const talos = TITAN_REGISTRY.talos

const routed: TitanInput = {
  prompt: 'inspect the repo',
  workdir: '/tmp/example',
  context: {
    systemPrompt: 'You are Talos of Mount Othrys.',
    mode: 'talos',
    phase: 'execute',
  },
}

/** Captures what an adapter actually asked the model for, without a network call. */
function recordingProvider(): { provider: LLMProvider; requests: LLMRequest[] } {
  const requests: LLMRequest[] = []
  const provider: LLMProvider = {
    name: 'recording',
    async complete(request) {
      requests.push(request)
      return { content: 'ok', model: 'recording', metadata: {} }
    },
  }
  return { provider, requests }
}

function systemMessageOf(requests: LLMRequest[]): string {
  return requests[0]?.messages.find(message => message.role === 'system')?.content ?? ''
}

const sandbox = mkdtempSync(join(tmpdir(), 'othrys-context-'))
afterAll(() => rmSync(sandbox, { recursive: true, force: true }))

describe('engine context propagation (MF-1)', () => {
  it('builds an envelope from the routed mode and workflow context', () => {
    expect(buildEngineContext(talos, routed)).toEqual({
      mode: 'talos',
      thinkingBudget: 32_000,
      maxTokens: 64_000,
      phase: 'execute',
      systemPrompt: 'You are Talos of Mount Othrys.',
    })
  })

  it('keeps mode defaults when no routed prompt fields are present', () => {
    expect(buildEngineContext(talos, { prompt: 'hi' })).toEqual({
      mode: 'talos',
      thinkingBudget: 32_000,
      maxTokens: 64_000,
    })
  })

  it('applies explicit engine settings over Titan defaults', () => {
    expect(buildEngineContext(talos, { prompt: 'hi' }, {
      provider: 'openai',
      model: 'claude-test',
      thinkingBudget: 4096,
      maxTokens: 8192,
    })).toMatchObject({
      mode: 'talos',
      provider: 'openai',
      model: 'claude-test',
      thinkingBudget: 4096,
      maxTokens: 8192,
    })
  })

  it('passes the envelope through the environment rather than argv', () => {
    const invocation = buildTitanInvocation(talos, routed, '/repo', {}, {})
    const decoded = JSON.parse(invocation.env[CONTEXT_ENV_VAR] as string)

    expect(decoded.systemPrompt).toBe('You are Talos of Mount Othrys.')
    expect(invocation.args).not.toContain('You are Talos of Mount Othrys.')
  })

  it('keeps global flags ahead of the Titan subcommand', () => {
    const invocation = buildTitanInvocation(talos, routed, '/repo', {}, {})
    expect(invocation.args.slice(0, 3)).toEqual(['-m', 'talos', '--json'])
  })

  it('runs the worker in the mission workdir', () => {
    expect(buildTitanInvocation(talos, routed, '/repo', {}, {}).cwd).toBe('/tmp/example')
    expect(buildTitanInvocation(talos, { prompt: 'hi' }, '/repo', {}, {}).cwd).toBe('/repo')
  })

  it('prepends the engine directive without discarding the worker prompt', () => {
    const composed = resolveSystemPrompt('WORKER PROMPT', routed.context)

    expect(composed).toBe(`You are Talos of Mount Othrys.${DIRECTIVE_SEPARATOR}WORKER PROMPT`)
    expect(composed).toContain('WORKER PROMPT')
  })

  it('leaves the worker prompt untouched when the engine sends no directive', () => {
    expect(resolveSystemPrompt('WORKER PROMPT', undefined)).toBe('WORKER PROMPT')
    expect(resolveSystemPrompt('WORKER PROMPT', { mode: 'talos' })).toBe('WORKER PROMPT')
  })

  it('native adapters merge the routed directive instead of replacing their own prompt', async () => {
    const { provider, requests } = recordingProvider()
    const adapter = new ThemisAdapter({ apiKey: 'unused', provider })

    const result = await adapter.execute({
      prompt: 'review this design',
      context: { systemPrompt: 'You are Themis of Mount Othrys: strategic technical advisor.' },
    })

    expect(result.passed).toBe(true)
    const system = systemMessageOf(requests)
    expect(system).toContain('You are Themis of Mount Othrys: strategic technical advisor.')
    expect(system).toContain('Strategic Technical Advisor')
    expect(system).toContain(DIRECTIVE_SEPARATOR)
  })

  it('keeps native provider token requests within the engine budget', async () => {
    const { provider, requests } = recordingProvider()
    const adapter = new ThemisAdapter({ apiKey: 'unused', provider, maxTokens: 16_000 })

    await adapter.execute({ prompt: 'review this design' })

    expect(requests[0]?.maxTokens).toBe(16_000)
  })

  it('delivers the envelope to a real child process', async () => {
    const script = join(sandbox, 'echo-context.sh')
    writeFileSync(script, `#!/bin/sh\nprintf "%s" "$OTHRYS_CONTEXT"\n`, 'utf8')
    chmodSync(script, 0o755)

    const titan: TitanConfig = { ...talos, pythonBinary: script }
    const result = await spawnPythonTitan(
      titan,
      { ...routed, workdir: sandbox },
      '/repo',
      {},
      {},
    )

    expect(result.passed).toBe(true)
    expect(JSON.parse(result.output)).toEqual({
      mode: 'talos',
      thinkingBudget: 32_000,
      maxTokens: 64_000,
      phase: 'execute',
      systemPrompt: 'You are Talos of Mount Othrys.',
    })
  })

  it('forwards streamed Python worker tool events without adding them to stderr', async () => {
    const script = join(sandbox, 'tool-events.sh')
    const prefix = `${String.fromCharCode(30)}OTHRYS_TOOL_EVENT:`
    const events = [
      { type: 'tool:start', tool: 'read', input: { path: 'README.md' } },
      { type: 'tool:complete', tool: 'read', success: true, output: 'contents' },
    ]
    writeFileSync(script, [
      '#!/bin/sh',
      ...events.map(event => `printf '%s\\n' '${prefix}${JSON.stringify(event)}' >&2`),
      `printf '%s' '{"output":"worker completed","passed":true}'`,
    ].join('\n'), 'utf8')
    chmodSync(script, 0o755)
    const received: unknown[] = []
    const titan: TitanConfig = { ...talos, pythonBinary: script }
    const result = await spawnPythonTitan(
      titan,
      { ...routed, workdir: sandbox, onToolEvent: event => received.push(event) },
      '/repo',
      {},
      {},
    )

    expect(result.passed).toBe(true)
    expect(received).toEqual(events)
    expect(result.metadata.stderr).toBeUndefined()
  })

  it('fails closed when a worker exits successfully without producing output', async () => {
    const script = join(sandbox, 'empty-response.sh')
    writeFileSync(script, '#!/bin/sh\nexit 0\n', 'utf8')
    chmodSync(script, 0o755)

    const titan: TitanConfig = { ...talos, pythonBinary: script }
    const result = await spawnPythonTitan(titan, { ...routed, workdir: sandbox }, '/repo', {}, {})

    expect(result.passed).toBe(false)
    expect(result.status).toBe('failed')
    expect(result.checks).toEqual([
      { name: 'output', passed: false, detail: 'Titan exited without producing a result' },
    ])
  })

  it('forwards the mode writable scope to Python workers', () => {
    const invocation = buildTitanInvocation(
      { ...TITAN_REGISTRY.coeus },
      { prompt: 'plan this', workdir: sandbox },
      '/repo',
      {},
      {},
    )

    expect(invocation.env.OTHRYS_WRITABLE_PATHS).toBe('.sisyphus/')
  })

  it('forwards only the selected MartLLM credential to a worker', () => {
    const invocation = buildTitanInvocation(
      talos, { prompt: 'ping', workdir: sandbox }, '/repo', {},
      { martllm: 'test-martllm-key', openai: 'unrelated-key' },
      { provider: 'martllm', model: 'vendor/model' },
    )
    expect(invocation.env.OTHRYS_PROVIDER).toBe('martllm')
    expect(invocation.env.MARTLLM_API_KEY).toBe('test-martllm-key')
    expect(invocation.env.OPENAI_API_KEY).toBeUndefined()
    expect(invocation.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(JSON.parse(invocation.env[CONTEXT_ENV_VAR] as string).model).toBe('vendor/model')
  })

  it('gives Kronos the workdir scope its delegated Titans need', () => {
    const invocation = buildTitanInvocation(
      { ...TITAN_REGISTRY.kronos },
      { prompt: 'coordinate this release', workdir: sandbox },
      '/repo',
      {},
      {},
    )

    expect(invocation.env.OTHRYS_WRITABLE_PATHS).toBe('.')
  })

  it('confines the Python worker process to its declared write roots', async () => {
    const script = join(sandbox, 'restricted-worker.sh')
    const outsideScope = join(sandbox, 'outside-scope.txt')
    const insideScope = join(sandbox, '.sisyphus', 'inside-scope.txt')
    writeFileSync(script, [
      '#!/bin/sh',
      `printf blocked > '${outsideScope}' 2>/dev/null`,
      `printf allowed > '${insideScope}'`,
      `printf '%s' '{"output":"worker completed","passed":true}'`,
    ].join('\n'), 'utf8')
    chmodSync(script, 0o755)
    const titan: TitanConfig = { ...TITAN_REGISTRY.coeus, pythonBinary: script }

    const result = await spawnPythonTitan(titan, { ...routed, workdir: sandbox }, '/repo', {}, {})

    expect(result.passed).toBe(true)
    expect(existsSync(outsideScope)).toBe(false)
    expect(existsSync(insideScope)).toBe(true)
  })

  it('cancels an active Python worker when its signal is aborted', async () => {
    const script = join(sandbox, 'long-running-worker.sh')
    writeFileSync(script, '#!/bin/sh\nexec sleep 30\n', 'utf8')
    chmodSync(script, 0o755)
    const controller = new AbortController()
    const titan: TitanConfig = { ...talos, pythonBinary: script }
    const resultPromise = spawnPythonTitan(
      titan,
      { ...routed, workdir: sandbox, signal: controller.signal },
      '/repo',
      {},
      {},
    )

    controller.abort()
    const result = await resultPromise

    expect(result.passed).toBe(false)
    expect(result.metadata.cancelled).toBe(true)
    expect(result.checks[0]?.name).toBe('cancelled')
  })

  it('uses the shared Talos worker for Heracles execution', () => {
    const invocation = buildTitanInvocation(
      { ...TITAN_REGISTRY.heracles },
      { prompt: 'finish this now', workdir: sandbox },
      '/repo',
      { talos: '/repo/talos/.venv/bin/python' },
      {},
    )

    expect(invocation.pythonBin).toBe('/repo/talos/.venv/bin/python')
    expect(invocation.args.slice(0, 4)).toEqual(['-m', 'talos', '--json', 'ask'])
    expect(JSON.parse(invocation.env[CONTEXT_ENV_VAR] as string).mode).toBe('heracles')
    expect(invocation.env.TALOS_STATE_DIR).toBe(`${sandbox}/.sisyphus/talos-sessions`)
  })

  it('keeps Kronos campaign state inside the mission workdir', () => {
    const invocation = buildTitanInvocation(
      TITAN_REGISTRY.kronos,
      { prompt: 'coordinate this', workdir: sandbox },
      '/repo',
      {},
      {},
    )

    expect(invocation.env.OTHRYS_STATE_DIR).toBe(`${sandbox}/.sisyphus`)
  })

  it('marks a draft-only Python response as intermediate', async () => {
    const script = join(sandbox, 'draft-response.sh')
    writeFileSync(
      script,
      `#!/bin/sh\nprintf '%s' '{"output":"{\\"phase\\":\\"inquiry\\",\\"draft\\":\\"/tmp/draft.md\\"}","passed":true}'\n`,
      'utf8',
    )
    chmodSync(script, 0o755)

    const titan: TitanConfig = { ...TITAN_REGISTRY.coeus, pythonBinary: script }
    const result = await spawnPythonTitan(titan, { ...routed, workdir: sandbox }, '/repo', {}, {})

    expect(result.status).toBe('intermediate')
    expect(result.passed).toBe(false)
    expect(result.checks[0]?.name).toBe('workflow')
    expect(result.checks[0]?.detail).toContain('coeus continue /tmp/draft.md')
  })

  it('marks a top-level design response as intermediate with its continuation', async () => {
    const script = join(sandbox, 'design-response.sh')
    writeFileSync(
      script,
      `#!/bin/sh\nprintf '%s' '{"status":"intermediate","phase":"design","message":"Design boulder created: demo. No tasks executed.","continuation":"./bin/mount-othrys atlas run demo"}'\n`,
      'utf8',
    )
    chmodSync(script, 0o755)

    const titan: TitanConfig = { ...TITAN_REGISTRY.atlas, pythonBinary: script }
    const result = await spawnPythonTitan(titan, { ...routed, workdir: sandbox }, '/repo', {}, {})

    expect(result.status).toBe('intermediate')
    expect(result.passed).toBe(false)
    expect(result.output).toBe('Design boulder created: demo. No tasks executed.')
    expect(result.checks[0]?.detail).toContain('atlas run demo')
  })

  it('marks a top-level failed response as failed', async () => {
    const script = join(sandbox, 'failed-response.sh')
    writeFileSync(
      script,
      `#!/bin/sh\nprintf '%s' '{"status":"failed","passed":false,"summary":"tool refused","error":"Refused: outside writable scope"}'\n`,
      'utf8',
    )
    chmodSync(script, 0o755)

    const titan: TitanConfig = { ...TITAN_REGISTRY.talos, pythonBinary: script }
    const result = await spawnPythonTitan(titan, { ...routed, workdir: sandbox }, '/repo', {}, {})

    expect(result.status).toBe('failed')
    expect(result.passed).toBe(false)
    expect(result.output).toBe('tool refused')
    expect(result.checks[0]?.detail).toBe('Refused: outside writable scope')
  })
})
