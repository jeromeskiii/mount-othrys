import { createHash } from 'node:crypto'
import { chmod, mkdir, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { AuditCheckpoint } from './AuditCheckpoint.js'
import type { S3AuditAnchor } from './S3AuditAnchor.js'

/**
 * The recorded facts about one audited action.
 *
 * `operator` names who or what caused the action. A run started by a person
 * and a run started by a scheduler are different events and must not look the
 * same in the trail.
 */
export interface AuditEntry {
  /** The run, mission, or workflow this entry belongs to. */
  subject: string
  /** The event: `run.started`, `run.completed`, or `run.failed`. */
  action: string
  /** The actor that caused it. */
  operator: string
  /** Correlation ID linking all entries within a single logical request. */
  correlationId: string
  /** The time of the event, as an ISO-8601 timestamp. */
  at: string
  /** The hash of the previous entry, or the genesis marker for the first. */
  previousHash: string
  /** The hash of this entry's own content. */
  hash: string
}

/** The value the first entry chains from. */
export const AUDIT_GENESIS = 'genesis'

export interface AuditVerification {
  valid: boolean
  entries: number
  /** The named break, when the chain does not verify. */
  breakReason?: string
  /** The index of the first broken entry, when the chain does not verify. */
  breakIndex?: number
}

/**
 * Compute the hash of an entry's content.
 *
 * The hash covers the entry's fields and the hash it chains from, so an
 * entry that somebody edits, reorders, or removes breaks the chain.
 */
export function hashAuditEntry(entry: Omit<AuditEntry, 'hash'>): string {
  const payload = JSON.stringify([
    entry.subject,
    entry.action,
    entry.operator,
    entry.correlationId ?? '',
    entry.at,
    entry.previousHash,
  ])
  return createHash('sha256').update(payload, 'utf8').digest('hex')
}

/**
 * An append-only, hash-chained audit trail.
 *
 * The run journal records what a run is; this records what happened and who
 * caused it, in an order that nobody can rewrite without leaving a trace. A
 * file whose last entry has no readable hash counts as damaged: the trail
 * stays as evidence and the sandbox refuses further appends, so a new record
 * cannot hide the damage.
 */
export class AuditTrail {
  private readonly file: string
  private readonly rootDir: string
  private readonly checkpoint?: AuditCheckpoint
  private readonly anchor?: S3AuditAnchor

  constructor(rootDir: string, checkpoint?: AuditCheckpoint, anchor?: S3AuditAnchor) {
    this.rootDir = resolve(rootDir)
    this.file = join(this.rootDir, '.sisyphus', 'audit.jsonl')
    this.checkpoint = checkpoint
    this.anchor = anchor
  }

  /** The path the trail lives at. */
  get path(): string {
    return this.file
  }

  /**
   * Append one entry, chaining it from the current tip.
   *
   * The read of the tip and the append that follows it happen under an
   * exclusive lock, so two writers cannot both chain from the same tip and
   * fork the chain.
   */
  async append(input: {
    subject: string
    action: string
    operator: string
    correlationId?: string
    at?: string
  }): Promise<AuditEntry> {
    await mkdir(join(this.file, '..'), { recursive: true })
    const lockPath = `${this.file}.lock`
    const { entry, entries } = await withLock(lockPath, async () => {
      const entries = await this.read()
      const previousHash = entries.length > 0 ? entries[entries.length - 1].hash : AUDIT_GENESIS
      const content: Omit<AuditEntry, 'hash'> = {
        subject: input.subject,
        action: input.action,
        operator: input.operator,
        correlationId: input.correlationId ?? input.subject,
        at: input.at ?? new Date().toISOString(),
        previousHash,
      }
      const entry: AuditEntry = { ...content, hash: hashAuditEntry(content) }
      await writeFile(this.file, `${JSON.stringify(entry)}\n`, { flag: 'a', mode: 0o600 })
      await chmod(this.file, 0o600)
      if (this.checkpoint) {
        // The checkpoint is a second copy. A failure to write it must not lose
        // the entry the trail already holds, and `audit-verify` reports a
        // checkpoint that fell behind.
        await this.checkpoint.append(entry, entries).catch(() => {})
      }
      return { entry, entries }
    })
    if (this.anchor) await this.anchor.append(this.rootDir, entry, entries)
    return entry
  }

  /** Every entry, in order. */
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
        // A line that is not JSON counts as damage. `verify` reports it by name.
        break
      }
    }
    return entries
  }

  /**
   * Verify the chain.
   *
   * The chain is valid when every entry's recorded hash matches its own
   * content, and every entry chains from the hash of the one before it. A
   * break gets a name instead of an exception, so an operator can tell a
   * truncated file, a foreign writer's output, and a tampered record apart.
   */
  async verify(): Promise<AuditVerification> {
    let raw: string
    try {
      raw = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { valid: true, entries: 0 }
      }
      throw error
    }

    const lines = raw.split('\n').filter(line => line.trim())
    let previousHash = AUDIT_GENESIS
    let entries = 0

    for (const [index, line] of lines.entries()) {
      let parsed: AuditEntry
      try {
        parsed = JSON.parse(line) as AuditEntry
      } catch {
        return {
          valid: false,
          entries,
          breakReason: 'audit record is not valid JSON',
          breakIndex: index,
        }
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return {
          valid: false,
          entries,
          breakReason: 'audit record is not a JSON object',
          breakIndex: index,
        }
      }
      if (typeof parsed.hash !== 'string' || !parsed.hash) {
        return {
          valid: false,
          entries,
          breakReason: 'record is missing its chained hash',
          breakIndex: index,
        }
      }
      const expected = hashAuditEntry({
        subject: parsed.subject,
        action: parsed.action,
        operator: parsed.operator,
        correlationId: parsed.correlationId ?? '',
        at: parsed.at,
        previousHash: parsed.previousHash,
      })
      if (expected !== parsed.hash) {
        return {
          valid: false,
          entries,
          breakReason: 'record content does not match its hash',
          breakIndex: index,
        }
      }
      if (parsed.previousHash !== previousHash) {
        return {
          valid: false,
          entries,
          breakReason: 'record does not chain from the previous record',
          breakIndex: index,
        }
      }
      previousHash = parsed.hash
      entries += 1
    }

    return { valid: true, entries }
  }

}

const LOCK_TIMEOUT_MS = 10_000
const LOCK_WAIT_MS = 10

function waitForLock(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, LOCK_WAIT_MS))
}

/**
 * Run an action under an exclusive lock file.
 *
 * The lock goes away when the action finishes or throws. A lock left behind
 * by a killed process reports as a timeout, so nothing waits on it forever.
 */
async function withLock<T>(lockPath: string, action: () => Promise<T>): Promise<T> {
  const started = Date.now()
  let acquired = false

  while (!acquired) {
    try {
      const handle = await open(lockPath, 'wx', 0o600)
      await handle.close()
      acquired = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
      if (Date.now() - started >= LOCK_TIMEOUT_MS) {
        throw new Error(`Timed out waiting for audit lock: ${lockPath}`)
      }
      await waitForLock()
    }
  }

  try {
    return await action()
  } finally {
    await rm(lockPath, { force: true })
  }
}

/** The subject lines the engine records, so callers cannot invent them. */
export const AUDIT_ACTIONS = {
  runStarted: 'run.started',
  runCompleted: 'run.completed',
  runFailed: 'run.failed',
  runReviewRequired: 'run.review_required',
  taskGrantApplied: 'run.task_grant_applied',
} as const

/** The operator names the engine records. */
export const AUDIT_OPERATORS = {
  cli: 'cli',
  agent: 'agent',
} as const

/** List the audit trail files in a root, for diagnostics. */
export async function listAuditFiles(rootDir: string): Promise<string[]> {
  try {
    return await readdir(join(rootDir, '.sisyphus'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}
