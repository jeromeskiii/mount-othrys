import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FileRunJournal, createRunId } from '../src/storage/RunJournal'
import { FileRulingRegister, createRuling } from '../src/storage/RulingRegister'
import { sampleRunEvidence } from '../src/workflow/ShadowAudit'
import { boundForJournal } from '../src/workflow/runner'
import { TitanMode, WorkflowPhase, type WorkflowResult } from '../src/modes/types'

async function savedRun(workdir: string, output = 'sensitive answer'): Promise<string> {
  const id = createRunId()
  const correlationId = `corr_${id}`
  const journal = new FileRunJournal(workdir)
  const result: WorkflowResult = {
    mode: TitanMode.TALOS,
    phase: WorkflowPhase.EXECUTE,
    output,
    metadata: { correlationId },
    status: 'completed',
    verification: { passed: true, checks: [{ name: 'spawn', passed: true, status: 'passed', detail: 'ok' }] },
  }
  const now = new Date().toISOString()
  await journal.start({
    id, correlationId, prompt: 'private input', mode: 'talos',
    phase: WorkflowPhase.EXECUTE, status: 'running', startedAt: now, updatedAt: now,
  })
  await journal.complete(id, {
    status: 'completed',
    metadata: { correlationId, rulingRequired: true },
    output: boundForJournal(output),
    verification: result.verification,
  })
  await new FileRulingRegister(workdir).record(createRuling(id, result, boundForJournal(output)))
  return id
}

describe('read-only shadow evidence audit', () => {
  it('reports a clean, reproducible sample without response or prompt text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-shadow-'))
    const ids = await Promise.all(Array.from({ length: 8 }, () => savedRun(dir)))
    const first = await sampleRunEvidence(dir, { seed: 'fixed', rate: 0.5 })
    const second = await sampleRunEvidence(dir, { seed: 'fixed', rate: 0.5 })
    expect(first).toEqual(second)
    expect(first.scanned).toBe(ids.length)
    expect(first.sampledRunIds).toEqual([...first.sampledRunIds].sort())
    expect(first.passed).toBe(true)
    expect(JSON.stringify(first)).not.toContain('private input')
    expect(JSON.stringify(first)).not.toContain('sensitive answer')
    expect((await sampleRunEvidence(dir, { seed: 'fixed', rate: 1 })).sampled).toBe(8)
    const none = await sampleRunEvidence(dir, { seed: 'fixed', rate: 0 })
    expect(none).toMatchObject({ sampled: 0, status: 'not_run', passed: false })
  })

  it('finds missing rulings and altered journal output or checks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-shadow-'))
    const missing = await savedRun(dir)
    const changed = await savedRun(dir)
    const missingFile = join(dir, '.sisyphus', 'rulings', `${missing}.json`)
    // Leave the journal untouched while removing the decision.
    const { rm } = await import('node:fs/promises')
    await rm(missingFile)
    const path = join(dir, '.sisyphus', 'runs', `${changed}.json`)
    const record = JSON.parse(await readFile(path, 'utf8'))
    record.output = 'altered answer'
    record.verification.checks[0].detail = 'altered check'
    await writeFile(path, JSON.stringify(record))
    const report = await sampleRunEvidence(dir, { seed: 'fixed', rate: 1 })
    expect(report.passed).toBe(false)
    expect(report.findings).toEqual(expect.arrayContaining([
      { runId: missing, severity: 'error', code: 'ruling_missing' },
      { runId: changed, severity: 'error', code: 'output_mismatch' },
      { runId: changed, severity: 'error', code: 'checks_mismatch' },
    ]))
  })

  it('flags unreadable evidence and warns, without failing, for legacy runs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-shadow-'))
    const broken = await savedRun(dir)
    await writeFile(join(dir, '.sisyphus', 'rulings', `${broken}.json`), '{ invalid')
    const legacy = createRunId()
    await new FileRunJournal(dir).start({
      id: legacy, prompt: 'old', mode: 'talos', phase: WorkflowPhase.EXECUTE,
      status: 'completed', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    })
    const report = await sampleRunEvidence(dir, { rate: 1, seed: 'fixed' })
    expect(report.findings).toEqual(expect.arrayContaining([
      { runId: broken, severity: 'error', code: 'ruling_unreadable' },
      { runId: legacy, severity: 'warning', code: 'legacy_run_without_ruling' },
    ]))
  })

  it('compares the saved hash when the journal truncates a long response', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-shadow-'))
    await savedRun(dir, 'x'.repeat(20_000))
    expect((await sampleRunEvidence(dir, { rate: 1 })).passed).toBe(true)
  })

  it('rejects invalid sampling rates', async () => {
    await expect(sampleRunEvidence('/unused', { rate: 1.1 })).rejects.toThrow('Sample rate')
    await expect(sampleRunEvidence('/unused', { rate: Number.NaN })).rejects.toThrow('Sample rate')
  })

  it('does not count only-running samples as a completed audit', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-shadow-running-'))
    const id = createRunId()
    const now = new Date().toISOString()
    await new FileRunJournal(dir).start({
      id, correlationId: `corr_${id}`, prompt: 'private', mode: 'talos',
      phase: WorkflowPhase.EXECUTE, status: 'running', startedAt: now, updatedAt: now,
    })
    expect(await sampleRunEvidence(dir, { rate: 1 })).toMatchObject({
      sampled: 1, audited: 0, status: 'not_run', passed: false,
    })
  })
})
