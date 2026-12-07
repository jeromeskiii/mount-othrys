import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FileRunJournal } from '../src/storage/RunJournal'
import { EventBus } from '../src/engine/EventBus'
import { describeToolCall, renderProgress } from '../src/workflow/progress'
import type { WorkflowPhase } from '../src/modes/types'

/**
 * Run listing survives a directory that holds more than run records.
 *
 * macOS writes an AppleDouble `._name` sibling for every file on a volume
 * without native extended attributes. `._run_x.json` ends in `.json`, so the
 * suffix filter read the resource fork as a record and the JSON parse threw.
 * Every command that lists runs failed on such a volume.
 */

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'othrys-journal-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const record = (id: string) => ({
  id,
  prompt: 'probe',
  mode: 'talos',
  phase: 'execute' as WorkflowPhase,
  status: 'completed' as const,
  startedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

describe('run journal listing', () => {
  // The journal keeps its records under <root>/.sisyphus/runs, so a fixture
  // planted at <root> would never reach the listing that this exercises.
  const journalDir = (root: string) => join(root, '.sisyphus', 'runs')

  it('ignores AppleDouble siblings instead of failing the whole listing', async () => {
    const journal = new FileRunJournal(dir)
    await journal.start(record('run_keep'))

    // The exact shape macOS writes: a resource-fork header, not JSON.
    await writeFile(
      join(journalDir(dir), '._run_keep.json'),
      Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00, 0x4d, 0x61, 0x63]),
    )

    const records = await journal.list()
    expect(records.map(entry => entry.id)).toEqual(['run_keep'])
  })

  it('keeps intact records when one file is corrupt', async () => {
    const journal = new FileRunJournal(dir)
    await journal.start(record('run_good'))
    await writeFile(join(journalDir(dir), 'run_bad.json'), '{ not json')

    const records = await journal.list()
    expect(records.map(entry => entry.id)).toEqual(['run_good'])
  })
})

/**
 * Progress rendering. The engine emitted lifecycle events with no subscriber,
 * so a long run printed nothing until it finished.
 */
function capture(): { stream: { write: (chunk: string) => boolean }; lines: string[] } {
  const lines: string[] = []
  return {
    stream: {
      write: (chunk: string) => {
        lines.push(chunk.replace(/\n$/, ''))
        return true
      },
    },
    lines,
  }
}

describe('progress rendering', () => {
  it('reports the route and each phase', () => {
    const { stream, lines } = capture()
    const { eventBus } = renderProgress({ stream: stream as unknown as NodeJS.WriteStream })

    eventBus.emit('route:complete', {
      result: { mode: 'talos', reason: 'Trigger match', config: { name: 'Talos' } },
    } as never)
    eventBus.emit('phase:start', { phase: 'execute' as WorkflowPhase, mode: 'talos' })

    expect(lines.join('\n')).toContain('Talos')
    expect(lines.join('\n')).toContain('executing')
  })

  it('reports a failed tool without hiding the success path', () => {
    const { stream, lines } = capture()
    const { eventBus } = renderProgress({ stream: stream as unknown as NodeJS.WriteStream })

    eventBus.emit('tool:start', { tool: 'bash', input: { command: 'pytest' } })
    eventBus.emit('tool:complete', { tool: 'bash', success: true, output: 'ok' })
    eventBus.emit('tool:complete', { tool: 'bash', success: false, output: 'boom' })

    expect(lines.filter(line => line.includes('pytest'))).toHaveLength(1)
    expect(lines.filter(line => line.includes('failed'))).toHaveLength(1)
  })

  it('lists each failed verification check', () => {
    const { stream, lines } = capture()
    const { eventBus } = renderProgress({ stream: stream as unknown as NodeJS.WriteStream })

    eventBus.emit('verification:complete', {
      result: {
        passed: false,
        checks: [
          { name: 'build', passed: false, detail: 'tsc exited 2' },
          { name: 'lint', passed: true, detail: 'clean' },
        ],
      },
    } as never)

    expect(lines.join('\n')).toContain('verification failed (1 of 2)')
    expect(lines.join('\n')).toContain('tsc exited 2')
  })

  it('stays silent when the caller asked for no progress', () => {
    const { stream, lines } = capture()
    const { eventBus } = renderProgress({
      stream: stream as unknown as NodeJS.WriteStream,
      quiet: true,
    })
    eventBus.emit('phase:start', { phase: 'execute' as WorkflowPhase, mode: 'talos' })
    expect(lines).toEqual([])
  })

  it('survives a broken output stream', () => {
    const stream = {
      write: () => {
        throw new Error('EPIPE')
      },
    }
    const { eventBus, dispose } = renderProgress({
      stream: stream as unknown as NodeJS.WriteStream,
    })
    expect(() =>
      eventBus.emit('phase:start', { phase: 'execute' as WorkflowPhase, mode: 'talos' }),
    ).not.toThrow()
    dispose()
  })

  it('detaches its listeners so a second run renders once', () => {
    const { stream, lines } = capture()
    const { eventBus, dispose } = renderProgress({
      stream: stream as unknown as NodeJS.WriteStream,
    })
    dispose()
    eventBus.emit('phase:start', { phase: 'execute' as WorkflowPhase, mode: 'talos' })
    expect(lines).toEqual([])
  })
})

describe('tool call description', () => {
  it('collapses whitespace and bounds the length', () => {
    expect(describeToolCall('bash', { command: 'pytest\n  tests' })).toBe('bash: pytest tests')
    const long = describeToolCall('bash', { command: 'x'.repeat(500) })
    expect(long.length).toBeLessThanOrEqual(120 + 'bash: '.length)
    expect(long.endsWith('...')).toBe(true)
  })

  it('names the tool when it has no useful input', () => {
    expect(describeToolCall('bash', null)).toBe('bash')
    expect(describeToolCall('bash', {})).toBe('bash: {}')
  })
})

describe('event bus lifecycle', () => {
  it('drops every listener', () => {
    const bus = new EventBus()
    let calls = 0
    bus.on('phase:start', () => {
      calls += 1
    })
    bus.removeAllListeners()
    bus.emit('phase:start', { phase: 'execute' as WorkflowPhase, mode: 'talos' })
    expect(calls).toBe(0)
  })
})
