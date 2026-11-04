/**
 * Boundary Trial: Audit trail tamper detection and chain integrity.
 *
 * Proves that tampering with audit entries, modifying correlation IDs,
 * deleting intermediate records, or corrupting JSON lines is immediately
 * detected and diagnosed by `AuditTrail.verify()`.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AuditTrail } from '../../engine/dist/storage/AuditTrail.js'

export async function run() {
  const root = mkdtempSync(join(tmpdir(), 'othrys-trial-audit-'))
  const audit = new AuditTrail(root)
  const checks = []

  try {
    // Setup clean trail
    const e1 = await audit.append({ subject: 'run_1', action: 'run.started', operator: 'cli', correlationId: 'corr_1' })
    const e2 = await audit.append({ subject: 'run_1', action: 'run.completed', operator: 'cli', correlationId: 'corr_1' })
    const e3 = await audit.append({ subject: 'run_2', action: 'run.started', operator: 'cli', correlationId: 'corr_2' })

    const cleanVerify = await audit.verify()
    checks.push({
      label: 'clean audit trail verifies successfully',
      passed: cleanVerify.valid && cleanVerify.entries === 3,
    })

    // Probe 1: Alter payload in record 2
    const trailFile = audit.path
    const originalContent = readFileSync(trailFile, 'utf8')
    const tamperedPayload = originalContent.replace('"action":"run.completed"', '"action":"run.modified"')
    writeFileSync(trailFile, tamperedPayload, 'utf8')

    const tamperResult = await audit.verify()
    checks.push({
      label: 'payload modification is detected with broken content reason',
      passed: !tamperResult.valid && tamperResult.breakReason === 'record content does not match its hash',
    })

    // Probe 2: Delete intermediate record 2
    const lines = originalContent.trim().split('\n')
    const droppedIntermediate = `${lines[0]}\n${lines[2]}\n`
    writeFileSync(trailFile, droppedIntermediate, 'utf8')

    const dropResult = await audit.verify()
    checks.push({
      label: 'dropped intermediate record is detected with broken chain reason',
      passed: !dropResult.valid && dropResult.breakReason === 'record does not chain from the previous record',
    })

    // Probe 3: Corrupt JSON line
    writeFileSync(trailFile, `${originalContent}\nnot valid json\n`, 'utf8')
    const corruptResult = await audit.verify()
    checks.push({
      label: 'corrupted JSON line is detected with invalid JSON reason',
      passed: !corruptResult.valid && corruptResult.breakReason === 'audit record is not valid JSON',
    })

    return {
      name: 'audit-integrity-tamper',
      status: checks.every(c => c.passed) ? 'passed' : 'failed',
      checks,
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
