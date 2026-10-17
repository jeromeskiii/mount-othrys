import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ModeEngine } from '../src/engine/ModeEngine'
import { EventBus } from '../src/engine/EventBus'
import { TitanMode, WorkflowPhase } from '../src/modes/types'
import type { TitanAdapter, TitanInput, TitanOutput } from '../src/adapters/types'

class FakeAdapter implements TitanAdapter {
  name = 'Fake Talos'
  mode = TitanMode.TALOS

  async execute(input: TitanInput): Promise<TitanOutput> {
    return {
      output: `executed: ${input.prompt}`,
      metadata: { fake: true },
      passed: true,
      checks: [],
    }
  }
}

describe('ModeEngine', () => {
  it('routes and executes through WorkflowRunner', async () => {
    const adapters = new Map<string, TitanAdapter>([
      [TitanMode.TALOS, new FakeAdapter()],
    ])

    const engine = new ModeEngine({
      adapters,
      rootDir: process.cwd(),
    })

    const result = await engine.run('hello')
    expect(result.mode).toBe(TitanMode.TALOS)
    expect(result.phase).toBe(WorkflowPhase.EXECUTE)
    expect(result.output).toContain('executed: hello')
  })

  it('emits route and workflow events', async () => {
    const events: string[] = []
    const eventBus = new EventBus()
    eventBus.on('route:start', () => events.push('route:start'))
    eventBus.on('route:complete', () => events.push('route:complete'))
    eventBus.on('workflow:complete', () => events.push('workflow:complete'))

    const adapters = new Map<string, TitanAdapter>([
      [TitanMode.TALOS, new FakeAdapter()],
    ])

    const engine = new ModeEngine({
      adapters,
      eventBus,
      rootDir: process.cwd(),
      workdir: undefined,
    })

    await engine.run('hello')

    expect(events).toEqual(['route:start', 'route:complete', 'workflow:complete'])
  })

  it('uses explicit titan override', async () => {
    const adapters = new Map<string, TitanAdapter>([
      [TitanMode.TALOS, new FakeAdapter()],
    ])

    const engine = new ModeEngine({
      adapters,
      rootDir: process.cwd(),
    })

    const result = await engine.run('anything', { titanOverride: 'talos' })
    expect(result.mode).toBe(TitanMode.TALOS)
  })

  it('does not report an intermediate adapter result as completed', async () => {
    const adapter: TitanAdapter = {
      name: 'Drafting Coeus',
      mode: TitanMode.COEUS,
      async execute(): Promise<TitanOutput> {
        return {
          output: '{"phase":"inquiry","draft":"/tmp/draft.md"}',
          metadata: { draft: true },
          passed: false,
          status: 'intermediate',
          checks: [{ name: 'workflow', passed: false, detail: 'draft pending answers' }],
        }
      },
    }
    const engine = new ModeEngine({
      adapters: new Map([[TitanMode.COEUS, adapter]]),
      rootDir: process.cwd(),
    })

    const result = await engine.run('plan this feature')

    expect(result.status).toBe('intermediate')
    expect(result.verification.passed).toBe(false)
  })

  it('does not execute target verification scripts unless explicitly requested', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-verify-'))
    const marker = join(workdir, 'verification-ran.txt')
    await writeFile(
      join(workdir, 'package.json'),
      JSON.stringify({ scripts: { test: `node -e "require('node:fs').writeFileSync('${marker}', 'ran')"` } }),
    )
    const adapters = new Map<string, TitanAdapter>([[TitanMode.TALOS, new FakeAdapter()]])
    const engine = new ModeEngine({ adapters, rootDir: process.cwd() })

    const result = await engine.run('hello', { workdir })

    expect(result.verification.passed).toBe(true)
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('executes target verification scripts only when explicitly requested', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-verify-'))
    const marker = join(workdir, 'verification-ran.txt')
    await writeFile(
      join(workdir, 'package.json'),
      JSON.stringify({ scripts: { test: `node -e "require('node:fs').writeFileSync('${marker}', 'ran')"` } }),
    )
    const adapters = new Map<string, TitanAdapter>([[TitanMode.TALOS, new FakeAdapter()]])
    const engine = new ModeEngine({ adapters, rootDir: process.cwd() })

    const result = await engine.run('hello', { workdir, verifyTarget: true })

    expect(result.verification.passed).toBe(true)
    await expect(readFile(marker, 'utf8')).resolves.toBe('ran')
  })
})
