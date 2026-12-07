#!/usr/bin/env node

import { resolve } from 'node:path'
import { Command } from 'commander'
import { TITAN_REGISTRY, UnknownTitanError, getTitan, listTitans } from './modes/registry.js'
import { TitanMode } from './modes/types.js'
import { route } from './router.js'
import { WorkflowRunner, workflowSucceeded } from './workflow/runner.js'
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
import { AuditTrail } from './storage/AuditTrail.js'
import { AuditCheckpoint, checkpointsEnabled } from './storage/AuditCheckpoint.js'
import { S3AuditAnchor } from './storage/S3AuditAnchor.js'

const program = new Command()

program
  .name('mount-othrys')
  .description('Mount Othrys: Unified Titan Intelligence')
  .version('0.1.0')

program
  .command('route')
  .description('Classify and route a request to the appropriate Titan')
  .argument('<message>', 'natural-language request')
  .option('--json', 'output as JSON')
  .option('--execute', 'also execute the routed command')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--retries <count>', 'retry transient worker failures (0-3)', '0')
  .option('--verify', 'run target project build, test, and lint scripts after execution')
  .option('--verify-command <command>', 'add a custom target verification command (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--verify-host', 'run target verification on the host; use only for trusted workdirs')
  .option('--dry-run', 'skip Titan execution and only run requested verification')
  .action(async (message: string, opts: { json?: boolean; execute?: boolean; verify?: boolean; verifyCommand?: string[]; verifyHost?: boolean; dryRun?: boolean; workdir?: string; retries?: string }) => {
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
        verifyHost: opts.verifyHost,
        dryRun: opts.dryRun,
        signal: cancellation.signal,
        maxAttempts: attemptsFromRetries(opts.retries),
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
  .option('--verify', 'run target project build, test, and lint scripts after execution')
  .option('--verify-command <command>', 'add a custom target verification command (repeatable)', (val: string, prev: string[] = []) => [...prev, val])
  .option('--verify-host', 'run target verification on the host; use only for trusted workdirs')
  .option('--dry-run', 'skip Titan execution and only run requested verification')
  .option('--json', 'output as JSON')
  .action(async (message: string, opts: { titan?: string; verify?: boolean; verifyCommand?: string[]; verifyHost?: boolean; dryRun?: boolean; workdir?: string; json?: boolean; retries?: string }) => {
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
      verifyHost: opts.verifyHost,
      dryRun: opts.dryRun,
      signal: cancellation.signal,
      maxAttempts: attemptsFromRetries(opts.retries),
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
    const record = (await journal.list()).find(candidate => candidate.id === id)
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
      if (record.error) console.log(`error: ${record.error}`)
      if (record.output) console.log(`\n${record.output}`)
    }
  })

runsCmd
  .command('retry')
  .description('Replay a failed or interrupted run')
  .argument('<id>', 'run identifier')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--retries <count>', 'retry transient worker failures (0-3)', '0')
  .option('--json', 'output as JSON')
  .action(async (id: string, opts: { workdir?: string; retries?: string; json?: boolean }) => {
    const workdir = resolveWorkdir(opts.workdir)
    const journal = new FileRunJournal(workdir)
    await journal.reconcileInterrupted()
    const record = (await journal.list()).find(candidate => candidate.id === id)
    if (!record) {
      console.error(`Run not found: ${id}`)
      process.exitCode = 1
      return
    }
    if (record.status === 'running' || record.status === 'completed') {
      console.error(`Run ${id} is ${record.status}; retry accepts only failed or interrupted runs`)
      process.exitCode = 1
      return
    }
    const { config, runner, dispose } = await createWorkflowRunner(workdir, { quiet: opts.json })
    const cancellation = createCancellation()
    const result = await runner.run(record.prompt, {
      rootDir: config.rootDir,
      workdir,
      titanOverride: record.mode,
      signal: cancellation.signal,
      maxAttempts: attemptsFromRetries(opts.retries),
    })
    cancellation.dispose()
    dispose()
    console.log(opts.json ? JSON.stringify(result, null, 2) : `${result.status}: ${result.output}`)
    process.exit(workflowSucceeded(result) ? 0 : 1)
  })

runsCmd
  .command('clean')
  .description('Delete terminal runs with a selected status')
  .option('--status <status>', 'status to remove: failed, interrupted, completed')
  .option('--workdir <dir>', 'working directory', '.')
  .option('--json', 'output as JSON')
  .action(async (opts: { status?: string; workdir?: string; json?: boolean }) => {
    if (!opts.status || !['failed', 'interrupted', 'completed'].includes(opts.status)) {
      console.error('--status accepts failed, interrupted, or completed')
      process.exitCode = 1
      return
    }
    const journal = new FileRunJournal(resolveWorkdir(opts.workdir))
    const removed = []
    for (const record of await journal.list()) {
      if (record.status === opts.status && await journal.remove(record.id)) removed.push(record.id)
    }
    if (opts.json) console.log(JSON.stringify({ removed }, null, 2))
    else console.log(`Removed ${removed.length} ${opts.status} run(s)`)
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
  const persisted = readConfigFile(config.rootDir)
  const themisBackend = resolveThemisBackend(config)
  const pythonSettings = {
    provider: config.provider,
    model: resolveProviderModel(config.provider, config.defaultModel),
    ...(persisted.thinkingBudget === undefined ? {} : { thinkingBudget: persisted.thinkingBudget }),
    ...(config.provider === 'openai' || persisted.maxTokens !== undefined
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
        : titan.model
      adapters.set(titan.mode, new ThemisAdapter({
        apiKey: themisBackend === 'anthropic'
          ? anthropicApiKey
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
  const config = loadConfig()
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
    if (key === 'provider' && value !== 'anthropic' && value !== 'openai' && value !== 'humanizer') {
      console.error(`'provider' expects anthropic, openai, or humanizer, got '${value}'`)
      process.exitCode = 1
      return
    }
    if (
      key === 'themisBackend'
      && value !== 'anthropic'
      && value !== 'openai'
      && value !== 'humanizer'
      && value !== 'codex'
    ) {
      console.error(`'themisBackend' expects anthropic, openai, humanizer, or codex, got '${value}'`)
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
