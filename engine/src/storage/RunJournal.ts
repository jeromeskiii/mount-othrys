import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { VerificationResult, WorkflowPhase } from '../modes/types.js'

export type RunStatus = 'running' | 'completed' | 'intermediate' | 'needs_review' | 'failed' | 'interrupted'

/**
 * Record deletions in flight at once.
 *
 * Measured on 2,000 files: one at a time took 300ms, 8 in flight 85ms, 32 in
 * flight 138ms, and 128 in flight 943ms. Deletion saturates past a small pool.
 */
export const REMOVE_CONCURRENCY = 8

/**
 * Record reads in flight at once.
 *
 * A listing used to open every record with `Promise.all`, which is fine until
 * the directory is large: at `ulimit -n 64`, 200 records returned 52 because
 * EMFILE landed in the same catch that tolerates a corrupt file. Eight is the
 * same width the deletion pool measured as its best point.
 */
export const LIST_CONCURRENCY = 8

export interface RunRecord {
  id: string
  correlationId?: string
  prompt: string
  mode: string
  phase: WorkflowPhase
  status: RunStatus
  startedAt: string
  updatedAt: string
  ownerPid?: number
  completedAt?: string
  output?: string
  metadata?: Record<string, unknown>
  verification?: VerificationResult
  error?: string
}

export type RunCompletion = Pick<RunRecord, 'status'> &
  Partial<Pick<RunRecord, 'output' | 'metadata' | 'verification' | 'error'>>

export interface RunJournal {
  start(record: RunRecord): Promise<void>
  complete(id: string, result: RunCompletion): Promise<void>
  fail(id: string, error: string): Promise<void>
  list(): Promise<RunRecord[]>
  /** One record by id, or null when the journal holds none under that id. */
  get(id: string): Promise<RunRecord | null>
  reconcileInterrupted(): Promise<RunRecord[]>
  remove(id: string): Promise<boolean>
  /** Remove several records, bounded in how many run at once. */
  removeMany(ids: string[], limit?: number): Promise<string[]>
}

/** Durable, local-only workflow lifecycle records. */
export class FileRunJournal implements RunJournal {
  private readonly dir: string

  constructor(rootDir: string) {
    this.dir = join(rootDir, '.sisyphus', 'runs')
  }

  async start(record: RunRecord): Promise<void> {
    await this.save({ ...record, ownerPid: record.ownerPid ?? process.pid })
  }

  async complete(
    id: string,
    result: RunCompletion,
  ): Promise<void> {
    const record = await this.require(id)
    const now = new Date().toISOString()
    await this.save({
      ...record,
      ...result,
      updatedAt: now,
      completedAt: now,
    })
  }

  async fail(id: string, error: string): Promise<void> {
    await this.complete(id, {
      status: 'failed',
      error,
    })
  }

  async list(): Promise<RunRecord[]> {
    let entries: string[]
    try {
      entries = await readdir(this.dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }

    // macOS writes an AppleDouble `._name` sibling for every file on a volume
    // without native extended attributes, such as an exFAT external disk.
    // `._run_x.json` ends in `.json`, so a plain suffix filter reads a resource
    // fork as a run record and the JSON parse throws, which took down every
    // command that lists runs. The trials runner and the prose linters filter
    // the same way.
    const ids = entries
      .filter(entry => entry.endsWith('.json') && !entry.startsWith('._'))
      .map(entry => entry.slice(0, -'.json'.length))
    const records: Array<RunRecord | null> = new Array(ids.length).fill(null)
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < ids.length) {
        const index = next
        next += 1
        records[index] = await this.loadForListing(ids[index]!)
      }
    }
    await Promise.all(Array.from({ length: Math.min(LIST_CONCURRENCY, ids.length) }, worker))
    return records
      .filter((record): record is RunRecord => record !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  /**
   * One record by id, without reading the directory.
   *
   * `runs show` resolved its id through `list()`, which reads and parses every
   * record in the directory to return one. That made a single lookup cost the
   * whole journal: 62ms at 2,000 records and 271ms at 8,000 when measured with
   * `scripts/bench-run-journal.mjs`. The record's path follows from its id, so
   * the lookup reads one file.
   *
   * `load` stays strict here. A caller asking for one id expects an error on a
   * corrupt record, not a run that never existed.
   */
  async get(id: string): Promise<RunRecord | null> {
    return this.load(id)
  }

  /**
   * Read one record for a listing, treating an unreadable file as absent.
   *
   * A listing has one requirement: a damaged file must not hide the records
   * that are intact. `get` keeps the opposite behavior for one named id.
   */
  private async loadForListing(id: string): Promise<RunRecord | null> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.load(id)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        // Descriptor exhaustion is transient: another handle closes in a
        // moment. Retry before the corrupt-file tolerance hides the record.
        if ((code === 'EMFILE' || code === 'ENFILE') && attempt < 2) {
          await new Promise(wait => setTimeout(wait, 20))
          continue
        }
        return null
      }
    }
  }

  /** Mark runs left active by a process restart as interrupted, never completed. */
  async reconcileInterrupted(): Promise<RunRecord[]> {
    const interrupted: RunRecord[] = []
    for (const record of await this.list()) {
      if (record.status !== 'running' || isProcessAlive(record.ownerPid)) continue
      const updated: RunRecord = {
        ...record,
        status: 'interrupted',
        updatedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        error: 'Workflow process restarted before the run completed',
      }
      await this.save(updated)
      interrupted.push(updated)
    }
    return interrupted
  }

  async remove(id: string): Promise<boolean> {
    try {
      await unlink(this.pathFor(id))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  /**
   * Remove several records with a bounded number of deletions in flight.
   *
   * `runs clean` removed matching records one await at a time, so its cost grew
   * with the file count: 152ms for 500 records and 606ms for 2,000 when
   * measured with `scripts/bench-run-journal.mjs`. A small pool removes in
   * parallel without letting the request rate climb past what the filesystem
   * handles well.
   *
   * The bound is not arbitrary. Measured on the same 2,000 files: sequential
   * 300ms, 8 in flight 85ms, 32 in flight 138ms, 128 in flight 943ms. Deletion
   * saturates past a small pool, so a wider one spends more time contending
   * than working. Eight sits near the best measured point.
   *
   * Returns the ids that were present and removed. A missing file is not an
   * error: a concurrent cleanup may have taken it already.
   */
  async removeMany(ids: string[], limit = REMOVE_CONCURRENCY): Promise<string[]> {
    const width = Math.max(1, Math.floor(limit))
    const removed: string[] = []
    let next = 0

    const worker = async (): Promise<void> => {
      while (next < ids.length) {
        const id = ids[next]
        next += 1
        if (await this.remove(id)) removed.push(id)
      }
    }

    await Promise.all(Array.from({ length: Math.min(width, ids.length) }, worker))
    return removed
  }

  private async load(id: string): Promise<RunRecord | null> {
    try {
      const raw = await readFile(this.pathFor(id), 'utf8')
      return JSON.parse(raw) as RunRecord
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  private async require(id: string): Promise<RunRecord> {
    const record = await this.load(id)
    if (!record) throw new Error(`Run not found: ${id}`)
    return record
  }

  private async save(record: RunRecord): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    await chmod(this.dir, 0o700)
    const temporary = join(this.dir, `.${record.id}.${process.pid}.${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
      await chmod(temporary, 0o600)
      await rename(temporary, this.pathFor(record.id))
    } finally {
      await rm(temporary, { force: true })
    }
  }

  private pathFor(id: string): string {
    const safeId = id.replace(/[^a-zA-Z0-9._-]/g, '_')
    return join(this.dir, `${safeId}.json`)
  }
}

export function createRunId(): string {
  return `run_${randomUUID()}`
}

function isProcessAlive(pid: number | undefined): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
