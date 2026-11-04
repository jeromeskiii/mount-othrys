import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FileRunJournal, createRunId } from '../src/storage/RunJournal'
import { TitanMode, WorkflowPhase } from '../src/modes/types'

function runningRecord(id: string) {
  const now = new Date().toISOString()
  return {
    id,
    correlationId: `corr_${id}`,
    prompt: 'inspect the project',
    mode: TitanMode.TALOS,
    phase: WorkflowPhase.EXECUTE,
    status: 'running' as const,
    startedAt: now,
    updatedAt: now,
  }
}

describe('FileRunJournal', () => {
  it('persists a completed lifecycle atomically', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-runs-'))
    const journal = new FileRunJournal(root)
    const id = createRunId()

    await journal.start(runningRecord(id))
    await journal.complete(id, {
      status: 'completed',
      output: 'done',
      metadata: { source: 'test' },
      verification: { passed: true, checks: [] },
    })

    const records = await journal.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ id, status: 'completed', output: 'done' })
    expect(records[0]?.completedAt).toBeTypeOf('string')
  })

  it('reconciles active runs as interrupted after restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-runs-'))
    const first = new FileRunJournal(root)
    const id = createRunId()
    await first.start({ ...runningRecord(id), ownerPid: 999_999_999 })

    const recovered = await new FileRunJournal(root).reconcileInterrupted()

    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toMatchObject({
      id,
      status: 'interrupted',
      error: 'Workflow process restarted before the run completed',
    })
    expect((await first.list())[0]?.status).toBe('interrupted')
  })

  it('removes only the requested terminal record', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-runs-'))
    const journal = new FileRunJournal(root)
    const id = createRunId()
    await journal.start(runningRecord(id))
    await journal.complete(id, { status: 'failed', error: 'test failure' })

    await expect(journal.remove(id)).resolves.toBe(true)
    await expect(journal.remove(id)).resolves.toBe(false)
    await expect(journal.list()).resolves.toEqual([])
  })

  it('does not interrupt a run owned by a live process', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-runs-'))
    const journal = new FileRunJournal(root)
    const id = createRunId()
    await journal.start({ ...runningRecord(id), ownerPid: process.pid })

    await expect(journal.reconcileInterrupted()).resolves.toEqual([])
    await expect(journal.list()).resolves.toMatchObject([{ id, status: 'running', ownerPid: process.pid }])
  })
})
