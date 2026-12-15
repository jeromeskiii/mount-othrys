import { spawn } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { TitanConfig, TitanMode, ALLOWED_TOOLS_ENV_VAR, WRITABLE_PATHS_ENV_VAR } from '../modes/types.js'
import { TitanInput, TitanOutput } from './types.js'
import { CONTEXT_ENV_VAR, serializeEngineContext } from './engineContext.js'
import type { TitanRuntimeSettings } from './engineContext.js'
import { resolveAllowedTools } from '../workflow/tool-guard.js'
import { resolveWorkerNetworkPolicy } from './workerNetwork.js'
import { validateTaskGrant } from '../workflow/TaskGrant.js'

export interface PythonBridgeOptions {
  pythonBinary: string
  module: string
  subcommand: string
  args?: string[]
  workdir?: string
  jsonOutput?: boolean
  env?: Record<string, string>
}

/** The Python Titans that can import each other, in dependency order. */
export const SIBLING_TITAN_DIRS = ['atlas', 'coeus', 'iapetus', 'talos', 'kronos'] as const
const SHARED_SOURCE_DIR = resolve(import.meta.dirname, '../../../othrys/src')
const TOOL_EVENT_STREAM_ENV = 'OTHRYS_EVENT_STREAM'
const TOOL_EVENT_PREFIX = '\x1eOTHRYS_TOOL_EVENT:'

/**
 * One run-scoped temp directory, relative to the workdir.
 *
 * A worker inherits the host TMPDIR unless the engine names its own, which lets
 * one run's scratch files land outside every sandbox grant or collide with a
 * concurrent run. The correlation id makes the directory attributable; the helper
 * replaces every other character, so a correlation id cannot name a path.
 */
export function workerTempRelativePath(correlationId?: string): string {
  const label = (correlationId ?? `pid_${process.pid}`).replace(/[^a-zA-Z0-9._-]/g, '_')
  return join('.sisyphus', 'tmp', `run_${label}`)
}

/** Absolute per-run temp directory inside the workdir. */
export function workerTempDirectory(workdir: string, correlationId?: string): string {
  return resolve(workdir, workerTempRelativePath(correlationId))
}

/** The write roots a worker receives: its declared or granted roots plus its temp root. */
export function workerWriteRoots(titan: TitanConfig, input: TitanInput, tempRoot?: string): string[] {
  const declared = input.taskGrant?.writePaths ?? titan.writablePaths
  return [...new Set([...declared, ...(tempRoot ? [tempRoot] : [])])]
}

const INHERITED_WORKER_ENV = [
  'PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TZ', 'VIRTUAL_ENV',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'OTHRYS_PROVIDER', 'OTHRYS_HUMANIZER_URL', 'OTHRYS_HUMANIZER_MODEL', 'OPENAI_MODEL',
  'ANTHROPIC_BASE_URL',
  'TALOS_SESSION',
  'OTHRYS_MAX_CPU_SEC', 'OTHRYS_MAX_FILE_BYTES', 'OTHRYS_MAX_ADDRESS_SPACE_BYTES', 'OTHRYS_MAX_PROCESSES',
] as const

function resolveVenvPath(titan: TitanConfig, rootDir: string, venvs: Record<string, string>): string {
  if (titan.pythonBinary) {
    return titan.pythonBinary
  }
  const workerName = titan.pythonModule ?? titan.mode
  const venvPath = venvs[workerName]
  if (venvPath) {
    return venvPath
  }
  const titanDir = titan.pythonModule ?? titan.name.toLowerCase()
  return `${rootDir}/${titanDir}/.venv/bin/python`
}

/** A resolved command line for one Titan worker invocation. */
export interface TitanInvocation {
  pythonBin: string
  args: string[]
  env: NodeJS.ProcessEnv
  cwd: string
}

/**
 * Resolve everything needed to run a Titan worker.
 *
 * Kept separate from the spawn so a test can assert the argument and
 * environment contract without launching a process (MF-1 regression coverage).
 *
 * Global flags precede the subcommand: every Titan CLI defines `--json` on its
 * main argparse parser, and subparsers reject options they do not know. The cwd
 * is already `input.workdir` (the Python CLIs default `--root`/`--workdir` to
 * cwd), so the invocation needs no `--workdir` flag. Coeus does not even
 * define one.
 * Routing context travels in `OTHRYS_CONTEXT` instead of argv, because no Titan
 * CLI accepts `--system-prompt` and long prompts do not belong in the process
 * table.
 */
export function buildTitanInvocation(
  titan: TitanConfig,
  input: TitanInput,
  rootDir: string,
  venvs: Record<string, string>,
  apiKeys: Record<string, string>,
  runtimeSettings: TitanRuntimeSettings = {},
): TitanInvocation {
  const pythonBin = resolveVenvPath(titan, rootDir, venvs)
  const args: string[] = ['-m', titan.pythonModule ?? titan.mode, '--json']

  args.push(titan.defaultSubcommand)

  // Subcommand-specific argument adjustments for non-interactive engine execution:
  if (titan.mode === TitanMode.COEUS && titan.defaultSubcommand === 'interview') {
    args.push('--force', '--no-ask')
  }

  if (input.prompt) {
    args.push(input.prompt)
  }

  // Workers inherit only runtime settings they need, not arbitrary host secrets.
  const env: NodeJS.ProcessEnv = {}
  for (const name of INHERITED_WORKER_ENV) {
    if (process.env[name] !== undefined) env[name] = process.env[name]
  }
  const provider = runtimeSettings.provider
  if (provider) {
    env.OTHRYS_PROVIDER = provider
    // A local llama-server needs no credential. Only the hosted providers do,
    // and each looks for its own variable.
    if (provider === 'anthropic') {
      const providerKey = apiKeys['anthropic'] ?? apiKeys['ANTHROPIC_API_KEY'] ?? apiKeys['default'] ?? process.env.ANTHROPIC_API_KEY
      if (providerKey) {
        env.ANTHROPIC_API_KEY = providerKey
      }
    } else if (provider === 'openai') {
      const providerKey = apiKeys['openai'] ?? apiKeys['OPENAI_API_KEY'] ?? apiKeys['default'] ?? process.env.OPENAI_API_KEY
      if (providerKey) {
        env.OPENAI_API_KEY = providerKey
      }
    } else if (provider === 'martllm') {
      const providerKey = apiKeys['martllm'] ?? apiKeys['MARTLLM_API_KEY'] ?? process.env.MARTLLM_API_KEY
      if (providerKey) env.MARTLLM_API_KEY = providerKey
    }
  } else {
    // Direct adapter callers retain the Python provider default without
    // inheriting credentials for every configured provider.
    const selectedProvider = process.env.OTHRYS_PROVIDER ?? 'anthropic'
    const providerKey = selectedProvider === 'openai'
      ? apiKeys['openai'] ?? apiKeys['OPENAI_API_KEY'] ?? apiKeys['default'] ?? process.env.OPENAI_API_KEY
      : selectedProvider === 'anthropic'
        ? apiKeys['anthropic'] ?? apiKeys['ANTHROPIC_API_KEY'] ?? apiKeys['default'] ?? process.env.ANTHROPIC_API_KEY
        : undefined
    if (providerKey && selectedProvider === 'openai') env.OPENAI_API_KEY = providerKey
    if (providerKey && selectedProvider === 'anthropic') env.ANTHROPIC_API_KEY = providerKey
    if (selectedProvider === 'martllm') {
      const martllmKey = apiKeys['martllm'] ?? apiKeys['MARTLLM_API_KEY'] ?? process.env.MARTLLM_API_KEY
      if (martllmKey) env.MARTLLM_API_KEY = martllmKey
    }
  }

  const titanDir = titan.pythonModule ?? titan.name.toLowerCase()
  const titanSrc = `${rootDir}/${titanDir}/src`
  const othrysSrc = `${rootDir}/othrys/src`
  // Sibling Titans import each other (iapetus -> atlas, talos -> atlas and
  // iapetus, kronos -> all of them). Listing every package's src directory
  // means those imports resolve from the checkout itself, so the worker does
  // not depend on where an editable install happens to point.
  const siblingSrc = SIBLING_TITAN_DIRS
    .map((dir) => `${rootDir}/${dir}/src`)
    .filter((path) => path !== titanSrc)
  env.PYTHONPATH = [titanSrc, SHARED_SOURCE_DIR, othrysSrc, ...siblingSrc].join(':')
  env.PYTHONDONTWRITEBYTECODE = '1'

  // MF-1: hand the routed mode identity to the worker. `othrys.llm.BaseLLM`
  // reads this and prepends the engine directive to the Titan's own prompt.
  env[CONTEXT_ENV_VAR] = serializeEngineContext(titan, input, runtimeSettings)

  // Kronos persists campaign state. Engine-launched workers may only write
  // inside the mission workdir, so keep this state within the sandbox scope.
  // Direct Kronos invocations retain their historical home-directory default.
  if (titan.mode === TitanMode.KRONOS && input.workdir) {
    env.OTHRYS_STATE_DIR = `${input.workdir}/.sisyphus`
  }
  if (titan.pythonModule === 'talos' && input.workdir) {
    env.TALOS_STATE_DIR = `${input.workdir}/.sisyphus/talos-sessions`
  }

  // D-3: pin the worker's tool allowlist. Taken from the registry, never from
  // the request, and always present. The worker treats its absence as
  // "unrestricted", so an omitted variable would re-open the hole without a word.
  env[ALLOWED_TOOLS_ENV_VAR] = (input.taskGrant?.tools ?? resolveAllowedTools(titan.mode)).join(',')
  env[WRITABLE_PATHS_ENV_VAR] = workerWriteRoots(titan, input).join(',')
  if (input.onToolEvent) env[TOOL_EVENT_STREAM_ENV] = '1'
  if (input.correlationId) {
    env.OTHRYS_CORRELATION_ID = input.correlationId
  }
  // Keep scratch files inside the workdir and inside one sandbox grant.
  if (input.workdir) env.TMPDIR = workerTempDirectory(input.workdir, input.correlationId)

  return { pythonBin, args, env, cwd: input.workdir ?? rootDir }
}

export async function spawnPythonTitan(
  titan: TitanConfig,
  input: TitanInput,
  rootDir: string,
  venvs: Record<string, string>,
  apiKeys: Record<string, string>,
  runtimeSettings: TitanRuntimeSettings = {},
): Promise<TitanOutput> {
  if (input.taskGrant) {
    if (!input.workdir) throw new Error('Task grant requires an explicit workdir')
    input = { ...input, taskGrant: await validateTaskGrant(input.taskGrant, titan, input.workdir) }
  }
  const { pythonBin, args, env, cwd } = buildTitanInvocation(
    titan,
    input,
    rootDir,
    venvs,
    apiKeys,
    runtimeSettings,
  )
  const timeoutMs = Math.max(1, Math.min(
    Math.floor((runtimeSettings.timeoutSeconds ?? 600) * 1000),
    input.taskGrant ? Date.parse(input.taskGrant.expiresAt) - Date.now() : Infinity,
  ))
  const sandboxPython = process.env.OTHRYS_PYTHON ?? 'python3'
  const workerNetwork = resolveWorkerNetworkPolicy()
  const sandboxArgs = [
    '-m', 'othrys.sandbox_runner',
    '--workdir', cwd,
    '--timeout', String(Math.max(1, Math.ceil(timeoutMs / 1000))),
    '--restrict-write-paths',
  ]
  if (workerNetwork === 'allow') {
    // The provider request needs egress. Without this flag the sandbox keeps
    // the worker off the network.
    sandboxArgs.push('--allow-network')
  }
  const tempRoot = input.workdir ? workerTempRelativePath(input.correlationId) : undefined
  if (input.workdir) {
    await mkdir(workerTempDirectory(input.workdir, input.correlationId), { recursive: true, mode: 0o700 })
  }
  for (const path of workerWriteRoots(titan, input, tempRoot)) sandboxArgs.push('--write-path', path)
  for (const name of Object.keys(env)) sandboxArgs.push('--pass-env', name)
  sandboxArgs.push('--', pythonBin, ...args)
  const sandboxEnv = {
    ...env,
    PYTHONPATH: [SHARED_SOURCE_DIR, env.PYTHONPATH].filter(Boolean).join(':'),
  }

  return new Promise((resolveResult) => {
    let stdout = ''
    let stderr = ''
    let stderrLineBuffer = ''
    let timedOut = false
    let cancelled = false
    let settled = false

    const proc = spawn(sandboxPython, sandboxArgs, {
      cwd,
      env: sandboxEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })

    const timeoutHandle = setTimeout(() => {
      timedOut = true
      killProcessTree(proc.pid, proc)
    }, input.taskGrant ? timeoutMs : timeoutMs + 5_000)

    const abort = (): void => {
      cancelled = true
      killProcessTree(proc.pid, proc)
    }

    const finish = (result: TitanOutput): void => {
      if (settled) return
      settled = true
      clearTimeout(timeoutHandle)
      input.signal?.removeEventListener('abort', abort)
      const settle = (): void => {
        // The network posture belongs in the run record, so a reader can tell
        // whether the worker had egress.
        resolveResult({ ...result, metadata: { ...result.metadata, workerNetwork } })
      }
      // Scratch space belongs to one run. Remove it once the worker settles,
      // so a later run cannot read this run's temp files by guessing the path.
      if (tempRoot && input.workdir) {
        void rm(workerTempDirectory(input.workdir, input.correlationId), { recursive: true, force: true })
          .catch(() => {})
          .finally(settle)
      } else {
        settle()
      }
    }

    if (input.signal?.aborted) {
      abort()
    } else {
      input.signal?.addEventListener('abort', abort, { once: true })
    }

    proc.stdout?.on('data', (chunk) => {
      stdout += chunk.toString()
    })

    proc.stderr?.on('data', (chunk) => {
      const lines = (stderrLineBuffer + chunk.toString()).split('\n')
      stderrLineBuffer = lines.pop() ?? ''
      for (const line of lines) captureStderrLine(line)
    })

    proc.on('error', (err) => {
      finish({
        output: err.message,
        metadata: { mode: titan.mode, error: err.name },
        passed: false,
        checks: [{ name: 'spawn', passed: false, detail: err.message }],
      })
    })

    proc.on('exit', () => {
      if (cancelled) {
        finish({
          output: 'Titan run cancelled',
          metadata: { mode: titan.mode, exitCode: -1, cancelled: true },
          passed: false,
          status: 'failed',
          checks: [{ name: 'cancelled', passed: false, detail: 'Titan run cancelled' }],
        })
      }
    })

    proc.on('close', (exitCode, signal) => {
      if (stderrLineBuffer) {
        captureStderrLine(stderrLineBuffer)
        stderrLineBuffer = ''
      }
      if (cancelled) {
        finish({
          output: 'Titan run cancelled',
          metadata: { mode: titan.mode, exitCode: -1, cancelled: true },
          passed: false,
          status: 'failed',
          checks: [{ name: 'cancelled', passed: false, detail: 'Titan run cancelled' }],
        })
        return
      }
      if (timedOut || exitCode === 124 || signal === 'SIGKILL') {
        finish({
          output: `Titan timed out after ${timeoutMs / 1000}s`,
          metadata: { mode: titan.mode, exitCode: -1, timedOut: true },
          passed: false,
          checks: [{ name: 'spawn', passed: false, detail: 'Process timed out' }],
        })
        return
      }

      if (exitCode !== 0 && exitCode !== null) {
        if (exitCode === 127) {
          finish({
            output: `Titan runtime or worker binary not found: ${sandboxPython} / ${pythonBin}`,
            metadata: { mode: titan.mode, exitCode: 127, binary: sandboxPython },
            passed: false,
            checks: [{ name: 'spawn', passed: false, detail: `Runtime or worker binary not found: ${sandboxPython} / ${pythonBin}` }],
          })
          return
        }

        // Talos exits 2 after a refused tool call, even if it later produces
        // text. Keep the policy failure, but expose a distinct non-success
        // outcome when the worker supplied a structured final answer.
        const review = exitCode === 2 ? policyRefusalWithResponse(stdout) : undefined
        if (review) {
          finish({
            output: review.response,
            metadata: { mode: titan.mode, exitCode, stderr: stderr.trim(), error: review.reason },
            passed: false,
            status: 'needs_review',
            checks: [{ name: 'policy', passed: false, status: 'failed', detail: review.reason }],
          })
          return
        }

        finish({
          output: stdout.trim() || `Titan failed (exit code ${exitCode})`,
          metadata: { mode: titan.mode, exitCode, stderr: stderr.trim() },
          passed: false,
          checks: [{ name: 'spawn', passed: false, detail: summarizeFailure(stderr, exitCode) }],
        })
        return
      }

      const output = stdout.trim()
      if (!output) {
        finish({
          output: stderr.trim() || 'No output from Titan',
          metadata: { mode: titan.mode, exitCode: 0, stderr: stderr.trim() },
          passed: false,
          status: 'failed',
          checks: [{ name: 'output', passed: false, detail: 'Titan exited without producing a result' }],
        })
        return
      }

      try {
        const parsed = JSON.parse(output) as Record<string, unknown>
        if (parsed && typeof parsed === 'object') {
          const parsedText = firstTextField(parsed, ['output', 'summary', 'message'])
          const intermediate = parsedIntermediate(parsed)
            ?? (parsedText ? parsedWorkflowStatus(parsedText) : parsedWorkflowStatus(output))
          if (intermediate) {
            finish({
              output: parsedText ?? output,
              metadata: typeof parsed.metadata === 'object' && parsed.metadata !== null
                ? parsed.metadata as Record<string, unknown>
                : { mode: titan.mode, exitCode: 0 },
              passed: false,
              status: 'intermediate',
              checks: [{ name: 'workflow', passed: false, detail: intermediateDetail(intermediate) }],
            })
            return
          }

          const failure = parsedFailure(parsed)
          if (failure) {
            const checks = Array.isArray(parsed.checks)
              ? parsed.checks as TitanOutput['checks']
              : [{ name: 'workflow' as const, passed: false, detail: failure }]
            const metadata: Record<string, unknown> = typeof parsed.metadata === 'object' && parsed.metadata !== null
              ? { ...(parsed.metadata as Record<string, unknown>), error: failure }
              : { mode: titan.mode, exitCode: 0, error: failure }
            finish({
              output: parsedText ?? output,
              metadata,
              passed: false,
              status: 'failed',
              checks,
            })
            return
          }

          if ('output' in parsed) {
            finish({
              output: typeof parsed.output === 'string' ? parsed.output : String(output),
              metadata: (parsed.metadata as Record<string, unknown> | undefined) ?? { mode: titan.mode },
              passed: parsed.passed !== false,
              status: parsed.status === 'completed' || parsed.status === 'intermediate'
                || parsed.status === 'needs_review' || parsed.status === 'failed'
                ? parsed.status as 'completed' | 'intermediate' | 'needs_review' | 'failed'
                : (parsed.passed === false ? 'failed' : 'completed'),
              checks: Array.isArray(parsed.checks) ? parsed.checks as TitanOutput['checks'] : [],
            })
            return
          }
        }
      } catch {
        // Not JSON, so return the raw output
      }

      const intermediate = parsedWorkflowStatus(output)
      if (intermediate) {
        finish({
          output,
          metadata: { mode: titan.mode, exitCode: 0 },
          passed: false,
          status: intermediate.status,
          checks: [{ name: 'workflow', passed: false, detail: intermediateDetail(intermediate) }],
        })
        return
      }

      finish({
        output,
        metadata: { mode: titan.mode, exitCode: 0 },
        passed: true,
        status: 'completed',
        checks: [],
      })
    })

    function captureStderrLine(line: string): void {
      if (line.startsWith(TOOL_EVENT_PREFIX) && input.onToolEvent) {
        try {
          const event = JSON.parse(line.slice(TOOL_EVENT_PREFIX.length)) as Record<string, unknown>
          if (event.type === 'tool:start' && typeof event.tool === 'string') {
            input.onToolEvent({ type: 'tool:start', tool: event.tool, input: event.input })
            return
          }
          if (event.type === 'tool:complete'
            && typeof event.tool === 'string'
            && typeof event.success === 'boolean'
            && typeof event.output === 'string') {
            input.onToolEvent({
              type: 'tool:complete',
              tool: event.tool,
              success: event.success,
              output: event.output,
            })
            return
          }
        } catch {
          // A malformed or unhandled telemetry line remains ordinary stderr.
        }
      }
      stderr += `${line}\n`
    }
  })
}

function policyRefusalWithResponse(stdout: string): { reason: string; response: string } | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout.trim())
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const worker = parsed as Record<string, unknown>
    if (worker.status !== 'failed' || worker.passed !== false) return undefined
    const reason = worker.error
    const response = firstTextField(worker, ['summary', 'output', 'message'])
    if (typeof reason !== 'string' || !reason.startsWith('Refused:') || !response) return undefined
    return { reason, response }
  } catch {
    return undefined
  }
}

function killProcessTree(pid: number | undefined, proc: ReturnType<typeof spawn>): void {
  if (process.platform !== 'win32' && pid !== undefined) {
    try {
      process.kill(-pid, 'SIGKILL')
      return
    } catch {
      // Fall through to the direct child when the process group already exited.
    }
  }
  proc.kill('SIGKILL')
}

/**
 * One diagnostic line for a failed worker (D-4).
 *
 * A Python worker's stderr is often a full traceback, and the engine used to
 * forward it verbatim as the run's `output`, which puts raw tracebacks on the
 * CLI's stdout. The full text stays in `metadata.stderr`; this surfaces only
 * its last meaningful line (the exit code when stderr is empty).
 */
export function summarizeFailure(stderr: string, exitCode: number): string {
  const lines = stderr
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
  const last = lines[lines.length - 1]
  if (!last) return `Exit code ${exitCode}`
  return last.length > 300 ? `${last.slice(0, 297)}...` : last
}

/**
 * The state of a worker that stopped part-way through a multi-step workflow.
 *
 * A planner such as Coeus answers with an interview draft rather than a
 * finished result. The run is not a success, but it is not a failure either:
 * it is a continuation point, so the draft location has to reach the operator.
 */
interface IntermediateWorkflow {
  status: 'intermediate'
  draft?: string
  continuation?: string
}

function firstTextField(parsed: Record<string, unknown>, fields: string[]): string | undefined {
  for (const field of fields) {
    const value = parsed[field]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

function parsedWorkflowStatus(output: string): IntermediateWorkflow | undefined {
  try {
    const parsed = JSON.parse(output) as { phase?: string; draft?: string }
    if (parsed.phase !== 'inquiry' || typeof parsed.draft !== 'string') return undefined
    return {
      status: 'intermediate',
      draft: parsed.draft,
      continuation: `./bin/mount-othrys coeus continue ${parsed.draft}`,
    }
  } catch {
    return undefined
  }
}

function parsedIntermediate(parsed: Record<string, unknown>): IntermediateWorkflow | undefined {
  if (parsed.status !== 'intermediate' && parsed.phase !== 'design' && parsed.phase !== 'inquiry') {
    return undefined
  }
  return {
    status: 'intermediate',
    ...(typeof parsed.continuation === 'string' && parsed.continuation.trim()
      ? { continuation: parsed.continuation }
      : {}),
  }
}

function parsedFailure(parsed: Record<string, unknown>): string | undefined {
  if (parsed.status !== 'failed' && parsed.passed !== false) return undefined
  const detail = firstTextField(parsed, ['error', 'message', 'summary'])
  return detail ?? 'Titan reported failure'
}

/**
 * A run can stop short, and the operator needs to know what to do next.
 *
 * Without the continuation path the operator has "an intermediate workflow
 * state" and no way to proceed.
 */
function intermediateDetail(intermediate: IntermediateWorkflow): string {
  const base = 'Titan returned an intermediate workflow state'
  return intermediate.continuation ? `${base}. Continue it with: ${intermediate.continuation}` : base
}
