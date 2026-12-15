import { resolve } from 'node:path'
import { AuditCheckpoint } from '../storage/AuditCheckpoint.js'
import { AuditTrail } from '../storage/AuditTrail.js'
import { FileRunJournal } from '../storage/RunJournal.js'
import { S3AuditAnchor } from '../storage/S3AuditAnchor.js'
import { TitanMode } from '../modes/types.js'
import { autonomyAllowed, TITAN_AUTONOMY_CEILINGS } from './AutonomyPolicy.js'
import { sampleRunEvidence } from './ShadowAudit.js'
import { surveyTarget } from './TargetSurvey.js'
import type { AutonomyPhase } from './runner.js'

export interface PromotionReadiness {
  titan: TitanMode
  currentCeiling: AutonomyPhase
  proposedCeiling: AutonomyPhase
  workdir: string
  surveyStatus: string
  evidenceStatus: string
  cleanRuns: number
  auditEntries: number
  checkpointStatus: string
  blockers: string[]
  /** Advisory observations that do not block a review. */
  notes: string[]
  readyForReview: boolean
}

/**
 * Gather evidence before a human-reviewed installation policy change.
 * Never mutates ceilings or grants autonomy to a worker.
 */
export async function checkPromotionReadiness(
  titan: TitanMode,
  proposedCeiling: AutonomyPhase,
  workdir: string,
  options: {
    ceilings?: Readonly<Record<TitanMode, AutonomyPhase>>
    checkpointBaseDir?: string
  } = {},
): Promise<PromotionReadiness> {
  const ceilings = options.ceilings ?? TITAN_AUTONOMY_CEILINGS
  const currentCeiling = ceilings[titan]
  if (!currentCeiling) throw new Error(`No installation ceiling for ${titan}`)
  const root = resolve(workdir)
  const [survey, sample, records] = await Promise.all([
    surveyTarget(root),
    sampleRunEvidence(root, { rate: 1, seed: `promotion:${titan}` }),
    new FileRunJournal(root).list(),
  ])
  const trail = new AuditTrail(root)
  const verification = await trail.verify()
  const entries = await trail.read()
  const checkpoint = await new AuditCheckpoint(root, {
    ...(options.checkpointBaseDir ? { baseDir: options.checkpointBaseDir } : {}),
  }).compare(entries)
  const anchor = S3AuditAnchor.fromEnv()
  let anchorValid = true
  if (anchor) {
    try {
      const comparison = await anchor.compare(root, entries)
      anchorValid = comparison.status === 'match'
    } catch {
      anchorValid = false
    }
  }
  const supervisedEvidence = proposedCeiling === 'autonomous'
  const cleanRuns = records.filter(record =>
    record.mode === titan
    && (supervisedEvidence
      ? record.status === 'completed'
        && record.verification?.passed === true
        && record.metadata?.autonomyPhase === 'supervised'
      : record.status === 'intermediate' && record.metadata?.autonomyPhase === 'shadow')
  ).length
  const blockers: string[] = []
  const notes: string[] = []
  if (proposedCeiling === currentCeiling) {
    notes.push(`ceiling already at ${currentCeiling}`)
  } else if (autonomyAllowed(proposedCeiling, currentCeiling)) {
    blockers.push('proposed ceiling lowers autonomy')
  }
  // Evidence requirements describe a promotion. A review that asks for the
  // ceiling already in force has nothing to promote, so it reports the note and
  // keeps the survey and audit checks without demanding promotion evidence.
  const promoting = proposedCeiling !== currentCeiling
    && !autonomyAllowed(proposedCeiling, currentCeiling)
  if (promoting && currentCeiling === 'shadow' && proposedCeiling === 'autonomous') {
    blockers.push('promotion must pass through supervised')
  }
  if (survey.status !== 'ready') blockers.push(`target survey: ${survey.status}`)
  // Only an error finding fails the audit; warnings stay visible without
  // turning a passed audit into the contradictory blocker `ruling audit: passed`.
  if (sample.status !== 'passed') blockers.push(`ruling audit: ${sample.status}`)
  const warnings = sample.findings.filter(finding => finding.severity === 'warning').length
  if (warnings > 0) notes.push(`ruling audit warnings: ${warnings}`)
  if (promoting && cleanRuns < 3) blockers.push(`need three clean ${supervisedEvidence ? 'supervised' : 'shadow'} runs`)
  if (!verification.valid || verification.entries === 0) blockers.push('audit trail missing or invalid')
  if (checkpoint.status !== 'match' || checkpoint.entries !== verification.entries) {
    blockers.push('audit checkpoint missing, incomplete, or divergent')
  }
  if (!anchorValid) blockers.push('configured S3 audit anchor unavailable or divergent')
  return {
    titan, currentCeiling, proposedCeiling, workdir: root,
    surveyStatus: survey.status, evidenceStatus: sample.status,
    cleanRuns, auditEntries: verification.entries,
    checkpointStatus: checkpoint.status,
    blockers, notes, readyForReview: blockers.length === 0,
  }
}
