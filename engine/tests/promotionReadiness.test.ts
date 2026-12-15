import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkPromotionReadiness } from '../src/workflow/PromotionReadiness'
import { TITAN_AUTONOMY_CEILINGS } from '../src/workflow/AutonomyPolicy'
import { AuditCheckpoint } from '../src/storage/AuditCheckpoint'
import { AuditTrail } from '../src/storage/AuditTrail'
import { FileRunJournal, createRunId } from '../src/storage/RunJournal'
import { FileRulingRegister, createRuling } from '../src/storage/RulingRegister'
import { TitanMode, WorkflowPhase, type WorkflowResult } from '../src/modes/types'

async function fixture(phase: 'shadow' | 'supervised', count = 3) {
  const workdir = await mkdtemp(join(tmpdir(), 'othrys-promotion-'))
  const checkpointBaseDir = await mkdtemp(join(tmpdir(), 'othrys-promotion-checkpoints-'))
  await writeFile(join(workdir, 'package.json'), JSON.stringify({ scripts: { test: 'echo ok' } }))
  const journal = new FileRunJournal(workdir)
  const rulings = new FileRulingRegister(workdir)
  const trail = new AuditTrail(workdir, new AuditCheckpoint(workdir, { baseDir: checkpointBaseDir }))
  for (let index = 0; index < count; index += 1) {
    const id = createRunId()
    const correlationId = `corr_${id}`
    const result: WorkflowResult = {
      mode: TitanMode.TALOS, phase: WorkflowPhase.EXECUTE,
      output: phase === 'shadow' ? 'no worker ran' : 'answer',
      metadata: { correlationId, autonomyPhase: phase },
      status: phase === 'shadow' ? 'intermediate' : 'completed',
      verification: phase === 'shadow'
        ? { passed: false, checks: [{ name: 'shadow', status: 'skipped', passed: false, detail: 'no worker' }] }
        : { passed: true, checks: [{ name: 'test', status: 'passed', passed: true, detail: 'ok' }] },
    }
    const now = new Date().toISOString()
    await journal.start({
      id, correlationId, prompt: 'private', mode: TitanMode.TALOS,
      phase: WorkflowPhase.EXECUTE, status: 'running', startedAt: now, updatedAt: now,
    })
    await journal.complete(id, {
      status: result.status, output: result.output,
      metadata: { ...result.metadata, rulingRequired: true },
      verification: result.verification,
    })
    await rulings.record(createRuling(id, result))
    await trail.append({ subject: id, action: 'run.started', operator: 'cli', correlationId })
    await trail.append({ subject: id, action: 'run.completed', operator: 'cli', correlationId })
  }
  return { workdir, checkpointBaseDir }
}

describe('promotion readiness', () => {
  it('requires three clean supervised records, a survey, and checkpointed audit evidence', async () => {
    const { workdir, checkpointBaseDir } = await fixture('supervised')
    const ceilings = { ...TITAN_AUTONOMY_CEILINGS, [TitanMode.TALOS]: 'supervised' as const }
    const ready = await checkPromotionReadiness(TitanMode.TALOS, 'autonomous', workdir, {
      ceilings, checkpointBaseDir,
    })
    expect(ready).toMatchObject({
      currentCeiling: 'supervised', proposedCeiling: 'autonomous',
      surveyStatus: 'ready', evidenceStatus: 'passed',
      cleanRuns: 3, auditEntries: 6, checkpointStatus: 'match',
      blockers: [], readyForReview: true,
    })
    const missingCheckpoint = await checkPromotionReadiness(TitanMode.TALOS, 'autonomous', workdir, {
      ceilings, checkpointBaseDir: join(workdir, 'absent'),
    })
    expect(missingCheckpoint.readyForReview).toBe(false)
    expect(missingCheckpoint.blockers).toContain('audit checkpoint missing, incomplete, or divergent')
  })

  it('refuses a jump from shadow to autonomous', async () => {
    const { workdir, checkpointBaseDir } = await fixture('shadow')
    const ceilings = { ...TITAN_AUTONOMY_CEILINGS, [TitanMode.TALOS]: 'shadow' as const }
    const review = await checkPromotionReadiness(TitanMode.TALOS, 'autonomous', workdir, {
      ceilings, checkpointBaseDir,
    })
    expect(review.readyForReview).toBe(false)
    expect(review.blockers).toContain('promotion must pass through supervised')
    const supervised = await checkPromotionReadiness(TitanMode.TALOS, 'supervised', workdir, {
      ceilings, checkpointBaseDir,
    })
    expect(supervised.readyForReview).toBe(true)
  })

  it('reports an equal ceiling as a note rather than a blocker', async () => {
    const { workdir, checkpointBaseDir } = await fixture('supervised')
    const ceilings = { ...TITAN_AUTONOMY_CEILINGS, [TitanMode.TALOS]: 'supervised' as const }
    const review = await checkPromotionReadiness(TitanMode.TALOS, 'supervised', workdir, {
      ceilings, checkpointBaseDir,
    })
    expect(review.blockers).toEqual([])
    expect(review.notes).toContain('ceiling already at supervised')
    expect(review.readyForReview).toBe(true)
  })

  it('reports audit warnings without blocking on them', async () => {
    const { workdir, checkpointBaseDir } = await fixture('shadow')
    const journal = new FileRunJournal(workdir)
    const legacy = createRunId()
    const now = new Date().toISOString()
    await journal.start({
      id: legacy, correlationId: `corr_${legacy}`, prompt: 'private', mode: TitanMode.TALOS,
      phase: WorkflowPhase.EXECUTE, status: 'running', startedAt: now, updatedAt: now,
    })
    // A completed run without a ruling is a warning finding, not an error.
    await journal.complete(legacy, { status: 'completed', output: 'legacy output' })

    const ceilings = { ...TITAN_AUTONOMY_CEILINGS, [TitanMode.TALOS]: 'shadow' as const }
    const review = await checkPromotionReadiness(TitanMode.TALOS, 'supervised', workdir, {
      ceilings, checkpointBaseDir,
    })
    expect(review.evidenceStatus).toBe('passed')
    expect(review.blockers).not.toContain('ruling audit: passed')
    expect(review.notes.some(note => note.includes('warning'))).toBe(true)
  })

  it('blocks a proposal that lowers the ceiling', async () => {
    const { workdir, checkpointBaseDir } = await fixture('supervised')
    const ceilings = { ...TITAN_AUTONOMY_CEILINGS, [TitanMode.TALOS]: 'supervised' as const }
    const review = await checkPromotionReadiness(TitanMode.TALOS, 'shadow', workdir, {
      ceilings, checkpointBaseDir,
    })
    expect(review.blockers).toContain('proposed ceiling lowers autonomy')
  })

  it('does not call a proposal ready without enough prior runs', async () => {
    const { workdir, checkpointBaseDir } = await fixture('supervised', 2)
    const ceilings = { ...TITAN_AUTONOMY_CEILINGS, [TitanMode.TALOS]: 'supervised' as const }
    const review = await checkPromotionReadiness(TitanMode.TALOS, 'autonomous', workdir, {
      ceilings, checkpointBaseDir,
    })
    expect(review.readyForReview).toBe(false)
    expect(review.blockers).toContain('need three clean supervised runs')
  })
})
