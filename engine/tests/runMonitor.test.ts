import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FileRunJournal, createRunId } from '../src/storage/RunJournal'
import { FileRulingRegister, createRuling } from '../src/storage/RulingRegister'
import { TitanMode, WorkflowPhase, type WorkflowResult } from '../src/modes/types'
import { acknowledgeEscalation, escalationDirectory, listEscalations, monitorRunEvidence } from '../src/workflow/RunMonitor'

async function fixture(status: 'completed' | 'needs_review') {
  const workdir = await mkdtemp(join(tmpdir(), 'othrys-monitor-target-'))
  const alertBaseDir = await mkdtemp(join(tmpdir(), 'othrys-monitor-inbox-'))
  const id = createRunId()
  const correlationId = `corr_${id}`
  const result: WorkflowResult = {
    mode: TitanMode.TALOS, phase: WorkflowPhase.EXECUTE,
    output: 'private output', metadata: { correlationId },
    status,
    verification: status === 'completed'
      ? { passed: true, checks: [{ name: 'worker', passed: true, detail: 'ok' }] }
      : { passed: false, checks: [{ name: 'policy', passed: false, detail: 'private refusal' }] },
  }
  const now = new Date().toISOString()
  const journal = new FileRunJournal(workdir)
  await journal.start({
    id, correlationId, prompt: 'private prompt', mode: 'talos', phase: WorkflowPhase.EXECUTE,
    status: 'running', startedAt: now, updatedAt: now,
  })
  await journal.complete(id, {
    status, output: result.output, verification: result.verification,
    metadata: { correlationId, rulingRequired: true },
  })
  const ruling = new FileRulingRegister(workdir)
  await ruling.record(createRuling(id, result))
  return { workdir, alertBaseDir, id, journal, ruling }
}

describe('out-of-band run monitor', () => {
  it('acknowledges one alert without erasing evidence or suppressing a different code', async () => {
    const { workdir, alertBaseDir, id, journal, ruling } = await fixture('needs_review')
    const options = { rate: 0, seed: 'fixed', alertBaseDir }
    const first = await monitorRunEvidence(workdir, options)
    const original = await readFile(join(first.alertDirectory, `${id}--needs_review.json`), 'utf8')
    const originalRun = await journal.get(id)
    const originalRuling = await ruling.get(id)
    const acknowledged = await acknowledgeEscalation(workdir, id, 'needs_review', 'Reviewed by operator', alertBaseDir)
    expect(acknowledged).toMatchObject({ runId: id, code: 'needs_review', acknowledgement: { reason: 'Reviewed by operator' } })
    expect((await listEscalations(workdir, alertBaseDir))[0]).toEqual(acknowledged)
    const again = await monitorRunEvidence(workdir, options)
    expect(again).toMatchObject({ status: 'acknowledged', newAlerts: [], existingAlerts: 0 })
    expect(await readFile(join(first.alertDirectory, `${id}--needs_review.json`), 'utf8')).toBe(original)
    expect(await journal.get(id)).toEqual(originalRun)
    expect(await ruling.get(id)).toEqual(originalRuling)

    const path = join(workdir, '.sisyphus', 'runs', `${id}.json`)
    const record = JSON.parse(await readFile(path, 'utf8'))
    record.output = 'tampered output'
    await writeFile(path, JSON.stringify(record))
    const fresh = await monitorRunEvidence(workdir, { ...options, rate: 1 })
    expect(fresh.status).toBe('escalated')
    expect(fresh.newAlerts).toEqual([expect.objectContaining({ runId: id, code: 'output_mismatch' })])
  })

  it('refuses to acknowledge absent or duplicate alerts and fails closed on a damaged acknowledgement', async () => {
    const { workdir, alertBaseDir, id } = await fixture('needs_review')
    await expect(acknowledgeEscalation(workdir, id, 'needs_review', 'Reviewed', alertBaseDir)).rejects.toThrow('not found')
    await monitorRunEvidence(workdir, { rate: 0, alertBaseDir })
    await expect(acknowledgeEscalation(workdir, id, 'needs_review', '  ', alertBaseDir)).rejects.toThrow('reason')
    await acknowledgeEscalation(workdir, id, 'needs_review', 'Reviewed', alertBaseDir)
    await expect(acknowledgeEscalation(workdir, id, 'needs_review', 'Again', alertBaseDir)).rejects.toThrow('already acknowledged')
    const dir = escalationDirectory(workdir, alertBaseDir)
    await writeFile(join(dir, `.${id}--needs_review.ack.json`), '{bad json')
    await expect(monitorRunEvidence(workdir, { rate: 0, alertBaseDir })).rejects.toThrow('Invalid acknowledgement')
  })
  it('escalates review-required runs even when random sampling selects none', async () => {
    const { workdir, alertBaseDir, id, journal, ruling } = await fixture('needs_review')
    const originalRun = await journal.get(id)
    const originalRuling = await ruling.get(id)
    const options = { rate: 0, seed: 'fixed', alertBaseDir }
    const first = await monitorRunEvidence(workdir, options)
    expect(first).toMatchObject({
      status: 'escalated',
      audit: { status: 'not_run', sampled: 0, audited: 0 },
      newAlerts: [{ runId: id, code: 'needs_review', source: 'run_status' }],
      existingAlerts: 0,
    })
    expect(first.alertDirectory).toBe(escalationDirectory(workdir, alertBaseDir))
    expect(first.alertDirectory.startsWith(workdir)).toBe(false)
    const second = await monitorRunEvidence(workdir, options)
    expect(second.newAlerts).toEqual([])
    expect(second.existingAlerts).toBe(1)
    expect(await listEscalations(workdir, alertBaseDir)).toEqual(first.newAlerts)
    const raw = await readFile(join(first.alertDirectory, `${id}--needs_review.json`), 'utf8')
    expect(raw).not.toMatch(/private prompt|private output|private refusal/)
    expect(await journal.get(id)).toEqual(originalRun)
    expect(await ruling.get(id)).toEqual(originalRuling)
  })

  it('escalates a sampled evidence mismatch and refuses corrupted inbox records', async () => {
    const { workdir, alertBaseDir, id } = await fixture('completed')
    const journalPath = join(workdir, '.sisyphus', 'runs', `${id}.json`)
    const record = JSON.parse(await readFile(journalPath, 'utf8'))
    record.output = 'tampered private output'
    await writeFile(journalPath, JSON.stringify(record))
    const options = { rate: 1, seed: 'fixed', alertBaseDir }
    const report = await monitorRunEvidence(workdir, options)
    expect(report.status).toBe('escalated')
    expect(report.newAlerts).toEqual([
      expect.objectContaining({ runId: id, code: 'output_mismatch', source: 'ruling_audit' }),
    ])
    expect((await readdir(report.alertDirectory)).length).toBe(1)
    await writeFile(join(report.alertDirectory, `${id}--output_mismatch.json`), '{bad json')
    await expect(listEscalations(workdir, alertBaseDir)).rejects.toThrow()
    await expect(monitorRunEvidence(workdir, options)).rejects.toThrow()
  })

  it('does not claim to audit running-only runs or create an empty alert inbox', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-monitor-target-'))
    const alertBaseDir = await mkdtemp(join(tmpdir(), 'othrys-monitor-inbox-'))
    const id = createRunId()
    await new FileRunJournal(workdir).start({
      id, correlationId: `corr_${id}`, prompt: 'private prompt', mode: 'talos',
      phase: WorkflowPhase.EXECUTE, status: 'running',
      startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    })
    const report = await monitorRunEvidence(workdir, { rate: 1, seed: 'fixed', alertBaseDir })
    expect(report).toMatchObject({ status: 'not_run', audit: { sampled: 1, audited: 0, status: 'not_run' } })
    await expect(readdir(report.alertDirectory)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('publishes a single complete alert when monitors race', async () => {
    const { workdir, alertBaseDir, id } = await fixture('needs_review')
    const reports = await Promise.all(Array.from({ length: 3 }, () =>
      monitorRunEvidence(workdir, { rate: 0, alertBaseDir })))
    expect(reports.reduce((total, report) => total + report.newAlerts.length, 0)).toBe(1)
    expect(reports.reduce((total, report) => total + report.existingAlerts, 0)).toBe(2)
    expect(await listEscalations(workdir, alertBaseDir)).toEqual([
      expect.objectContaining({ runId: id, code: 'needs_review' }),
    ])
  })

  it('escalates interrupted, timed-out, and stalled work without changing the runs', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-monitor-target-'))
    const alertBaseDir = await mkdtemp(join(tmpdir(), 'othrys-monitor-inbox-'))
    const journal = new FileRunJournal(workdir)
    const old = new Date(Date.now() - 120_000).toISOString()
    const ids = [createRunId(), createRunId(), createRunId()]
    for (const id of ids) {
      await journal.start({
        id, correlationId: `corr_${id}`, prompt: 'private task', mode: 'talos',
        phase: WorkflowPhase.EXECUTE, status: 'running', startedAt: old, updatedAt: old,
      })
    }
    await journal.complete(ids[0]!, { status: 'interrupted' })
    await journal.complete(ids[1]!, { status: 'failed', metadata: { workerBudgetExceeded: true } })
    const report = await monitorRunEvidence(workdir, {
      rate: 0, alertBaseDir, staleAfterSeconds: 60,
    })
    expect(report.newAlerts.map(alert => alert.code).sort()).toEqual([
      'interrupted', 'stalled_run', 'worker_timeout',
    ])
    expect((await journal.get(ids[2]!))?.status).toBe('running')
    expect((await journal.get(ids[0]!))?.status).toBe('interrupted')
    expect((await journal.get(ids[1]!))?.status).toBe('failed')
  })

  it('refuses an inbox inside the target writable scope', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-monitor-target-'))
    await expect(monitorRunEvidence(workdir, {
      rate: 0, alertBaseDir: join(workdir, 'inbox'),
    })).rejects.toThrow('outside the target workdir')
  })
})
