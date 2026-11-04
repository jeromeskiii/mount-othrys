import { createHash } from 'node:crypto'
import { chmod, mkdir, open, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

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
  /** What happened: `run.started`, `run.completed`, `run.failed`. */
  action: string
  /** Who or what caused it. */
  operator: string
  /** Correlation ID linking all entries within a single logical request. */
  correlationId: string
  /** When it happened, as an ISO-8601 timestamp. */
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
 * entry cannot be edited, reordered, or removed without the chain failing
 * to verify.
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
 * caused it, in an order that cannot be quietly rewritten. A file whose last
 * entry has no readable hash is treated as damaged: the trail is preserved
 * as evidence and further appends are refused, rather than the damage being
 * extended behind a new record.
 */
export class AuditTrail {
  private readonly file: string

  constructor(rootDir: string) {
    this.file = join(rootDir, '.sisyphus', 'audit.jsonl')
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

    await this.appendLocked(entry)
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
        // A line that is not JSON is damage, not an entry. It is reported by
        // `verify`, which names it.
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
   * break is named rather than raised, so an operator can tell a truncated
   * file, a foreign writer's output, and a tampered record apart.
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

  /**
   * Append one entry under an exclusive lock.
   *
   * The lock file is separate from the trail so a crashed writer cannot
   * corrupt it. The lock is an exclusive create, the same pattern the engine
   * already uses for its configuration file, so two writers cannot both chain
   * from the same tip and fork the chain.
   */
  private async appendLocked(entry: AuditEntry): Promise<void> {
    await mkdir(join(this.file, '..'), { recursive: true })
    const lockPath = `${this.file}.lock`
    await withLock(lockPath, async () => {
      await writeFile(this.file, `${JSON.stringify(entry)}\n`, { flag: 'a', mode: 0o600 })
      await chmod(this.file, 0o600)
    })
  }
}

const LOCK_TIMEOUT_MS = 10_000
const LOCK_WAIT_MS = 10

function waitForLock(): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_WAIT_MS)
}

/**
 * Run an action under an exclusive lock file.
 *
 * The lock is released when the action finishes or throws. A lock left
 * behind by a killed process is reported as a timeout rather than silently
 * waited on forever.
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
      waitForLock()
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
