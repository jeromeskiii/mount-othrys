import { createHash, randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { FileRunJournal, type RunRecord } from '../storage/RunJournal.js'
import { FileRulingRegister, hashRulingText, type RunRuling } from '../storage/RulingRegister.js'

export type AuditFinding = {
  runId: string
  severity: 'error' | 'warning'
  code: string
}

export interface ShadowAuditReport {
  seed: string
  rate: number
  scanned: number
  sampled: number
  audited: number
  sampledRunIds: string[]
  status: 'passed' | 'failed' | 'not_run'
  passed: boolean
  findings: AuditFinding[]
}

function selected(seed: string, runId: string, rate: number): boolean {
  const hash = createHash('sha256').update(`${seed}\0${runId}`).digest('hex')
  return parseInt(hash.slice(0, 13), 16) / 0x10000000000000 < rate
}

function inspect(record: RunRecord, ruling: RunRuling, add: (code: string) => void): void {
  if (ruling.correlationId !== record.correlationId) add('correlation_mismatch')
  if (ruling.verdict !== record.status) add('verdict_mismatch')
  if (ruling.issuer !== 'engine/outcome-v1') add('unknown_issuer')
  const expectedOutputHash = ruling.journalOutputSha256 ?? ruling.outputSha256
  if (typeof record.output !== 'string' || hashRulingText(record.output) !== expectedOutputHash) {
    add('output_mismatch')
  }
  if (!Array.isArray(ruling.checks) || !record.verification || !Array.isArray(record.verification.checks)) {
    add('checks_missing')
  } else {
    const checks = record.verification.checks
    if (checks.length !== ruling.checks.length) add('checks_mismatch')
    else for (let i = 0; i < checks.length; i += 1) {
      const check = checks[i]
      const claim = ruling.checks[i]
      if (!check || !claim
        || check.name !== claim.name
        || (check.status ?? (check.passed ? 'passed' : 'failed')) !== claim.status
        || typeof check.detail !== 'string'
        || hashRulingText(check.detail) !== claim.detailSha256) {
        add('checks_mismatch')
        break
      }
    }
  }
  if (record.status === 'completed' && record.verification?.passed !== true) add('completion_without_pass')
  if (record.status === 'needs_review' && record.verification?.passed !== false) add('review_marked_pass')
}

/** Read-only, seeded sampling of journal/ruling consistency. No model judges the answer. */
export async function sampleRunEvidence(
  workdir: string,
  options: { rate?: number; seed?: string } = {},
): Promise<ShadowAuditReport> {
  const rate = options.rate ?? 0.1
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) throw new Error('Sample rate must be between 0 and 1')
  const seed = options.seed ?? randomUUID()
  const journal = new FileRunJournal(workdir)
  const register = new FileRulingRegister(workdir)
  let entries: string[]
  try {
    entries = await readdir(join(workdir, '.sisyphus', 'runs'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    entries = []
  }
  const ids = entries
    .filter(name => /^run_[0-9a-f-]+\.json$/.test(name))
    .map(name => name.slice(0, -'.json'.length))
    .sort()
  const findings: AuditFinding[] = []
  const chosen = ids.filter(id => selected(seed, id, rate))
  let audited = 0
  for (const id of chosen) {
    const add = (code: string, severity: AuditFinding['severity'] = 'error'): void => {
      findings.push({ runId: id, severity, code })
    }
    let record: RunRecord | null
    try {
      record = await journal.get(id)
      if (!record || record.id !== id
        || !['running', 'interrupted', 'completed', 'intermediate', 'needs_review', 'failed'].includes(record.status)) {
        audited++
        add('journal_malformed')
        continue
      }
    } catch {
      audited++
      add('journal_unreadable')
      continue
    }
    if (record.status === 'running' || record.status === 'interrupted') continue
    audited++
    let ruling: RunRuling | null
    try {
      ruling = await register.get(id)
    } catch {
      add('ruling_unreadable')
      continue
    }
    if (!ruling) {
      add(record.metadata?.rulingRequired === true ? 'ruling_missing' : 'legacy_run_without_ruling',
        record.metadata?.rulingRequired === true ? 'error' : 'warning')
      continue
    }
    inspect(record, ruling, add)
  }
  const status = audited === 0 ? 'not_run'
    : findings.some(finding => finding.severity === 'error') ? 'failed' : 'passed'
  return {
    seed, rate, scanned: ids.length, sampled: chosen.length, audited, sampledRunIds: chosen,
    status, passed: status === 'passed', findings,
  }
}
