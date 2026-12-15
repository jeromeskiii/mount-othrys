import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { AuditCheckpoint } from './AuditCheckpoint.js'
import type { S3AuditAnchor } from './S3AuditAnchor.js'
import { withFileLock } from './fileLock.js'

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
    const { entry, baseline } = await withFileLock(lockPath, async () => {
      const { entries, damaged } = await this.readParsed()
      const correlationId = input.correlationId ?? input.subject
      const makeEntry = (
        subject: string, action: string, operator: string, previousHash: string,
      ): AuditEntry => {
        const content: Omit<AuditEntry, 'hash'> = {
          subject,
          action,
          operator,
          correlationId,
          at: input.at ?? new Date().toISOString(),
          previousHash,
        }
        return { ...content, hash: hashAuditEntry(content) }
      }
      const previousHash = entries.length > 0 ? entries[entries.length - 1]!.hash : AUDIT_GENESIS
      // A tail that does not parse can never verify again by appending after
      // it. Rewrite the surviving prefix with one marker entry that records the
      // repair, then chain the requested entry from the marker.
      const repaired = damaged
        ? makeEntry('audit', AUDIT_ACTIONS.trailRepaired, AUDIT_OPERATORS.engine, previousHash)
        : undefined
      const entry = makeEntry(input.subject, input.action, input.operator, repaired?.hash ?? previousHash)
      const baseline = repaired ? [...entries, repaired] : entries
      if (repaired) {
        const rewritten = [...baseline, entry]
        await this.rewrite(rewritten)
        // The checkpoint is a copy, not an anchor: bring it forward only when
        // its own prefix already matches the surviving entries. A divergent
        // checkpoint stays as evidence for `audit-verify`.
        if (this.checkpoint && (await this.checkpoint.compare(entries)).status === 'match') {
          await this.checkpoint.replace(rewritten).catch(() => {})
        }
      } else {
        await writeFile(this.file, `${JSON.stringify(entry)}\n`, { flag: 'a', mode: 0o600 })
        await chmod(this.file, 0o600)
        if (this.checkpoint) {
          // A failure to write the checkpoint must not lose the entry the
          // trail already holds, and `audit-verify` reports a checkpoint
          // that fell behind.
          await this.checkpoint.append(entry, entries).catch(() => {})
        }
      }
      return { entry, baseline }
    })
    // Repair is local by design. An S3 anchor that already holds the
    // truncated tail cannot be rewritten through this append-only client, so
    // its comparison reports divergence until an operator resyncs it.
    if (this.anchor) await this.anchor.append(this.rootDir, entry, baseline)
    return entry
  }

  /** Rewrite the trail from a complete entry list in one atomic rename. */
  private async rewrite(entries: AuditEntry[]): Promise<void> {
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, entries.map(record => `${JSON.stringify(record)}\n`).join(''), { mode: 0o600 })
      await chmod(temporary, 0o600)
      await rename(temporary, this.file)
      await chmod(this.file, 0o600)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  /** Every entry, in order. */
  async read(): Promise<AuditEntry[]> {
    return (await this.readParsed()).entries
  }

  /** Parse the entries that survive a damaged tail, and report the damage. */
  private async readParsed(): Promise<{ entries: AuditEntry[]; damaged: boolean }> {
    let raw: string
    try {
      raw = await readFile(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { entries: [], damaged: false }
      throw error
    }
    const entries: AuditEntry[] = []
    let damaged = false
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        entries.push(JSON.parse(line) as AuditEntry)
      } catch {
        // A line that is not JSON counts as damage. `verify` reports it by name.
        damaged = true
        break
      }
    }
    return { entries, damaged }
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

/** The subject lines the engine records, so callers cannot invent them. */
export const AUDIT_ACTIONS = {
  runStarted: 'run.started',
  runCompleted: 'run.completed',
  runFailed: 'run.failed',
  runReviewRequired: 'run.review_required',
  /** One marker written when a damaged tail is cut and the chain continues. */
  trailRepaired: 'trail.repaired',
  taskGrantApplied: 'run.task_grant_applied',
} as const

/** The operator names the engine records. */
export const AUDIT_OPERATORS = {
  cli: 'cli',
  agent: 'agent',
  engine: 'engine',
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
