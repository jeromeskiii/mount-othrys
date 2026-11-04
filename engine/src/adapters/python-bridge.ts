import { spawn } from 'node:child_process'
import { TitanConfig, TitanMode, ALLOWED_TOOLS_ENV_VAR, WRITABLE_PATHS_ENV_VAR } from '../modes/types.js'
import { TitanInput, TitanOutput } from './types.js'
import { CONTEXT_ENV_VAR, serializeEngineContext } from './engineContext.js'
import type { TitanRuntimeSettings } from './engineContext.js'
import { resolveAllowedTools } from '../workflow/tool-guard.js'

export interface PythonBridgeOptions {
  pythonBinary: string
  module: string
  subcommand: string
  args?: string[]
  workdir?: string
  jsonOutput?: boolean
  env?: Record<string, string>
}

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

/** A fully resolved command line for one Titan worker invocation. */
export interface TitanInvocation {
  pythonBin: string
  args: string[]
  env: NodeJS.ProcessEnv
  cwd: string
}

/**
 * Resolve everything needed to run a Titan worker.
 *
 * Kept separate from the spawn so the argument and environment contract can be
 * asserted without launching a process (MF-1 regression coverage).
 *
 * Global flags precede the subcommand: every Titan CLI defines `--json` on its
 * main argparse parser, and subparsers reject options they do not know. The cwd
 * is already `input.workdir` (the Python CLIs default `--root`/`--workdir` to
 * cwd), so no `--workdir` flag is needed — coeus does not even define one.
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

  // Forward API keys and environment cleanly
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...apiKeys,
  }
  // Ensure ANTHROPIC_API_KEY is available if set in engine or process
  if (apiKeys['anthropic'] || apiKeys['ANTHROPIC_API_KEY']) {
    env.ANTHROPIC_API_KEY = apiKeys['anthropic'] ?? apiKeys['ANTHROPIC_API_KEY']
  }
  const provider = runtimeSettings.provider
  if (provider) {
    env.OTHRYS_PROVIDER = provider
    const providerKey = provider === 'openai'
      ? (apiKeys['openai'] ?? apiKeys['OPENAI_API_KEY'] ?? apiKeys['default'] ?? process.env.OPENAI_API_KEY)
      : (apiKeys['anthropic'] ?? apiKeys['ANTHROPIC_API_KEY'] ?? apiKeys['default'] ?? process.env.ANTHROPIC_API_KEY)
    if (providerKey) {
      env[provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'] = providerKey
    }
  }

  const titanDir = titan.pythonModule ?? titan.name.toLowerCase()
  const titanSrc = `${rootDir}/${titanDir}/src`
  const othrysSrc = `${rootDir}/othrys/src`
  const existingPp = process.env.PYTHONPATH ? `:${process.env.PYTHONPATH}` : ''
  env.PYTHONPATH = `${titanSrc}:${othrysSrc}${existingPp}`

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
  // the request, and always present — the worker treats its absence as
  // "unrestricted", so an omitted variable would silently re-open the hole.
  env[ALLOWED_TOOLS_ENV_VAR] = resolveAllowedTools(titan.mode).join(',')
  env[WRITABLE_PATHS_ENV_VAR] = titan.writablePaths.join(',')
  if (input.correlationId) {
    env.OTHRYS_CORRELATION_ID = input.correlationId
  }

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
  const { pythonBin, args, env, cwd } = buildTitanInvocation(
    titan,
    input,
    rootDir,
    venvs,
    apiKeys,
    runtimeSettings,
  )

  return new Promise((resolveResult) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let cancelled = false
    let settled = false

    const proc = spawn(pythonBin, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const timeoutMs = Math.max(1, Math.floor((runtimeSettings.timeoutSeconds ?? 600) * 1000))
    const timeoutHandle = setTimeout(() => {
      timedOut = true
      proc.kill('SIGKILL')
    }, timeoutMs)

    const abort = (): void => {
      cancelled = true
      proc.kill('SIGKILL')
    }

    const finish = (result: TitanOutput): void => {
      if (settled) return
      settled = true
      clearTimeout(timeoutHandle)
      input.signal?.removeEventListener('abort', abort)
      resolveResult(result)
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
      stderr += chunk.toString()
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
          checks: [{ name: 'cancelled', passed: false, detail: 'Titan run was cancelled' }],
        })
      }
    })

    proc.on('close', (exitCode, signal) => {
      if (cancelled) {
        finish({
          output: 'Titan run cancelled',
          metadata: { mode: titan.mode, exitCode: -1, cancelled: true },
          passed: false,
          status: 'failed',
          checks: [{ name: 'cancelled', passed: false, detail: 'Titan run was cancelled' }],
        })
        return
      }
      if (timedOut || signal === 'SIGKILL') {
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
            output: `Titan binary not found: ${pythonBin}`,
            metadata: { mode: titan.mode, exitCode: 127, binary: pythonBin },
            passed: false,
            checks: [{ name: 'spawn', passed: false, detail: `Binary not found: ${pythonBin}` }],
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
          checks: [{ name: 'output', passed: false, detail: 'Titan exited successfully without producing a result' }],
        })
        return
      }

      try {
        const parsed = JSON.parse(output)
        if (parsed && typeof parsed === 'object' && 'output' in parsed) {
          const nestedOutput = typeof parsed.output === 'string' ? parsed.output : undefined
          const intermediate = nestedOutput ? parsedWorkflowStatus(nestedOutput) : undefined
          finish({
            output: parsed.output ?? String(output),
            metadata: parsed.metadata ?? { mode: titan.mode },
            passed: intermediate ? false : (parsed.passed ?? true),
            status: parsed.status ?? intermediate ?? (parsed.passed === false ? 'failed' : 'completed'),
            checks: intermediate
              ? [{ name: 'workflow', passed: false, detail: 'Titan returned an intermediate workflow state' }]
              : (parsed.checks ?? []),
          })
          return
        }
      } catch {
        // Not JSON — return raw output
      }

      if (typeof parsedWorkflowStatus(output) === 'string') {
        const status = parsedWorkflowStatus(output)
        finish({
          output,
          metadata: { mode: titan.mode, exitCode: 0 },
          passed: false,
          status,
          checks: [{ name: 'workflow', passed: false, detail: 'Titan returned an intermediate workflow state' }],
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
  })
}

/**
 * One diagnostic line for a failed worker (D-4).
 *
 * A Python worker's stderr is often a full traceback, and the engine used to
 * forward it verbatim as the run's `output` — putting raw tracebacks on the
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

function parsedWorkflowStatus(output: string): 'intermediate' | undefined {
  try {
    const parsed = JSON.parse(output) as { phase?: string; draft?: string }
    return parsed.phase === 'inquiry' && typeof parsed.draft === 'string' ? 'intermediate' : undefined
  } catch {
    return undefined
  }
}
