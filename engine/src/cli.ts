#!/usr/bin/env node

import { resolve } from 'node:path'
import { Command } from 'commander'
import { TITAN_REGISTRY, UnknownTitanError, getTitan, listTitans } from './modes/registry.js'
import { PYTHON_TOOLS, TitanMode, type PythonTool } from './modes/types.js'
import { route } from './router.js'
import { WorkflowRunner, workflowSucceeded, type AutonomyPhase } from './workflow/runner.js'
import { surveyTarget } from './workflow/TargetSurvey.js'
import { assertInstallationAutonomyPolicy, TITAN_AUTONOMY_CEILINGS } from './workflow/AutonomyPolicy.js'
import { checkPromotionReadiness } from './workflow/PromotionReadiness.js'
import { acknowledgeEscalation, listEscalations, monitorRunEvidence } from './workflow/RunMonitor.js'
import { setTimeout as wait } from 'node:timers/promises'
import type { TaskGrant } from './workflow/TaskGrant.js'
import { renderProgress } from './workflow/progress.js'
import { PythonTitanAdapter } from './adapters/python-adapter.js'
import { ThemisAdapter } from './adapters/themis-adapter.js'
import { TitanAdapter } from './adapters/types.js'
import {
  loadConfig,
  readConfigFile,
  resolveProviderModel,
  resolveThemisBackend,
  resolveVenvs,
  configPath,
  writeConfigFile,
} from './config.js'
import { FileRunJournal } from './storage/RunJournal.js'
import { FileRulingRegister } from './storage/RulingRegister.js'
import { sampleRunEvidence } from './workflow/ShadowAudit.js'
import { AuditTrail } from './storage/AuditTrail.js'
import { AuditCheckpoint, checkpointsEnabled } from './storage/AuditCheckpoint.js'
import { S3AuditAnchor } from './storage/S3AuditAnchor.js'

const program = new Command()

program
  .name('mount-othrys')
  .description('Mount Othrys: Unified Titan Intelligence')
  .version('0.1.0')

const autonomyCmd = program
  .command('autonomy')
  .description('Inspect installation-enforced autonomy ceilings and promotion evidence')

autonomyCmd
  .command('status')
  .description('Show installation-enforced Titan autonomy ceilings')
  .option('--json', 'output as JSON')
  .action((opts: { json?: boolean }) => {
    assertInstallationAutonomyPolicy(loadConfig().rootDir)
    if (opts.json) console.log(JSON.stringify(TITAN_AUTONOMY_CEILINGS, null, 2))
    else for (const [titan, ceiling] of Object.entries(TITAN_AUTONOMY_CEILINGS)) {
      console.log(`${titan}: ${ceiling}`)
    }
  })

autonomyCmd
  .command('promotion-check')
  .description('Check survey and audit evidence before a reviewed policy promotion')
  .requiredOption('--titan <name>', 'Titan whose ceiling would change')
  .requiredOption('--to <phase>', 'proposed ceiling: supervised or autonomous')
  .option('--workdir <dir>', 'target working directory', '.')
  .option('--json', 'output as JSON')
  .action(async (opts: { titan: string; to: string; workdir?: string; json?: boolean }) => {
    assertInstallationAutonomyPolicy(loadConfig().rootDir)
    const titan = getTitan(opts.titan).mode
    if (opts.to !== 'supervised' && opts.to !== 'autonomous') {
      throw new Error('--to accepts supervised or autonomous')
    }
    const result = await checkPromotionReadiness(titan, opts.to, resolveWorkdir(opts.workdir))
    if (opts.json) console.log(JSON.stringify(result, null, 2))
    else {
      console.log(`${result.titan}: ${result.currentCeiling} → ${result.proposedCeiling}`)
      console.log(`Evidence: ${result.cleanRuns} clean runs, survey ${result.surveyStatus}, audit ${result.evidenceStatus}`)
      for (const blocker of result.blockers) console.log(`Blocker: ${blocker}`)
      for (const note of result.notes) console.log(`Note: ${note}`)
      console.log(result.readyForReview ? 'READY FOR HUMAN REVIEW (no policy changed)' : 'NOT READY')
    }
    if (!result.readyForReview) process.exitCode = 1
  })

program
  .command('tahrir')
  .description('Survey target checks, tooling, and config names without executing target code')
  .option('--workdir <dir>', 'target working directory', '.')
  .option('--json', 'output as JSON')
  .action(async (opts: { workdir?: string; json?: boolean }) => {
    const report = await surveyTarget(resolveWorkdir(opts.workdir))
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      console.log(`Survey: ${report.workdir} (${report.status})`)
      console.log(`Detected: ${report.detectedFiles.join(', ') || '(none)'}`)
      console.log(`Checks: ${report.checks.map(check => check.name).join(', ') || '(none)'}`)
      for (const tool of report.tools) {
        console.log(`Tool ${tool.name}: ${tool.available ? 'available' : 'missing'}`)
      }
      console.log(`Ruling files: ${report.rulingFiles}`)
    }
    if (report.status !== 'ready') process.exitCode = report.status === 'no_checks' ? 2 : 1
  })

program
  .command('route')
  .description('Classify and route a request to the appropriate Titan')
  .argument('<message>', 'natural-language request')
  .option('--json', 'output as JSON')
  .option('--execute', 'also execute the routed command')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--retries <count>', 'retry transient worker failures (0-3)', '0')
  .option('--autonomy <phase>', 'shadow, supervised, or autonomous (default)', 'autonomous')
  .option('--worker-budget-seconds <seconds>', 'total worker/retry wall-clock limit (default: 600)')
  .option('--verify', 'run target project build, test, and lint scripts after execution')
  .option('--verify-command <command>', 'add a custom target verification command (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--verify-file <path>', 'require a workdir-relative file after execution (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--verify-host', 'run target verification on the host; use only for trusted workdirs')
  .option('--dry-run', 'skip Titan execution and only run requested verification')
  .option('--grant-tool <tool>', 'narrow this run to a Python tool (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--grant-write-path <dir>', 'existing relative directory this run may write (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--grant-reason <text>', 'operator reason for the temporary grant')
  .option('--grant-ttl-seconds <seconds>', 'grant lifetime, maximum 600 (default: 300)')
  .action(async (message: string, opts: { json?: boolean; execute?: boolean; verify?: boolean; verifyCommand?: string[]; verifyFile?: string[]; verifyHost?: boolean; dryRun?: boolean; workdir?: string; retries?: string; workerBudgetSeconds?: string; autonomy?: string } & GrantCliOptions) => {
    const taskGrant = taskGrantFromCli(opts)
    if (taskGrant && !opts.execute) throw new Error('Task grants require route --execute')
    const result = route(message)
    if (opts.json) {
      console.log(JSON.stringify({
        message: message.slice(0, 200),
        titan: result.config.name.toLowerCase(),
        mode: result.mode,
        domain: result.config.role,
        reason: result.reason,
      }, null, 2))
    } else {
      console.log(`  → ${result.config.name} (${result.config.role})`)
      console.log(`    Reason: ${result.reason}`)
    }

    if (opts.execute) {
      const workdir = resolveWorkdir(opts.workdir)
      const { config, runner, dispose } = await createWorkflowRunner(workdir, { quiet: opts.json })
      const cancellation = createCancellation()
      const workflowResult = await runner.run(message, {
        rootDir: config.rootDir,
        workdir,
        verifyTarget: opts.verify,
        verifyCommands: opts.verifyCommand,
        verifyFiles: opts.verifyFile,
        verifyHost: opts.verifyHost,
        dryRun: opts.dryRun,
        autonomyPhase: autonomyFromCli(opts.autonomy),
        taskGrant,
        signal: cancellation.signal,
        maxAttempts: attemptsFromRetries(opts.retries),
        maxWorkerSeconds: workerBudgetFromCli(opts.workerBudgetSeconds),
      })
      dispose()
      cancellation.dispose()
      if (opts.json) {
        console.log(JSON.stringify(workflowResult, null, 2))
      } else if (workflowSucceeded(workflowResult)) {
        console.log(`\n${workflowResult.output}`)
      } else {
        // Failures, including worker stderr summaries, belong on stderr (D-4).
        console.error(`\n${workflowResult.output}`)
      }
      process.exit(workflowSucceeded(workflowResult) ? 0 : 1)
    }
  })

program
  .command('titan')
  .description('Show Titan info or list all Titans')
  .argument('[name]', 'Titan name')
  .option('--list', 'list all Titans')
  .option('--json', 'output as JSON')
  .action((name: string | undefined, opts: { list?: boolean; json?: boolean }) => {
    if (opts.list || !name) {
      const titans = listTitans()
      if (opts.json) {
        console.log(JSON.stringify(titans.map(t => ({
          name: t.name.toLowerCase(),
          domain: t.role,
          model: t.model ?? 'default',
          description: t.description,
          adapter: t.adapterType,
        })), null, 2))
      } else {
        console.log('Available Titans:\n')
        for (const t of titans) {
          console.log(`  ${t.name.padEnd(10)} (${t.role})`)
          console.log(`             ${t.description}`)
          console.log(`             adapter: ${t.adapterType}, model: ${t.model ?? 'default'}`)
          console.log()
        }
      }
      return
    }

    let titan
    try {
      titan = getTitan(name)
    } catch (error) {
      if (reportUnknownTitan(error)) return
      throw error
    }
    if (opts.json) {
      console.log(JSON.stringify({
        name: titan.name.toLowerCase(),
        domain: titan.role,
        model: titan.model ?? 'default',
        description: titan.description,
        toolAccess: titan.toolAccess,
        toolBlocked: titan.toolBlocked,
        adapter: titan.adapterType,
        keywords: titan.keywords,
      }, null, 2))
    } else {
      console.log(`Titan: ${titan.name}`)
      console.log(`Domain: ${titan.role}`)
      console.log(`Description: ${titan.description}`)
      console.log(`Adapter: ${titan.adapterType}`)
      console.log(`Tool access: ${titan.toolAccess.join(', ')}`)
      console.log(`Tool blocked: ${titan.toolBlocked.join(', ') || '(none)'}`)
      console.log(`Keywords: ${titan.keywords.join(', ')}`)
    }
  })

program
  .command('ask')
  .description('Route and execute a natural-language request')
  .argument('<message>', 'natural-language request')
  .option('--titan <mode>', 'override: force specific Titan mode')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--retries <count>', 'retry transient worker failures (0-3)', '0')
  .option('--autonomy <phase>', 'shadow, supervised, or autonomous (default)', 'autonomous')
  .option('--worker-budget-seconds <seconds>', 'total worker/retry wall-clock limit (default: 600)')
  .option('--verify', 'run target project build, test, and lint scripts after execution')
  .option('--verify-command <command>', 'add a custom target verification command (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--verify-file <path>', 'require a workdir-relative file after execution (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--verify-host', 'run target verification on the host; use only for trusted workdirs')
  .option('--dry-run', 'skip Titan execution and only run requested verification')
  .option('--json', 'output as JSON')
  .option('--grant-tool <tool>', 'narrow this run to a Python tool (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--grant-write-path <dir>', 'existing relative directory this run may write (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--grant-reason <text>', 'operator reason for the temporary grant')
  .option('--grant-ttl-seconds <seconds>', 'grant lifetime, maximum 600 (default: 300)')
  .action(async (message: string, opts: { titan?: string; verify?: boolean; verifyCommand?: string[]; verifyFile?: string[]; verifyHost?: boolean; dryRun?: boolean; workdir?: string; json?: boolean; retries?: string; workerBudgetSeconds?: string; autonomy?: string } & GrantCliOptions) => {
    if (opts.titan) {
      try {
        getTitan(opts.titan)
      } catch (error) {
        if (reportUnknownTitan(error)) return
        throw error
      }
    }
    const workdir = resolveWorkdir(opts.workdir)
    const { config, runner, dispose } = await createWorkflowRunner(workdir, { quiet: opts.json })
    const cancellation = createCancellation()
    const result = await runner.run(message, {
      rootDir: config.rootDir,
      workdir,
      titanOverride: opts.titan,
      verifyTarget: opts.verify,
      verifyCommands: opts.verifyCommand,
      verifyFiles: opts.verifyFile,
      verifyHost: opts.verifyHost,
      dryRun: opts.dryRun,
      autonomyPhase: autonomyFromCli(opts.autonomy),
      taskGrant: taskGrantFromCli(opts),
      signal: cancellation.signal,
      maxAttempts: attemptsFromRetries(opts.retries),
      maxWorkerSeconds: workerBudgetFromCli(opts.workerBudgetSeconds),
    })
    cancellation.dispose()
    dispose()

    if (opts.json) {
      console.log(JSON.stringify(result, null, 2))
    } else {
      console.log(`  Classification: ${result.mode} (${result.metadata.reason ?? 'routed'})`)
      if (workflowSucceeded(result)) {
        console.log(`\n${result.output}`)
      } else {
        // Failures, including worker stderr summaries, belong on stderr (D-4).
        console.error(`\n${result.output}`)
        console.error('\nVerification failures:')
        for (const check of result.verification.checks.filter(c => !c.passed)) {
          console.error(`  ✗ ${check.name}: ${check.detail}`)
        }
      }
    }

    process.exit(workflowSucceeded(result) ? 0 : 1)
  })

const runsCmd = program
  .command('runs')
  .description('Inspect and manage durable workflow runs')

runsCmd
  .command('list')
  .description('List recorded workflow runs')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--json', 'output as JSON')
  .action(async (opts: { workdir?: string; json?: boolean }) => {
    const journal = new FileRunJournal(resolveWorkdir(opts.workdir))
    const records = await journal.list()
    if (opts.json) {
      console.log(JSON.stringify(records, null, 2))
      return
    }
    for (const record of records) {
      console.log(`${record.id}\t${record.status}\t${record.mode}\t${record.prompt.slice(0, 100)}`)
    }
  })

runsCmd
  .command('show')
  .description('Show one recorded workflow run')
  .argument('<id>', 'run identifier')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--json', 'output as JSON')
  .action(async (id: string, opts: { workdir?: string; json?: boolean }) => {
    const journal = new FileRunJournal(resolveWorkdir(opts.workdir))
    const record = await journal.get(id)
    if (!record) {
      console.error(`Run not found: ${id}`)
      process.exitCode = 1
      return
    }
    if (opts.json) {
      console.log(JSON.stringify(record, null, 2))
    } else {
      console.log(`${record.id}: ${record.status}`)
      console.log(`mode: ${record.mode}`)
      console.log(`prompt: ${record.prompt}`)
      console.log(`updated: ${record.updatedAt}`)
      const ruling = await new FileRulingRegister(resolveWorkdir(opts.workdir)).get(id)
      if (ruling) console.log(`ruling: ${ruling.verdict} (${ruling.reason})`)
      if (record.error) console.log(`error: ${record.error}`)
      if (record.output) console.log(`\n${record.output}`)
    }
  })

runsCmd
  .command('ruling')
  .description('Show the separate redacted decision record for a run')
  .argument('<id>', 'run identifier')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--json', 'output as JSON')
  .action(async (id: string, opts: { workdir?: string; json?: boolean }) => {
    const ruling = await new FileRulingRegister(resolveWorkdir(opts.workdir)).get(id)
    if (!ruling) {
      console.error(`Ruling not found: ${id}`)
      process.exitCode = 1
      return
    }
    if (opts.json) console.log(JSON.stringify(ruling, null, 2))
    else console.log(`${ruling.runId}: ${ruling.verdict} (${ruling.reason})`)
  })

runsCmd
  .command('audit-sample')
  .description('Sample run journals and rulings for missing or inconsistent evidence')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--rate <fraction>', 'sample fraction from 0 to 1 (default: 0.1)', '0.1')
  .option('--seed <seed>', 'reproduce a sample with this seed')
  .option('--json', 'output as JSON')
  .action(async (opts: { workdir?: string; rate: string; seed?: string; json?: boolean }) => {
    const report = await sampleRunEvidence(resolveWorkdir(opts.workdir), {
      rate: Number(opts.rate), seed: opts.seed,
    })
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      console.log(`Sampled ${report.sampled}/${report.scanned} runs (rate ${report.rate}, seed ${report.seed})`)
      for (const finding of report.findings) {
        console.log(`${finding.severity}: ${finding.runId}: ${finding.code}`)
      }
      console.log(report.status === 'not_run' ? 'NOT RUN: no records selected'
        : report.passed ? 'PASS: no sampled evidence errors' : 'FAIL: sampled evidence errors')
    }
    if (!report.passed) process.exitCode = report.status === 'not_run' ? 2 : 1
  })

runsCmd
  .command('monitor')
  .description('Sample evidence out of band and escalate review-required runs')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--rate <fraction>', 'random sample fraction (default: 0.1)', '0.1')
  .option('--seed <seed>', 'reproducible sample; omit for fresh sampling on each pass')
  .option('--watch', 'repeat in a separate long-running operator process')
  .option('--interval-seconds <seconds>', 'watch interval (default: 30)', '30')
  .option('--stale-after-seconds <seconds>', 'alert on running tasks this old (default: 900)', '900')
  .option('--json', 'print each pass as JSON')
  .action(async (opts: { workdir?: string; rate: string; seed?: string; watch?: boolean; intervalSeconds: string; staleAfterSeconds: string; json?: boolean }) => {
    const rate = Number(opts.rate)
    const interval = Number(opts.intervalSeconds)
    const staleAfterSeconds = Number(opts.staleAfterSeconds)
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) throw new Error('--rate must be between 0 and 1')
    if (!Number.isFinite(interval) || interval < 1 || interval > 3600) {
      throw new Error('--interval-seconds must be between 1 and 3600')
    }
    if (!Number.isFinite(staleAfterSeconds) || staleAfterSeconds < 60 || staleAfterSeconds > 86_400) {
      throw new Error('--stale-after-seconds must be between 60 and 86400')
    }
    const workdir = resolveWorkdir(opts.workdir)
    const controller = new AbortController()
    const stop = (): void => controller.abort()
    if (opts.watch) {
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    }
    try {
      do {
        const report = await monitorRunEvidence(workdir, { rate, seed: opts.seed, staleAfterSeconds })
        if (opts.json) console.log(JSON.stringify(report))
        else {
          console.log(`Monitor: ${report.status}; audited ${report.audit.audited}/${report.audit.sampled} sampled runs`)
          console.log(`Escalations: ${report.newAlerts.length} new, ${report.existingAlerts} existing (${report.alertDirectory})`)
        }
        process.exitCode = report.status === 'escalated' ? 1
          : !opts.watch && report.status === 'not_run' ? 2 : 0
        if (!opts.watch || controller.signal.aborted) break
        try {
          await wait(interval * 1000, undefined, { signal: controller.signal })
        } catch (error) {
          if (!controller.signal.aborted) throw error
        }
      } while (!controller.signal.aborted)
    } finally {
      if (opts.watch) {
        process.off('SIGINT', stop)
        process.off('SIGTERM', stop)
      }
    }
  })

const escalationsCmd = runsCmd
  .command('escalations')
  .description('List redacted alerts from the independent operator inbox')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--json', 'output as JSON')
  .action(async (opts: { workdir?: string; json?: boolean }) => {
    const alerts = await listEscalations(resolveWorkdir(opts.workdir))
    if (opts.json) console.log(JSON.stringify(alerts, null, 2))
    else for (const alert of alerts) {
      console.log(`${alert.runId}\t${alert.code}\t${alert.createdAt}\t${alert.acknowledgement ? `acknowledged ${alert.acknowledgement.acknowledgedAt}` : 'active'}`)
    }
  })

escalationsCmd
  .command('ack')
  .description('Acknowledge one alert while retaining its evidence')
  .argument('<run-id>', 'run identifier')
  .argument('<code>', 'alert code')
  .requiredOption('--reason <text>', 'operator review reason (1-500 characters)')
  .option('--workdir <dir>', 'working directory')
  .option('--json', 'output as JSON')
  .action(async (runId: string, code: string, opts: { reason: string; workdir?: string; json?: boolean }, command: Command) => {
    const parentOptions = command.parent?.opts() as { workdir?: string; json?: boolean } | undefined
    const workdir = opts.workdir ?? parentOptions?.workdir
    const alert = await acknowledgeEscalation(resolveWorkdir(workdir), runId, code, opts.reason)
    if (opts.json || parentOptions?.json) console.log(JSON.stringify(alert, null, 2))
    else console.log(`Acknowledged ${alert.runId}/${alert.code} at ${alert.acknowledgement?.acknowledgedAt}`)
  })

runsCmd
  .command('retry')
  .description('Replay a failed, interrupted, or review-required run')
  .argument('<id>', 'run identifier')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--retries <count>', 'retry transient worker failures (0-3)', '0')
  .option('--verify', 'run target project build, test, and lint scripts after execution')
  .option('--verify-command <command>', 'add a custom target verification command (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--verify-file <path>', 'require a workdir-relative file after execution (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--verify-host', 'run target verification on the host; trusted workdirs only')
  .option('--worker-budget-seconds <seconds>', 'total worker/retry wall-clock limit (default: 600)')
  .option('--json', 'output as JSON')
  .option('--grant-tool <tool>', 'reauthorize a Python tool (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--grant-write-path <dir>', 'reauthorize an existing relative write directory (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--grant-reason <text>', 'reason for this retry grant')
  .option('--grant-ttl-seconds <seconds>', 'grant lifetime, maximum 600 (default: 300)')
  .action(async (id: string, opts: { workdir?: string; retries?: string; json?: boolean; workerBudgetSeconds?: string; verify?: boolean; verifyCommand?: string[]; verifyFile?: string[]; verifyHost?: boolean } & GrantCliOptions) => {
    const workdir = resolveWorkdir(opts.workdir)
    const journal = new FileRunJournal(workdir)
    await journal.reconcileInterrupted()
    const record = (await journal.list()).find(candidate => candidate.id === id)
    if (!record) {
      console.error(`Run not found: ${id}`)
      process.exitCode = 1
      return
    }
    if (!['failed', 'interrupted', 'needs_review'].includes(record.status)) {
      console.error(`Run ${id} is ${record.status}; retry accepts only failed, interrupted, or review-required runs`)
      process.exitCode = 1
      return
    }
    const priorGrant = record.metadata?.taskGrant as TaskGrant | undefined
    if (priorGrant && !opts.grantTool?.length) {
      console.error('Retry needs a fresh task grant; prior grants never replay')
      process.exitCode = 1
      return
    }
    const { config, runner, dispose } = await createWorkflowRunner(workdir, { quiet: opts.json })
    const cancellation = createCancellation()
    const result = await runner.run(record.prompt, {
      rootDir: config.rootDir,
      workdir,
      titanOverride: record.mode,
      autonomyPhase: autonomyFromCli(typeof record.metadata?.autonomyPhase === 'string'
        ? record.metadata.autonomyPhase : undefined),
      taskGrant: taskGrantFromCli(opts),
      ...(priorGrant ? { retryGrantScope: priorGrant } : {}),
      verifyTarget: opts.verify,
      verifyCommands: opts.verifyCommand,
      verifyFiles: opts.verifyFile,
      verifyHost: opts.verifyHost,
      signal: cancellation.signal,
      maxAttempts: attemptsFromRetries(opts.retries),
      maxWorkerSeconds: workerBudgetFromCli(opts.workerBudgetSeconds),
    })
    cancellation.dispose()
    dispose()
    console.log(opts.json ? JSON.stringify(result, null, 2) : `${result.status}: ${result.output}`)
    process.exit(workflowSucceeded(result) ? 0 : 1)
  })

runsCmd
  .command('clean')
  .description('Delete terminal runs with a selected status')
  .option('--status <status>', 'status to remove: failed, interrupted, needs_review, completed')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--json', 'output as JSON')
  .action(async (opts: { status?: string; workdir?: string; json?: boolean }) => {
    if (!opts.status || !['failed', 'interrupted', 'needs_review', 'completed'].includes(opts.status)) {
      console.error('--status accepts failed, interrupted, needs_review, or completed')
      process.exitCode = 1
      return
    }
    const journal = new FileRunJournal(resolveWorkdir(opts.workdir))
    const matching = (await journal.list())
      .filter(record => record.status === opts.status)
      .map(record => record.id)
    const removed = await journal.removeMany(matching)
    if (opts.json) console.log(JSON.stringify({ removed }, null, 2))
    else console.log(`Removed ${removed.length} ${opts.status} run(s)`)
  })

const auditCmd = program
  .command('audit')
  .description('Inspect recorded audit events')

auditCmd
  .command('list')
  .description('List audit events and their correlation IDs')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--correlation <id>', 'show only events with this correlation ID')
  .option('--run <id>', 'show only events for this run ID')
  .option('--json', 'output as JSON')
  .action(async (opts: { workdir?: string; correlation?: string; run?: string; json?: boolean }) => {
    const trail = new AuditTrail(resolveWorkdir(opts.workdir))
    const verification = await trail.verify()
    if (!verification.valid) {
      console.error(`audit trail is broken at entry ${verification.breakIndex}: ${verification.breakReason}`)
      process.exitCode = 1
      return
    }
    const entries = (await trail.read()).filter(entry =>
      (opts.correlation === undefined || entry.correlationId === opts.correlation)
      && (opts.run === undefined || entry.subject === opts.run))
    if (opts.json) console.log(JSON.stringify(entries, null, 2))
    else for (const entry of entries) {
      console.log(`${entry.at}\t${entry.subject}\t${entry.action}\t${entry.operator}\t${entry.correlationId}`)
    }
  })

/**
 * `audit-verify` checks that the audit trail still verifies.
 *
 * The run journal records what a run is; the trail records what happened and
 * who caused it. This command is how an operator tells the difference between
 * a trail that is intact and a trail that somebody edited, reordered, or cut.
 * It also compares the trail with the checkpoint outside the workdir, which catches a
 * wholesale rewrite of the trail with a recomputed chain.
 */
program
  .command('audit-verify')
  .description('Verify the hash-chained audit trail')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--json', 'output as JSON')
  .action(async (opts: { workdir?: string; json?: boolean }) => {
    const workdir = resolveWorkdir(opts.workdir)
    const trail = new AuditTrail(workdir)
    const result = await trail.verify()
    const entries = await trail.read()
    const checkpoint = await new AuditCheckpoint(workdir).compare(entries)
    const anchor = S3AuditAnchor.fromEnv()
    let anchorResult: Awaited<ReturnType<S3AuditAnchor['compare']>> | undefined
    let anchorError: string | undefined
    if (anchor) {
      try {
        anchorResult = await anchor.compare(workdir, entries)
      } catch (error) {
        anchorError = error instanceof Error ? error.message : String(error)
      }
    }
    const checkpointMissing = checkpoint.status === 'missing' && result.entries > 0
    const checkpointDiverged = checkpoint.status === 'diverged'
    const checkpointIncomplete = checkpoint.status === 'match' && checkpoint.entries < result.entries
    const valid = result.valid
      && !checkpointMissing
      && !checkpointDiverged
      && !checkpointIncomplete
      && (!anchor || anchorResult?.status === 'match' || (anchorResult?.status === 'missing' && result.entries === 0))
    if (opts.json) {
      console.log(JSON.stringify({
        ...result,
        valid,
        checkpoint,
        ...(anchor ? { anchor: anchorResult ?? { status: 'unavailable', reason: anchorError } } : {}),
      }, null, 2))
    } else if (!result.valid) {
      console.error(`audit trail is broken at entry ${result.breakIndex}: ${result.breakReason}`)
    } else if (checkpointMissing) {
      console.error(
        `audit trail is unverifiable: the checkpoint is missing for ${result.entries} entries; ` +
        'truncation has no independent record to compare against',
      )
    } else if (checkpointDiverged) {
      console.error(`audit trail diverges from the checkpoint at entry ${checkpoint.index}: ${checkpoint.reason}`)
    } else if (checkpointIncomplete) {
      console.error(
        `audit trail is unverifiable: the checkpoint holds ${checkpoint.entries} of ${result.entries} entries; ` +
        'the unanchored tail has no checkpoint copy',
      )
    } else {
      console.log(`audit trail verified: ${result.entries} entr${result.entries === 1 ? 'y' : 'ies'}`)
    }
    if (anchorResult?.status === 'diverged' || anchorResult?.status === 'incomplete'
      || (anchorResult?.status === 'missing' && result.entries > 0)) {
      console.error(`S3 audit anchor ${anchorResult.status}: ${anchorResult.reason ?? 'no anchored entries found'}`)
    }
    if (anchorError) console.error(`S3 audit anchor unavailable: ${anchorError}`)
    process.exitCode = valid ? 0 : 1
  })

/**
 * The `config` command doubles as the viewer and the persistence surface (D-9).
 *
 * Calling it bare keeps the original read-only output; the subcommands below
 * write a setting, which the surface lacked before this change.
 */
const configCmd = program
  .command('config')
  .description('View engine configuration')
  .option('--json', 'output as JSON')
  .action((opts: { json?: boolean }) => {
    const config = loadConfig()
    const venvs = { ...resolveVenvs(config.rootDir), ...config.pythonVenvs }

    if (opts.json) {
      console.log(JSON.stringify({
        rootDir: config.rootDir,
        pythonVenvs: Object.keys(venvs).sort(),
        configFile: configPath(config.rootDir),
      }, null, 2))
    } else {
      console.log(`  Root Dir:         ${config.rootDir}`)
      console.log(`  Python Titans:    ${Object.keys(venvs).sort().join(', ')}`)
      console.log(`  Config File:      ${configPath(config.rootDir)}`)
    }
  })

/**
 * Resolve the mission working directory to an absolute path.
 *
 * bin/mount-othrys cds into engine/ before launching the CLI, so it passes
 * the caller's original cwd via OTHRYS_INVOKED_FROM. The engine's rootDir
 * must stay at the absolute Othrys root. Overriding it with a relative workdir
 * produced `./<titan>/.venv/bin/python` paths that resolved inside engine/ and
 * failed to spawn (ENOENT).
 */
function resolveWorkdir(workdir?: string): string {
  const base = process.env.OTHRYS_INVOKED_FROM ?? process.cwd()
  return resolve(base, workdir ?? '.')
}

function reportUnknownTitan(error: unknown): boolean {
  if (!(error instanceof UnknownTitanError)) return false
  console.error(`Error: ${error.message}`)
  process.exitCode = 2
  return true
}

function buildAdapters(config: ReturnType<typeof loadConfig>, venvs: Record<string, string>): Map<string, TitanAdapter> {
  const adapters = new Map<string, TitanAdapter>()
  const openaiApiKey = config.apiKeys['openai']
    ?? config.apiKeys['OPENAI_API_KEY']
    ?? config.apiKeys['default']
    ?? process.env.OPENAI_API_KEY
    ?? ''
  const anthropicApiKey = config.apiKeys['anthropic']
    ?? config.apiKeys['ANTHROPIC_API_KEY']
    ?? config.apiKeys['default']
    ?? process.env.ANTHROPIC_API_KEY
    ?? ''
  const martllmApiKey = config.apiKeys['martllm']
    ?? config.apiKeys['MARTLLM_API_KEY']
    ?? process.env.MARTLLM_API_KEY
    ?? ''
  const persisted = readConfigFile(config.rootDir)
  const themisBackend = resolveThemisBackend(config)
  if ((config.provider === 'martllm' || themisBackend === 'martllm')
    && !/^[a-z0-9-]+\/[a-z0-9._-]+$/i.test(config.defaultModel)) {
    throw new Error('MartLLM requires an explicit vendor/model ID; set defaultModel or OTHRYS_MARTLLM_MODEL')
  }
  const pythonSettings = {
    provider: config.provider,
    model: resolveProviderModel(config.provider, config.defaultModel),
    ...(persisted.thinkingBudget === undefined ? {} : { thinkingBudget: persisted.thinkingBudget }),
    ...(config.provider === 'openai' || config.provider === 'martllm' || persisted.maxTokens !== undefined
      ? { maxTokens: persisted.maxTokens ?? config.maxTokens }
      : {}),
    timeoutSeconds: config.timeout,
  }

  for (const [, titan] of Object.entries(TITAN_REGISTRY)) {
    if (titan.adapterType === 'native' && titan.mode === TitanMode.THEMIS) {
      const codexOrAnthropic = themisBackend === 'codex' || themisBackend === 'anthropic'
      const themisModel = codexOrAnthropic
        ? persisted.themisModel
          ? (themisBackend === 'anthropic'
              ? resolveProviderModel('anthropic', persisted.themisModel)
              : persisted.themisModel)
          : undefined
        : themisBackend === 'martllm' ? config.defaultModel : titan.model
      adapters.set(titan.mode, new ThemisAdapter({
        apiKey: themisBackend === 'anthropic'
          ? anthropicApiKey
          : themisBackend === 'martllm'
            ? martllmApiKey
          : themisBackend === 'codex' || themisBackend === 'humanizer'
            ? ''
            : openaiApiKey,
        ...(themisModel ? { model: themisModel } : {}),
        timeoutMs: config.timeout * 1000,
        maxTokens: config.maxTokens,
        backend: themisBackend,
      }))
    } else if (titan.adapterType === 'python') {
      adapters.set(titan.mode, new PythonTitanAdapter(titan, config.rootDir, venvs, config.apiKeys, pythonSettings))
    }
  }

  return adapters
}

/**
 * The checkpoint for a workdir, when the operator left checkpoints on.
 *
 * The copy lives outside the target, so a rewrite of the target's trail cannot
 * change it.
 */
function checkpointFor(workdir: string): AuditCheckpoint | undefined {
  return checkpointsEnabled() ? new AuditCheckpoint(workdir) : undefined
}

async function createWorkflowRunner(
  workdir: string,
  options: { quiet?: boolean } = {},
): Promise<{
  config: ReturnType<typeof loadConfig>
  runner: WorkflowRunner
  dispose: () => void
}> {
  const config = process.env.OTHRYS_PROVIDER === 'martllm'
    ? loadConfig({
        provider: 'martllm',
        themisBackend: 'martllm',
        ...(process.env.OTHRYS_MARTLLM_MODEL ? { defaultModel: process.env.OTHRYS_MARTLLM_MODEL } : {}),
      })
    : loadConfig()
  assertInstallationAutonomyPolicy(config.rootDir)
  const venvs = { ...resolveVenvs(config.rootDir), ...config.pythonVenvs }
  const adapters = buildAdapters(config, venvs)
  const journal = new FileRunJournal(workdir)
  await journal.reconcileInterrupted()
  const auditTrail = new AuditTrail(workdir, checkpointFor(workdir), S3AuditAnchor.fromEnv())
  // Progress goes to stderr, so stdout stays the result and `--json` keeps a
  // parseable document. Without a subscriber the engine discarded every event.
  const progress = renderProgress({ quiet: options.quiet })
  return {
    config,
    runner: new WorkflowRunner(adapters, {
      rootDir: config.rootDir,
      workdir,
      journal,
      auditTrail,
      eventBus: progress.eventBus,
    }),
    dispose: progress.dispose,
  }
}

function attemptsFromRetries(retries?: string): number {
  const value = Number(retries ?? 0)
  return Number.isFinite(value) ? Math.max(1, Math.min(4, Math.floor(value) + 1)) : 1
}

function workerBudgetFromCli(value?: string): number | undefined {
  if (value === undefined) return undefined
  const seconds = Number(value)
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error('--worker-budget-seconds requires a positive number')
  }
  return seconds
}

interface GrantCliOptions {
  grantTool?: string[]
  grantWritePath?: string[]
  grantReason?: string
  grantTtlSeconds?: string
}

function taskGrantFromCli(options: GrantCliOptions): TaskGrant | undefined {
  const { grantTool, grantWritePath, grantReason, grantTtlSeconds } = options
  if (!grantTool && !grantWritePath && grantReason === undefined && grantTtlSeconds === undefined) return undefined
  if (!grantTool?.length || !grantReason?.trim()) {
    throw new Error('Task grant requires --grant-tool and --grant-reason')
  }
  if (grantTool.some(tool => !PYTHON_TOOLS.includes(tool as PythonTool))) {
    throw new Error(`Task grant tool must be one of: ${PYTHON_TOOLS.join(', ')}`)
  }
  const ttl = Number(grantTtlSeconds ?? '300')
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 600) {
    throw new Error('--grant-ttl-seconds must be greater than 0 and at most 600')
  }
  return {
    tools: grantTool as PythonTool[],
    writePaths: grantWritePath ?? [],
    reason: grantReason,
    expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
  }
}

function autonomyFromCli(value?: string): AutonomyPhase {
  if (value === undefined || value === 'autonomous') return 'autonomous'
  if (value === 'shadow' || value === 'supervised') return value
  throw new Error('--autonomy accepts shadow, supervised, or autonomous')
}

function createCancellation(): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  process.once('SIGINT', abort)
  process.once('SIGTERM', abort)
  return {
    signal: controller.signal,
    dispose: () => {
      process.removeListener('SIGINT', abort)
      process.removeListener('SIGTERM', abort)
    },
  }
}

/**
 * Settings subcommands (D-9).
 *
 * These attach to the `config` command declared above rather than declaring a
 * second one: commander rejects a duplicate name at startup, which the type
 * checker cannot catch. They make the surface real and make it inspectable. A
 * setting that nobody can read back did not reach the disk.
 */
configCmd
  .command('show')
  .description('print the effective configuration, with secrets redacted')
  .option('--json', 'output as JSON')
  .action((opts: { json?: boolean }) => {
    const config = loadConfig()
    const redacted = {
      ...config,
      themisBackend: resolveThemisBackend(config),
      apiKeys: Object.fromEntries(Object.keys(config.apiKeys).map(k => [k, '***'])),
      pythonVenvs: config.pythonVenvs,
    }
    if (opts.json) {
      console.log(JSON.stringify({ ...redacted, configFile: configPath(config.rootDir) }, null, 2))
    } else {
      console.log(`config file: ${configPath(config.rootDir)}`)
      console.log(`provider: ${redacted.provider}`)
      console.log(`themisBackend: ${redacted.themisBackend}`)
      console.log(`themisModel: ${config.themisModel ?? '(backend default)'}`)
      console.log(`defaultModel: ${redacted.defaultModel}`)
      console.log(`thinkingBudget: ${redacted.thinkingBudget}`)
      console.log(`maxTokens: ${redacted.maxTokens}`)
      console.log(`timeout: ${redacted.timeout}`)
      console.log(`apiKeys: ${Object.keys(config.apiKeys).length} configured`)
      console.log(`pythonVenvs: ${Object.keys(config.pythonVenvs).length} overridden`)
    }
  })

const SETTABLE = {
  provider: 'string',
  themisBackend: 'string',
  themisModel: 'string',
  defaultModel: 'string',
  thinkingBudget: 'number',
  maxTokens: 'number',
  timeout: 'number',
} as const

configCmd
  .command('set')
  .description('persist a setting')
  .argument('<key>', `one of: ${Object.keys(SETTABLE).join(', ')}`)
  .argument('<value>', 'the new value')
  .action((key: string, value: string) => {
    if (!(key in SETTABLE)) {
      console.error(`Unknown setting '${key}'. Expected one of: ${Object.keys(SETTABLE).join(', ')}`)
      process.exitCode = 1
      return
    }
    if (key === 'provider' && value !== 'anthropic' && value !== 'openai' && value !== 'humanizer' && value !== 'martllm') {
      console.error(`'provider' expects anthropic, openai, humanizer, or martllm, got '${value}'`)
      process.exitCode = 1
      return
    }
    if (
      key === 'themisBackend'
      && value !== 'anthropic'
      && value !== 'openai'
      && value !== 'humanizer'
      && value !== 'martllm'
      && value !== 'codex'
    ) {
      console.error(`'themisBackend' expects anthropic, openai, humanizer, martllm, or codex, got '${value}'`)
      process.exitCode = 1
      return
    }
    const expected = SETTABLE[key as keyof typeof SETTABLE]
    let parsed: string | number = value
    if (expected === 'number') {
      parsed = Number(value)
      if (!Number.isFinite(parsed) || parsed <= 0) {
        console.error(`'${key}' expects a positive number, got '${value}'`)
        process.exitCode = 1
        return
      }
    }
    const config = loadConfig()
    const file = writeConfigFile(config.rootDir, { [key]: parsed })
    console.log(`Saved ${key} to ${file}`)
  })

configCmd
  .command('path')
  .description('print the path of the settings file')
  .action(() => {
    console.log(configPath(loadConfig().rootDir))
  })

void program.parseAsync().catch((error: unknown) => {
  if (error instanceof Error) {
    console.error(`Error: ${error.message}`)
  } else {
    console.error('Error: unexpected command failure')
  }
  process.exitCode = 1
})
