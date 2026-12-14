import { chmod, lstat, mkdir, readdir, readFile, realpath } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { checkpointKey } from '../storage/AuditCheckpoint.js'
import { writeExclusive } from '../storage/exclusiveFile.js'
import { FileRunJournal } from '../storage/RunJournal.js'
import { sampleRunEvidence, type AuditFinding, type ShadowAuditReport } from './ShadowAudit.js'

export type EscalationCode = 'needs_review' | 'policy_refusal' | AuditFinding['code']

export interface Escalation {
  runId: string
  code: EscalationCode
  source: 'ruling_audit' | 'run_status'
  createdAt: string
}

export interface MonitorReport {
  audit: ShadowAuditReport
  alertDirectory: string
  newAlerts: Escalation[]
  existingAlerts: number
  status: 'passed' | 'escalated' | 'not_run'
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const parent = dirname(path)
    if (parent === path) throw error
    return join(canonicalPath(parent), basename(path))
  }
}

export function escalationDirectory(workdir: string, baseDir = join(homedir(), '.mount-othrys', 'escalations')): string {
  const target = canonicalPath(resolve(workdir))
  const base = canonicalPath(resolve(baseDir))
  if (base === target || base.startsWith(target + sep)) {
    throw new Error('Escalation inbox must live outside the target workdir')
  }
  return join(base, checkpointKey(target))
}

const SAFE_NAME = /^[a-z0-9_]+$/
const RUN_ID = /^run_[0-9a-f-]+$/

async function readEscalation(dir: string, file: string): Promise<Escalation> {
  if (!(await lstat(join(dir, file))).isFile()) throw new Error(`Invalid escalation file: ${file}`)
  const raw: unknown = JSON.parse(await readFile(join(dir, file), 'utf8'))
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || Object.keys(raw).sort().join(',') !== 'code,createdAt,runId,source') {
    throw new Error(`Invalid escalation record: ${file}`)
  }
  const alert = raw as Escalation
  if (!RUN_ID.test(alert.runId) || !SAFE_NAME.test(alert.code)
    || `${alert.runId}--${alert.code}.json` !== file
    || !['run_status', 'ruling_audit'].includes(alert.source)
    || !Number.isFinite(Date.parse(alert.createdAt))) {
    throw new Error(`Invalid escalation record: ${file}`)
  }
  return alert
}

/** Durable, redacted alert inbox outside the target project's writable roots. */
export async function listEscalations(workdir: string, baseDir?: string): Promise<Escalation[]> {
  const dir = escalationDirectory(await realpath(workdir), baseDir)
  let files: string[]
  try {
    files = await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const alerts: Escalation[] = []
  for (const file of files.filter(name => !name.startsWith('.')).sort()) {
    if (!/^run_[0-9a-f-]+--[a-z0-9_]+\.json$/.test(file)) {
      throw new Error(`Unexpected escalation file: ${file}`)
    }
    alerts.push(await readEscalation(dir, file))
  }
  return alerts
}

async function recordEscalation(
  dir: string,
  runId: string,
  code: EscalationCode,
  source: Escalation['source'],
): Promise<Escalation | null> {
  if (!RUN_ID.test(runId) || !SAFE_NAME.test(code)) throw new Error('Invalid escalation identifier')
  const alert: Escalation = { runId, code, source, createdAt: new Date().toISOString() }
  const file = `${runId}--${code}.json`
  try {
    await writeExclusive(dir, `.${runId}.${randomUUID()}.tmp`, file, `${JSON.stringify(alert)}\n`)
    return alert
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      await readEscalation(dir, file)
      return null
    }
    throw error
  }
}

/**
 * Independent operator pass. It never changes journal status, rulings, or
 * worker decisions. A separate watch process can call it between runs.
 */
export async function monitorRunEvidence(
  workdir: string,
  options: { rate?: number; seed?: string; alertBaseDir?: string; staleAfterSeconds?: number } = {},
): Promise<MonitorReport> {
  const root = await realpath(workdir)
  const staleAfterSeconds = options.staleAfterSeconds ?? 900
  if (!Number.isFinite(staleAfterSeconds) || staleAfterSeconds < 60 || staleAfterSeconds > 86_400) {
    throw new Error('Stale-run threshold must be between 60 and 86400 seconds')
  }
  const audit = await sampleRunEvidence(root, { rate: options.rate, seed: options.seed })
  const dir = escalationDirectory(root, options.alertBaseDir)
  const candidates = new Map<string, { id: string; code: EscalationCode; source: Escalation['source'] }>()
  for (const finding of audit.findings.filter(item => item.severity === 'error')) {
    candidates.set(`${finding.runId}:${finding.code}`, {
      id: finding.runId, code: finding.code, source: 'ruling_audit',
    })
  }
  // A policy refusal is a direct escalation even if random sampling misses it.
  for (const record of await new FileRunJournal(root).list()) {
    const code = record.status === 'needs_review' ? 'needs_review'
      : record.status === 'failed' && record.verification?.checks.some(check => check.name === 'policy' && !check.passed)
        ? 'policy_refusal'
        : record.status === 'interrupted' ? 'interrupted'
          : record.status === 'failed'
            && (record.metadata?.workerBudgetExceeded === true || record.metadata?.timedOut === true)
            ? 'worker_timeout'
            : record.status === 'running'
              && Number.isFinite(Date.parse(record.updatedAt))
              && Date.now() - Date.parse(record.updatedAt) >= staleAfterSeconds * 1_000
              ? 'stalled_run' : undefined
    if (code && RUN_ID.test(record.id)) {
      candidates.set(`${record.id}:${code}`, { id: record.id, code, source: 'run_status' })
    }
  }
  const newAlerts: Escalation[] = []
  let existingAlerts = 0
  if (candidates.size > 0) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await chmod(dir, 0o700)
    for (const candidate of candidates.values()) {
      const created = await recordEscalation(dir, candidate.id, candidate.code, candidate.source)
      if (created) newAlerts.push(created)
      else existingAlerts++
    }
  }
  return {
    audit, alertDirectory: dir, newAlerts, existingAlerts,
    status: candidates.size > 0 ? 'escalated' : audit.status === 'not_run' ? 'not_run' : 'passed',
  }
}
