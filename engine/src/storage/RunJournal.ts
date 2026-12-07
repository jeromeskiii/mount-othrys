import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { VerificationResult, WorkflowPhase } from '../modes/types.js'

export type RunStatus = 'running' | 'completed' | 'intermediate' | 'failed' | 'interrupted'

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
  reconcileInterrupted(): Promise<RunRecord[]>
  remove(id: string): Promise<boolean>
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
    const records = await Promise.all(
      entries
        .filter(entry => entry.endsWith('.json') && !entry.startsWith('._'))
        .map(entry => this.loadForListing(entry.slice(0, -'.json'.length))),
    )
    return records
      .filter((record): record is RunRecord => record !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  /**
   * Read one record for a listing, treating an unreadable file as absent.
   *
   * `load` stays strict so `runs show <id>` reports a corrupt record instead of
   * calling it missing. A listing has the opposite requirement: one damaged
   * file must not hide the runs that are intact.
   */
  private async loadForListing(id: string): Promise<RunRecord | null> {
    try {
      return await this.load(id)
    } catch {
      return null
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
