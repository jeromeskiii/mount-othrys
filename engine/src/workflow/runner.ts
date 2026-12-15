import { isAbsolute, join, resolve } from 'node:path'
import { TitanRole, VerificationCheck, VerificationResult, WorkflowPhase, WorkflowResult } from '../modes/types.js'
import { TitanAdapter, TitanInput } from '../adapters/types.js'
import { Router } from '../router.js'
import { EventBus } from '../engine/EventBus.js'
import { runVerifications } from './verifier.js'
import { createRunId } from '../storage/RunJournal.js'
import type { RunJournal } from '../storage/RunJournal.js'
import { createRuling, FileRulingRegister } from '../storage/RulingRegister.js'
import { AUDIT_ACTIONS, AUDIT_OPERATORS } from '../storage/AuditTrail.js'
import type { AuditTrail } from '../storage/AuditTrail.js'
import { discoverSkills, SkillRegistry, workdirSkillsTrusted } from '../skills/index.js'
import { autonomyAllowed, TITAN_AUTONOMY_CEILINGS } from './AutonomyPolicy.js'
import type { TitanMode } from '../modes/types.js'
import { validateTaskGrant, type TaskGrant } from './TaskGrant.js'
import { guardFilePath } from './tool-guard.js'

export type AutonomyPhase = 'shadow' | 'supervised' | 'autonomous'

export interface WorkflowRunnerOptions {
  workdir?: string
  verifyTarget?: boolean
  verifyCommands?: string[]
  verifyFiles?: string[]
  verifyHost?: boolean
  dryRun?: boolean
  autonomyPhase?: AutonomyPhase
  taskGrant?: TaskGrant
  /** Retry must not widen the prior task grant. */
  retryGrantScope?: Pick<TaskGrant, 'tools' | 'writePaths'>
  /** Constructor-only installation policy; run() never accepts an override. */
  autonomyCeilings?: Readonly<Record<TitanMode, AutonomyPhase>>
  session?: string
  titanOverride?: string
  correlationId?: string
  apiKeys?: Record<string, string>
  venvs?: Record<string, string>
  rootDir: string
  router?: Router
  eventBus?: EventBus
  journal?: RunJournal
  rulings?: FileRulingRegister
  auditTrail?: AuditTrail
  operator?: string
  signal?: AbortSignal
  maxAttempts?: number
  retryDelayMs?: number
  /** Aggregate worker/retry wall-clock budget, excluding target verification. */
  maxWorkerSeconds?: number
}

export class WorkflowRunner {
  private adapters: Map<string, TitanAdapter>
  private router: Router
  private eventBus?: EventBus
  private journal?: RunJournal
  private rulings?: FileRulingRegister
  private auditTrail?: AuditTrail
  private operator: string
  private readonly autonomyCeilings: Readonly<Record<TitanMode, AutonomyPhase>>

  constructor(adapters: Map<string, TitanAdapter>, options: WorkflowRunnerOptions) {
    this.adapters = adapters
    this.router = options.router ?? new Router()
    this.eventBus = options.eventBus
    this.journal = options.journal
    this.rulings = options.rulings ?? (options.journal && options.workdir ? new FileRulingRegister(options.workdir) : undefined)
    this.auditTrail = options.auditTrail
    this.operator = options.operator ?? AUDIT_OPERATORS.cli
    this.autonomyCeilings = Object.freeze({ ...(options.autonomyCeilings ?? TITAN_AUTONOMY_CEILINGS) })
  }

  async run(message: string, options: WorkflowRunnerOptions): Promise<WorkflowResult> {
    this.eventBus?.emit('route:start', { message })

    const routeResult = options.titanOverride
      ? this.router.routeExplicit(options.titanOverride)
      : this.router.route(message)

    this.eventBus?.emit('route:complete', { result: routeResult })

    const phase = this.phaseFor(routeResult.config.role)
    this.eventBus?.emit('phase:start', { phase, mode: routeResult.mode })

    const runId = this.journal ? createRunId() : undefined
    const correlationId = options.correlationId ?? (runId ? `corr_${runId}` : `corr_${Date.now()}`)
    const autonomyPhase = options.autonomyPhase ?? 'autonomous'
    if (!['shadow', 'supervised', 'autonomous'].includes(autonomyPhase)) {
      throw new Error(`Invalid autonomy phase: ${autonomyPhase}`)
    }
    const shouldVerify = Boolean(options.verifyTarget || options.verifyCommands?.length || options.verifyFiles?.length)
    try {
      if (this.journal && runId) {
        await this.journal.start({
          id: runId,
          correlationId,
          prompt: message,
          mode: routeResult.mode,
          phase,
          status: 'running',
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          metadata: { reason: routeResult.reason, correlationId },
        })
      }
      await this.audit(runId, AUDIT_ACTIONS.runStarted, routeResult.mode, correlationId)

      const ceiling = this.autonomyCeilings[routeResult.mode]
      const autonomyProblem = !ceiling
        ? `No autonomy ceiling for ${routeResult.mode}`
        : !autonomyAllowed(autonomyPhase, ceiling)
          ? `Autonomy ${autonomyPhase} exceeds ${routeResult.mode} ceiling ${ceiling}`
          : undefined
      const supervisionProblem = autonomyPhase === 'supervised'
        ? options.dryRun ? 'Supervised mode cannot skip Titan execution'
          : !shouldVerify || !options.workdir ? 'Supervised mode requires target verification'
            : undefined
        : autonomyPhase === 'shadow' && (shouldVerify || options.verifyHost)
          ? 'Shadow mode cannot run target checks'
          : undefined
      let effectiveGrant: Awaited<ReturnType<typeof validateTaskGrant>> | undefined
      let grantProblem: string | undefined
      if (options.taskGrant) {
        if (autonomyPhase === 'shadow' || options.dryRun || !options.workdir) {
          grantProblem = 'Task grant requires an executing run with an explicit workdir'
        } else {
          try {
            effectiveGrant = await validateTaskGrant(options.taskGrant, routeResult.config, options.workdir)
            if (options.retryGrantScope) {
              const priorTools = new Set(options.retryGrantScope.tools)
              const priorPaths = new Set(options.retryGrantScope.writePaths)
              if (effectiveGrant.tools.some(tool => !priorTools.has(tool))
                || effectiveGrant.writePaths.some(path => !priorPaths.has(path))) {
                grantProblem = 'Retry grant cannot widen the original task scope'
              }
            }
          } catch (error) {
            grantProblem = error instanceof Error ? error.message : 'Invalid task grant'
          }
        }
      } else if (options.retryGrantScope) {
        grantProblem = 'Retry needs a fresh task grant'
      }
      if (autonomyPhase === 'shadow' || supervisionProblem || autonomyProblem || grantProblem) {
        const shadow = autonomyPhase === 'shadow' && !supervisionProblem && !autonomyProblem
          && !grantProblem
        const detail = autonomyProblem ?? supervisionProblem ?? grantProblem ?? 'Shadow mode: no Titan or target commands ran'
        const result: WorkflowResult = {
          mode: routeResult.mode,
          phase,
          output: detail,
          metadata: {
            reason: routeResult.reason, correlationId, autonomyPhase, autonomyCeiling: ceiling ?? null,
            ...(runId ? { runId } : {}),
          },
          status: shadow ? 'intermediate' : 'failed',
          verification: {
            passed: false,
            checks: [{
              name: autonomyProblem ? 'autonomy' : grantProblem ? 'task-grant' : shadow ? 'shadow' : 'supervision',
              passed: false,
              status: shadow ? 'skipped' : 'failed',
              detail,
            }],
          },
        }
        await this.finishJournal(runId, result, correlationId)
        this.eventBus?.emit('phase:complete', { phase, mode: routeResult.mode, output: result.output })
        this.eventBus?.emit('workflow:complete', { result })
        return result
      }
      if (effectiveGrant) {
        await this.audit(runId, AUDIT_ACTIONS.taskGrantApplied, routeResult.mode, correlationId)
      }

      const adapter = this.adapters.get(routeResult.mode) ?? this.adapters.get(String(routeResult.mode))
      if (!adapter) {
        const result: WorkflowResult = {
          mode: routeResult.mode,
          phase: WorkflowPhase.ROUTE,
          output: `No adapter found for mode: ${routeResult.mode}`,
          metadata: {
            reason: routeResult.reason, error: 'missing_adapter', correlationId, autonomyPhase,
            autonomyCeiling: ceiling ?? null,
            ...(runId ? { runId } : {}),
          },
          status: 'failed',
          verification: {
            passed: false,
            checks: [{ name: 'adapter', passed: false, status: 'failed', detail: `No adapter for ${routeResult.mode}` }],
          },
        }
        await this.finishJournal(runId, result, correlationId)
        return result
      }

      const targetWorkdir = options.workdir ?? options.rootDir
      const primarySkillsDir = join(targetWorkdir, '.agents', 'skills')
      const claudeSkillsDir = join(targetWorkdir, '.claude', 'skills')
      const fallbackSkillsDir = join(options.rootDir, '.agents', 'skills')
      // A target's SKILL.md reaches the worker's system prompt, so treat it as
      // untrusted unless the caller opts in or the target is the installation.
      const targetSkillsTrusted = workdirSkillsTrusted()
        || resolve(targetWorkdir) === resolve(options.rootDir)
      const skills = targetSkillsTrusted ? await discoverSkills(primarySkillsDir) : []
      if (targetSkillsTrusted && skills.length === 0) {
        skills.push(...(await discoverSkills(claudeSkillsDir)))
      }
      if (skills.length === 0 && resolve(primarySkillsDir) !== resolve(fallbackSkillsDir)) {
        skills.push(...(await discoverSkills(fallbackSkillsDir)))
      }
      const skillRegistry = new SkillRegistry(skills)
      const matches = skillRegistry.findMatching(message)
      const skillPrompt = skillRegistry.formatPromptInstructions(matches)

      const effectiveSystemPrompt = skillPrompt
        ? `${routeResult.config.systemPrompt}\n\n---\n\n${skillPrompt}`
        : routeResult.config.systemPrompt

      const budgetSeconds = Math.min(
        options.maxWorkerSeconds ?? 600,
        effectiveGrant ? (Date.parse(effectiveGrant.expiresAt) - Date.now()) / 1000 : Infinity,
      )
      if (!Number.isFinite(budgetSeconds) || budgetSeconds <= 0) {
        throw new Error('maxWorkerSeconds must be a positive number')
      }
      const budgetSignal = AbortSignal.timeout(Math.ceil(budgetSeconds * 1_000))
      const workerSignal = options.signal
        ? AbortSignal.any([options.signal, budgetSignal])
        : budgetSignal

      const input: TitanInput = {
        prompt: message,
        workdir: options.workdir,
        session: options.session,
        signal: workerSignal,
        correlationId,
        ...(effectiveGrant ? { taskGrant: effectiveGrant } : {}),
        context: {
          systemPrompt: effectiveSystemPrompt,
          mode: routeResult.mode,
          phase,
          correlationId,
          activeSkills: matches.map(m => m.skill.metadata.name),
        },
        onToolEvent: event => {
          if (event.type === 'tool:start') {
            this.eventBus?.emit('tool:start', { tool: event.tool, input: event.input })
          } else {
            this.eventBus?.emit('tool:complete', {
              tool: event.tool,
              success: event.success,
              output: event.output,
            })
          }
        },
      }

      let result: Awaited<ReturnType<TitanAdapter['execute']>>
      if (options.dryRun) {
        result = {
          output: `dry-run: skipped ${routeResult.config.name} execution`,
          metadata: { dryRun: true },
          passed: true,
          status: 'completed',
          checks: [{ name: 'dry-run', passed: true, status: 'skipped', detail: 'Titan execution skipped by explicit request' }],
        }
      } else {
        const maxAttempts = Math.min(4, Math.max(1, Math.floor(options.maxAttempts ?? 1)))
        const retryDelayMs = Math.min(30_000, Math.max(0, Math.floor(options.retryDelayMs ?? 250)))
        let attempts = 0
        do {
          attempts += 1
          if (workerSignal.aborted) {
            result = {
              output: 'Titan run cancelled',
              metadata: { cancelled: true },
              passed: false,
              status: 'failed',
              checks: [{ name: 'cancelled', passed: false, detail: 'Worker budget or caller cancellation' }],
            }
            break
          }
          result = await adapter.execute(input)
          if (result.passed || attempts >= maxAttempts || !isRetryable(result) || workerSignal.aborted) break
          await waitForRetry(retryDelayMs, workerSignal)
        } while (!workerSignal.aborted)

        result = {
          ...result,
          metadata: { ...result.metadata, attempts },
        }
      }
      result = {
        ...result,
        checks: normalizeVerificationChecks(result.checks),
      }
      if (workerSignal.aborted) {
        result = {
          ...result,
          output: budgetSignal.aborted && !options.signal?.aborted ? 'Worker budget exceeded' : 'Titan run cancelled',
          metadata: {
            ...result.metadata,
            cancelled: true,
            ...(budgetSignal.aborted && !options.signal?.aborted ? { workerBudgetExceeded: true } : {}),
          },
          passed: false,
          status: 'failed',
          checks: [{
            name: 'cancelled', passed: false, status: 'failed',
            detail: budgetSignal.aborted && !options.signal?.aborted ? 'Worker budget exceeded' : 'Titan run cancelled',
          }],
        }
      }
      this.eventBus?.emit('phase:complete', { phase, mode: routeResult.mode, output: result.output })

      let verification: VerificationResult = {
        passed: result.passed && result.checks.every(check => check.passed),
        checks: result.checks,
      }
      let targetVerificationFailed = false
      if (shouldVerify && options.workdir && !result.metadata.cancelled) {
        this.eventBus?.emit('verification:start', { mode: routeResult.mode })
        const fileChecks = options.verifyFiles?.map(path => {
          if (!path || path.includes('\0') || isAbsolute(path)) {
            throw new Error(`--verify-file requires a relative file path inside the workdir: ${path}`)
          }
          // Same containment and symlink rules as every other guarded path;
          // a required output file is not a special case.
          const guarded = guardFilePath(path, options.workdir!)
          if (!guarded.allowed) {
            throw new Error(`--verify-file requires a relative file path inside the workdir: ${path} (${guarded.blockedReason})`)
          }
          return { name: `file:${path}`, path: resolve(options.workdir!, path), shouldExist: true }
        })
        const customCommands = options.verifyCommands?.map((command, index) => ({
          name: `custom-${index + 1}`,
          command,
        }))
        const envChecks = await runVerifications({
          workdir: options.workdir,
          rootDir: options.rootDir,
          sandbox: !options.verifyHost,
          signal: options.signal,
          ...(customCommands ? { commands: customCommands } : {}),
          ...(fileChecks ? { fileChecks } : {}),
        })
        // Merge instead of replace: environment checks must not mask a failed
        // Titan run (e.g. spawn/exit failures). Every check has to pass.
        verification = {
          passed: verification.passed && envChecks.passed,
          checks: [...verification.checks, ...envChecks.checks],
          provenance: envChecks.provenance,
        }
        targetVerificationFailed = !envChecks.passed
        this.eventBus?.emit('verification:complete', { mode: routeResult.mode, result: verification })
      }

      const workflowResult: WorkflowResult = {
        mode: routeResult.mode,
        phase,
        output: result.output,
        metadata: {
          ...result.metadata,
          reason: routeResult.reason,
          correlationId,
          autonomyPhase,
          autonomyCeiling: ceiling,
          ...(effectiveGrant ? { taskGrant: effectiveGrant } : {}),
          ...(runId ? { runId } : {}),
          ...(targetVerificationFailed ? { targetVerificationFailed: true } : {}),
        },
        verification,
        status: targetVerificationFailed ? 'failed' : (result.status ?? (verification.passed ? 'completed' : 'failed')),
      }

      await this.finishJournal(runId, workflowResult, correlationId)
      this.eventBus?.emit('workflow:complete', { result: workflowResult })
      return workflowResult
    } catch (error) {
      if (this.journal && runId) {
        await this.failJournal(runId, error)
      }
      await this.audit(runId, AUDIT_ACTIONS.runFailed, 'error', correlationId)
      throw error
    }
  }

  /**
   * Append one entry to the audit trail.
   *
   * A failure to record must not fail the run: the trail is evidence, and a
   * run that vanishes because nobody could write the evidence would hide the run
   * from whoever looks for it later.
   */
  private async audit(runId: string | undefined, action: string, subject: string, correlationId?: string): Promise<void> {
    if (!this.auditTrail) return
    try {
      await this.auditTrail.append({
        subject: runId ?? subject,
        action,
        operator: this.operator,
        correlationId,
      })
    } catch (error: unknown) {
      const auditError = error instanceof Error ? error : new Error(String(error))
      this.eventBus?.emit('audit:error', {
        error: auditError,
        action,
        ...(runId ? { runId } : {}),
      })
      // The trail is best-effort for the run path. `audit-verify` reports what
      // reached the file.
    }
  }

  private async finishJournal(runId: string | undefined, result: WorkflowResult, correlationId?: string): Promise<void> {
    if (!this.journal || !runId) return
    await this.journal.complete(runId, {
      status: result.status,
      output: boundForJournal(result.output),
      metadata: { ...result.metadata, rulingRequired: Boolean(this.rulings) },
      verification: result.verification,
      ...(result.status === 'failed' || result.status === 'needs_review'
        ? { error: String(result.metadata.error ?? result.output).slice(0, 1_000) }
        : {}),
    })
    // Persist a separate ruling for each terminal run. If persistence fails,
    // run() marks the journal failed rather than returning success.
    await this.rulings?.record(createRuling(runId, result, boundForJournal(result.output)))
    await this.audit(
      runId,
      result.status === 'needs_review' ? AUDIT_ACTIONS.runReviewRequired
        : result.status === 'failed' ? AUDIT_ACTIONS.runFailed : AUDIT_ACTIONS.runCompleted,
      result.mode,
      correlationId,
    )
  }

  private async failJournal(runId: string, error: unknown): Promise<void> {
    try {
      await this.journal?.fail(runId, error instanceof Error ? error.message : String(error))
    } catch {
      // Preserve the original workflow error if journal persistence also fails.
    }
  }

  private phaseFor(role: TitanRole): WorkflowPhase {
    if (role === TitanRole.PLANNER) return WorkflowPhase.PLAN
    if (role === TitanRole.ADVISOR) return WorkflowPhase.ADVISE
    if (role === TitanRole.ORCHESTRATOR) return WorkflowPhase.ORCHESTRATE
    return WorkflowPhase.EXECUTE
  }
}

function normalizeVerificationChecks(checks: VerificationCheck[]): VerificationCheck[] {
  return checks.map(check => {
    const status = check.status === 'passed' && !check.passed
      ? 'failed'
      : check.status ?? (check.passed ? 'passed' : 'failed')
    return { ...check, status, passed: check.passed && (status === 'passed' || status === 'skipped') }
  })
}

/** A requested providerless dry-run succeeds as a workflow, not as verification. */
export function workflowSucceeded(result: WorkflowResult): boolean {
  if (result.status !== 'completed') return false
  if (result.verification.passed) return true
  return result.metadata.dryRun === true
    && result.verification.checks.every(check => check.passed || check.status === 'skipped')
}

/**
 * Failure details a retry can clear.
 *
 * The provider SDKs name their transient failures in the exception class and
 * the status code, not in prose. A rate limit arrives as
 * `openai.RateLimitError: 429 Too Many Requests`, a dropped connection as
 * `APIConnectionError`, and an overloaded backend as `503` or `overloaded`.
 * Matching only the words "timed out", "temporarily", and "unavailable" left
 * `--retries` inert for those, which are the failures it exists for.
 *
 * Each entry names a condition a retry can change. A missing binary, a
 * rejected credential, and a bad model id stay out: they fail the same way on
 * every attempt.
 */
const TRANSIENT_FAILURE = new RegExp(
  [
    'timed out',
    'temporarily',
    'unavailable',
    'rate.?limit',
    'too many requests',
    'overloaded',
    'connection (?:error|reset|refused|aborted)',
    '\\b429\\b',
    '\\b50[234]\\b',
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'EAI_AGAIN',
  ].join('|'),
  'i',
)

/**
 * Cap on the run output written to the journal.
 *
 * The worker already bounds a single tool result at 16,000 characters
 * (`MAX_OUTPUT_CHARS` in `othrys/tools.py`), and a run's output runs well past
 * one tool result. The journal used to keep 8,000, which cut evidence the run
 * had already produced and left no trace of the cut. A bound stays, because a
 * journal file must not grow without limit, and the bound states the loss.
 */
const JOURNAL_OUTPUT_LIMIT = 16_000

export function boundForJournal(output: string): string {
  if (output.length <= JOURNAL_OUTPUT_LIMIT) return output
  const kept = output.slice(0, JOURNAL_OUTPUT_LIMIT)
  const omitted = output.length - JOURNAL_OUTPUT_LIMIT
  return `${kept}\n\n[... journal truncated ${omitted} of ${output.length} chars; ` +
    'the run streamed the full output before this point ...]'
}

function isRetryable(result: Awaited<ReturnType<TitanAdapter['execute']>>): boolean {
  if (result.metadata.cancelled) return false
  if (result.metadata.timedOut) return true
  return result.checks.some(check => check.name === 'output')
    || result.checks.some(check => check.name === 'spawn' && TRANSIENT_FAILURE.test(check.detail))
}

async function waitForRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs === 0 || signal?.aborted) return
  await new Promise<void>(resolve => {
    const onAbort = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
