import { mkdtemp, writeFile, mkdir } from 'node:fs/promises'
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

  /**
   * `runs show` resolves one id. It once did that by listing every record,
   * which made a single lookup cost the whole journal. These pin the direct
   * path and the error semantics that path must keep.
   */
  describe('get', () => {
    it('returns one record by id without reading the rest', async () => {
      const root = await mkdtemp(join(tmpdir(), 'othrys-runs-'))
      const journal = new FileRunJournal(root)
      const wanted = createRunId()
      await journal.start(runningRecord(wanted))
      // A corrupt sibling: `list` tolerates it, and `get` must not read it.
      await mkdir(join(root, '.sisyphus', 'runs'), { recursive: true })
      await writeFile(join(root, '.sisyphus', 'runs', 'run_broken.json'), '{ not json')

      const record = await journal.get(wanted)
      expect(record).toMatchObject({ id: wanted, status: 'running' })
    })

    it('returns null for an id the journal does not hold', async () => {
      const root = await mkdtemp(join(tmpdir(), 'othrys-runs-'))
      const journal = new FileRunJournal(root)
      await expect(journal.get('run_absent')).resolves.toBeNull()
    })

    it('reports a corrupt record instead of calling it absent', async () => {
      const root = await mkdtemp(join(tmpdir(), 'othrys-runs-'))
      const journal = new FileRunJournal(root)
      await mkdir(join(root, '.sisyphus', 'runs'), { recursive: true })
      await writeFile(join(root, '.sisyphus', 'runs', 'run_broken.json'), '{ not json')

      // One named id expects an error; only a listing treats damage as absence.
      await expect(journal.get('run_broken')).rejects.toThrow()
    })
  })

  /**
   * `runs clean` removed records one await at a time. Bounded parallel removal
   * is faster, and it must keep the same answer: the ids that were present.
   */
  describe('removeMany', () => {
    it('removes every named record and reports them', async () => {
      const root = await mkdtemp(join(tmpdir(), 'othrys-runs-'))
      const journal = new FileRunJournal(root)
      const ids = [createRunId(), createRunId(), createRunId()]
      for (const id of ids) await journal.start(runningRecord(id))

      const removed = await journal.removeMany(ids)

      expect(removed.sort()).toEqual([...ids].sort())
      await expect(journal.list()).resolves.toEqual([])
    })

    it('reports only the records that were present', async () => {
      const root = await mkdtemp(join(tmpdir(), 'othrys-runs-'))
      const journal = new FileRunJournal(root)
      const present = createRunId()
      await journal.start(runningRecord(present))

      const removed = await journal.removeMany([present, 'run_absent'])

      expect(removed).toEqual([present])
    })

    it('removes the same set whatever the pool width', async () => {
      const root = await mkdtemp(join(tmpdir(), 'othrys-runs-'))
      const journal = new FileRunJournal(root)
      const ids: string[] = []
      for (let index = 0; index < 40; index += 1) {
        const id = createRunId()
        ids.push(id)
        await journal.start(runningRecord(id))
      }

      const removed = await journal.removeMany(ids, 1)

      expect(removed.sort()).toEqual([...ids].sort())
      await expect(journal.list()).resolves.toEqual([])
    })

    it('does nothing when there is nothing to remove', async () => {
      const root = await mkdtemp(join(tmpdir(), 'othrys-runs-'))
      const journal = new FileRunJournal(root)
      await expect(journal.removeMany([])).resolves.toEqual([])
    })
  })
})
