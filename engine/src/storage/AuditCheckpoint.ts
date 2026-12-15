import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AuditEntry } from './AuditTrail.js'

/**
 * An independent copy of the audit chain, kept outside the target workdir.
 *
 * The trail inside the workdir proves that nobody edited it in place: every
 * record hashes to the one before it. It does not prove that nobody replaced
 * the whole file and recomputed the chain, because a recomputed chain is as
 * self-consistent as the original.
 *
 * A checkpoint answers that question. It holds a copy of the chain that a
 * rewrite of the target's trail cannot change, so a comparison detects the
 * rewrite. The copy lives in the user's own directory, so it is still only as
 * independent as the account that holds it.
 */

export const CHECKPOINT_DIR_ENV_VAR = 'OTHRYS_AUDIT_CHECKPOINT_DIR'
export const CHECKPOINT_OFF_ENV_VAR = 'OTHRYS_AUDIT_CHECKPOINT'

export type CheckpointStatus = 'match' | 'diverged' | 'missing'

export interface CheckpointComparison {
  status: CheckpointStatus
  /** Entries the checkpoint holds. */
  entries: number
  /** Entries the trail holds. */
  trailEntries: number
  /** The first entry that differs, when the trail diverges. */
  index?: number
  reason?: string
}

/** The checkpoint directory, unless the caller names another one. */
export function defaultCheckpointBaseDir(): string {
  const configured = process.env[CHECKPOINT_DIR_ENV_VAR]?.trim()
  if (configured) return resolve(configured)
  return join(homedir(), '.mount-othrys', 'audit-checkpoints')
}

/** An operator can turn checkpoints off for a run that must not write outside its workdir. */
export function checkpointsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[CHECKPOINT_OFF_ENV_VAR] ?? '').trim().toLowerCase() !== 'off'
}

/**
 * Name the checkpoint directory for one workdir.
 *
 * The label keeps the directory readable and the digest keeps two paths that
 * differ only in punctuation apart.
 */
export function checkpointKey(workdir: string): string {
  const canonical = resolve(workdir)
  const digest = createHash('sha256').update(canonical).digest('hex').slice(0, 8)
  const label = canonical.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
  return `${label || 'workdir'}-${digest}`
}

export class AuditCheckpoint {
  readonly directory: string
  readonly file: string

  constructor(workdir: string, options: { baseDir?: string } = {}) {
    this.directory = join(options.baseDir ?? defaultCheckpointBaseDir(), checkpointKey(workdir))
    this.file = join(this.directory, 'audit.jsonl')
  }

  /** Copy one entry into the checkpoint, seeding it from an existing trail. */
  async append(entry: AuditEntry, baseline: AuditEntry[] = []): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    try {
      await writeFile(
        this.file,
        baseline.map(record => JSON.stringify(record)).join('\n') + (baseline.length ? '\n' : ''),
        { flag: 'wx', mode: 0o600 },
      )
      await chmod(this.file, 0o600)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    await writeFile(this.file, `${JSON.stringify(entry)}\n`, { flag: 'a', mode: 0o600 })
    await chmod(this.file, 0o600)
  }

  /**
   * Replace the checkpoint with a complete entry list in one atomic rename.
   *
   * Used only when the trail records a repair and this checkpoint already
   * matches the surviving prefix: a divergent checkpoint is evidence, and
   * `audit-verify` must keep reporting it rather than seeing it overwritten.
   */
  async replace(entries: AuditEntry[]): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const temporary = join(this.directory, `.audit.${process.pid}.${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, entries.map(record => `${JSON.stringify(record)}\n`).join(''), { mode: 0o600 })
      await chmod(temporary, 0o600)
      await rename(temporary, this.file)
      await chmod(this.file, 0o600)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  /**
   * Every entry the checkpoint holds.
   *
   * A line that is not JSON ends the read. A run that died mid-append leaves
   * a partial last line, and the entries before it are still evidence.
   */
  async read(): Promise<AuditEntry[]> {
    let raw: string
    try {
      raw = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const entries: AuditEntry[] = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        entries.push(JSON.parse(line) as AuditEntry)
      } catch {
        break
      }
    }
    return entries
  }

  /**
   * Compare the trail with the checkpoint.
   *
   * The trail may hold more entries than the checkpoint, because a checkpoint
   * write can fail while the trail write succeeds. A trail with fewer entries
   * than the checkpoint, or a different record at the same position, means the
   * trail was rewritten.
   */
  async compare(trail: AuditEntry[]): Promise<CheckpointComparison> {
    const checkpoint = await this.read()
    if (checkpoint.length === 0) {
      return { status: 'missing', entries: 0, trailEntries: trail.length }
    }
    if (trail.length < checkpoint.length) {
      return {
        status: 'diverged',
        entries: checkpoint.length,
        trailEntries: trail.length,
        index: trail.length,
        reason: 'trail holds fewer entries than the checkpoint',
      }
    }
    for (const [index, entry] of checkpoint.entries()) {
      if (trail[index]?.hash !== entry.hash) {
        return {
          status: 'diverged',
          entries: checkpoint.length,
          trailEntries: trail.length,
          index,
          reason: 'record does not match the checkpoint',
        }
      }
    }
    return { status: 'match', entries: checkpoint.length, trailEntries: trail.length }
  }
}
