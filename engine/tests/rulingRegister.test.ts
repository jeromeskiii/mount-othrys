import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FileRunJournal } from '../src/storage/RunJournal'
import { FileRulingRegister, createRuling } from '../src/storage/RulingRegister'
import { WorkflowRunner, workflowSucceeded } from '../src/workflow/runner'
import { TitanMode, WorkflowPhase, type WorkflowResult } from '../src/modes/types'
import type { TitanAdapter } from '../src/adapters/types'

const result: WorkflowResult = {
  mode: TitanMode.TALOS,
  phase: WorkflowPhase.EXECUTE,
  output: 'sensitive response',
  metadata: { correlationId: 'corr-1', error: 'Refused: shell syntax is not permitted' },
  status: 'needs_review',
  verification: {
    passed: false,
    checks: [{ name: 'policy', passed: false, status: 'failed', detail: 'Refused: shell syntax is not permitted' }],
  },
}

describe('separate run rulings', () => {
  it('redacts output and check detail, binds run IDs, and refuses overwrite', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-rulings-'))
    const store = new FileRulingRegister(dir)
    const ruling = createRuling('run_1234', result)
    await store.record(ruling)
    expect(await store.get('run_1234')).toEqual(ruling)
    const raw = await readFile(join(dir, '.sisyphus', 'rulings', 'run_1234.json'), 'utf8')
    expect(raw).not.toContain('sensitive response')
    expect(raw).not.toContain('Refused:')
    expect(ruling).toMatchObject({ verdict: 'needs_review', reason: 'policy_refusal', issuer: 'engine/outcome-v1' })
    await expect(store.record(ruling)).rejects.toMatchObject({ code: 'EEXIST' })
    await expect(store.get('../outside')).rejects.toThrow('Invalid run ID')
  })

  it('keeps review outcomes non-successful while recording the decision', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-review-run-'))
    const journal = new FileRunJournal(workdir)
    const adapter: TitanAdapter = {
      name: 'Talos', mode: TitanMode.TALOS,
      async execute() {
        return {
          output: 'possible answer',
          metadata: { error: 'Refused: shell syntax is not permitted' },
          passed: false,
          status: 'needs_review' as const,
          checks: [{ name: 'policy', passed: false, detail: 'Refused: shell syntax is not permitted' }],
        }
      },
    }
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), {
      rootDir: workdir, workdir, journal,
    })
    const outcome = await runner.run('probe', { rootDir: workdir, workdir })
    const id = String(outcome.metadata.runId)
    expect(workflowSucceeded(outcome)).toBe(false)
    expect(outcome.status).toBe('needs_review')
    expect((await journal.get(id))?.status).toBe('needs_review')
    expect((await new FileRulingRegister(workdir).get(id))?.verdict).toBe('needs_review')
  })

  it('does not return success if a ruling cannot be written', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-ruling-failure-'))
    const journal = new FileRunJournal(workdir)
    const adapter: TitanAdapter = {
      name: 'Talos', mode: TitanMode.TALOS,
      async execute() { return { output: 'ok', metadata: {}, passed: true, checks: [], status: 'completed' as const } },
    }
    const badRegister = { record: async () => { throw new Error('rulings unavailable') } } as unknown as FileRulingRegister
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), {
      rootDir: workdir, workdir, journal, rulings: badRegister,
    })
    await expect(runner.run('probe', { rootDir: workdir, workdir })).rejects.toThrow('rulings unavailable')
    expect((await journal.list())[0]?.status).toBe('failed')
  })
})
