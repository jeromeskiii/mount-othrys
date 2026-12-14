import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile } from 'node:fs/promises'
import { join, basename } from 'node:path'
import type { WorkflowResult } from '../modes/types.js'
import { writeExclusive } from './exclusiveFile.js'

export interface RunRuling {
  runId: string
  correlationId: string
  issuedAt: string
  issuer: 'engine/outcome-v1'
  verdict: WorkflowResult['status']
  reason: 'passed' | 'policy_refusal' | 'intermediate' | 'verification_failed' | 'worker_failed' | 'autonomy_denied'
  outputSha256: string
  /** Hash of the bounded output in the run journal. */
  journalOutputSha256?: string
  checks: Array<{ name: string; status: string; detailSha256: string }>
}

export function hashRulingText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Independent, deterministic assessment of the worker and verification signals. */
export function createRuling(runId: string, result: WorkflowResult, journalOutput = result.output): RunRuling {
  const reason = result.verification.checks.some(check => check.name === 'autonomy' && !check.passed)
    ? 'autonomy_denied'
    : result.status === 'needs_review'
    ? 'policy_refusal'
    : result.status === 'intermediate'
      ? 'intermediate'
      : result.metadata.targetVerificationFailed === true
        ? 'verification_failed'
      : result.status === 'failed'
        ? 'worker_failed'
        : !result.verification.passed
          ? 'verification_failed'
          : 'passed'
  return {
    runId,
    correlationId: String(result.metadata.correlationId ?? ''),
    issuedAt: new Date().toISOString(),
    issuer: 'engine/outcome-v1',
    verdict: result.status,
    reason,
    outputSha256: hashRulingText(result.output),
    journalOutputSha256: hashRulingText(journalOutput),
    checks: result.verification.checks.map(check => ({
      name: check.name,
      status: check.status ?? (check.passed ? 'passed' : 'failed'),
      detailSha256: hashRulingText(check.detail),
    })),
  }
}

const RUN_ID = /^run_[0-9a-f-]+$/

/**
 * Keep decisions separate from execution journals.
 * Store hashes instead of prompts, response text, stderr, or tool arguments.
 * Reject duplicate run IDs.
 */
export class FileRulingRegister {
  private readonly dir: string

  constructor(workdir: string) {
    this.dir = join(workdir, '.sisyphus', 'rulings')
  }

  async record(ruling: RunRuling): Promise<void> {
    const path = this.pathFor(ruling.runId)
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    await chmod(this.dir, 0o700)
    // Exclusive creation refuses to replace an existing ruling.
    await writeExclusive(
      this.dir,
      `.${ruling.runId}.${randomUUID()}.tmp`,
      basename(path),
      `${JSON.stringify(ruling, null, 2)}\n`,
    )
  }

  async get(runId: string): Promise<RunRuling | null> {
    try {
      const ruling = JSON.parse(await readFile(this.pathFor(runId), 'utf8')) as RunRuling
      if (ruling.runId !== runId) throw new Error(`Ruling ID mismatch: ${runId}`)
      return ruling
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  private pathFor(runId: string): string {
    if (!RUN_ID.test(runId)) throw new Error('Invalid run ID')
    return join(this.dir, `${runId}.json`)
  }
}
