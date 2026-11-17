import { execFile } from 'node:child_process'
import { access, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  VerificationCheck,
  VerificationCommandProvenance,
  VerificationGitRevision,
  VerificationResult,
  VerificationStatus,
} from '../modes/types.js'
import { parseGuardedCommand } from './tool-guard.js'

const execFileAsync = promisify(execFile)
const DEFAULT_TIMEOUT_MS = 120_000

export interface VerifyOptions {
  workdir: string
  rootDir?: string
  commands?: Array<{ name: string; command: string; timeout?: number }>
  /** Run target commands in the current host environment when enabled by the caller. */
  sandbox?: boolean
  fileChecks?: Array<{ name: string; path: string; shouldExist: boolean }>
}

interface VerificationCommand {
  name: string
  argv: string[] | null
  requested?: string
  reason?: string
  timeout?: number
}

function makeCheck(name: string, status: VerificationStatus, detail: string): VerificationCheck {
  return { name, status, passed: status === 'passed', detail }
}

export function classifyVerificationFailure(
  argv: string[],
  error: { code?: string | number; stderr?: string; stdout?: string },
): VerificationStatus {
  if (error.code === 'ENOENT') return 'blocked'

  const detail = [error.stderr ?? '', error.stdout ?? ''].join('\n')
  if (/\bcommand not found\b/i.test(detail)
    || /\bnot found in PATH\b/i.test(detail)
    || /\b(?:bazel|bazelisk) not found\b/i.test(detail)
    || /\btried bazel, bazelisk\b/i.test(detail)) {
    return 'blocked'
  }

  void argv
  return 'failed'
}

export async function runVerifications(options: VerifyOptions): Promise<VerificationResult> {
  const checks: VerificationCheck[] = []
  const commands = options.commands
    ? options.commands.map(command => {
      const parsed = parseGuardedCommand(command.command)
      return {
        name: command.name,
        requested: command.command,
        argv: parsed.argv,
        reason: parsed.reason,
        timeout: command.timeout,
      }
    })
    : await defaultCommands(options.workdir)
  const workdir = await realpath(options.workdir).catch(() => resolve(options.workdir))
  const gitRevision = await captureGitRevision(workdir)
  const capturedAt = new Date().toISOString()

  for (const command of commands) {
    if (!command.argv) {
      checks.push(makeCheck(command.name, 'failed', command.reason ?? 'Refused: command is not permitted'))
      continue
    }

    try {
      const { stdout, stderr } = await runVerificationCommand(
        command.argv,
        options.workdir,
        command.timeout ?? DEFAULT_TIMEOUT_MS,
        options.rootDir,
        options.sandbox !== false,
      )
      checks.push(makeCheck(command.name, 'passed', (stdout || stderr || '').trim().slice(0, 500)))
    } catch (err: unknown) {
      const error = err as { stdout?: string; stderr?: string; code?: string | number }
      const status = classifyVerificationFailure(command.argv, error)
      const rawDetail = (error.stderr || error.stdout || `exit code ${error.code ?? 1}`).trim().slice(0, 500)
      const detail = status === 'blocked'
        ? `Blocked: required verification tooling is unavailable for ${command.argv[0]}. Install/configure the missing executable and rerun the canonical target check. ${rawDetail}`
        : rawDetail
      checks.push(makeCheck(command.name, status, detail))
    }
  }

  const fileChecks = options.fileChecks ?? []
  for (const fileCheck of fileChecks) {
    try {
      await access(fileCheck.path)
      checks.push(makeCheck(
        fileCheck.name,
        fileCheck.shouldExist ? 'passed' : 'failed',
        fileCheck.shouldExist ? 'File exists' : 'File exists (expected absent)',
      ))
    } catch {
      checks.push(makeCheck(
        fileCheck.name,
        fileCheck.shouldExist ? 'failed' : 'passed',
        fileCheck.shouldExist ? 'File missing' : 'File absent (as expected)',
      ))
    }
  }

  if (checks.length === 0) {
    checks.push(makeCheck(
      'verification',
      'failed',
      'No verification checks found; refusing to claim success without evidence',
    ))
  }

  const commandProvenance: VerificationCommandProvenance[] = commands.map(command => ({
    name: command.name,
    requested: command.requested ?? null,
    effective: command.argv,
    ...(command.reason ? { reason: command.reason } : {}),
  }))

  return {
    passed: checks.every(check => check.passed),
    checks,
    provenance: { workdir, gitRevision, capturedAt, commands: commandProvenance },
  }
}

async function captureGitRevision(workdir: string): Promise<VerificationGitRevision> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', workdir, 'rev-parse', '--verify', 'HEAD'], {
      timeout: 5_000,
      maxBuffer: 1024,
    })
    return { status: 'available', commit: stdout.trim() }
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error)
    return { status: 'unavailable', reason: detail.slice(0, 300) }
  }
}

async function runVerificationCommand(
  argv: string[],
  workdir: string,
  timeoutMs: number,
  rootDir = resolve(import.meta.dirname, '../../..'),
  sandboxed: boolean,
): Promise<{ stdout: string; stderr: string }> {
  if (!sandboxed) {
    return execFileAsync(argv[0], argv.slice(1), {
      cwd: workdir,
      env: process.env,
      timeout: timeoutMs,
      maxBuffer: 5 * 1024 * 1024,
    })
  }

  const repositoryRoot = resolve(import.meta.dirname, '../../..')
  const pythonRoot = existsSync(join(rootDir, 'othrys', 'src')) ? rootDir : repositoryRoot
  const pythonPath = join(pythonRoot, 'othrys', 'src')
  const existingPythonPath = process.env.PYTHONPATH
  const sandboxTmp = await mkdtemp(join(tmpdir(), 'mount-othrys-verify-'))
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    TMPDIR: sandboxTmp,
    PYTHONPATH: existingPythonPath ? `${pythonPath}:${existingPythonPath}` : pythonPath,
  }
  const runnerArgs = [
    '-m', 'othrys.sandbox_runner',
    '--workdir', workdir,
    '--timeout', String(Math.max(1, Math.ceil(timeoutMs / 1000))),
    '--write-path', sandboxTmp,
    '--',
    ...argv,
  ]
  try {
    return await execFileAsync(process.env.OTHRYS_PYTHON ?? 'python3', runnerArgs, {
      cwd: workdir,
      env,
      timeout: timeoutMs,
      maxBuffer: 5 * 1024 * 1024,
    })
  } finally {
    await rm(sandboxTmp, { recursive: true, force: true }).catch(() => {})
  }
}

async function defaultCommands(workdir: string): Promise<VerificationCommand[]> {
  const commands: VerificationCommand[] = []
  const pkgPath = join(workdir, 'package.json')
  if (await fileExists(pkgPath)) {
    try {
      const pkgContent = JSON.parse(await readFile(pkgPath, 'utf8'))
      const scripts = (pkgContent && typeof pkgContent === 'object' && pkgContent.scripts) || {}
      if (scripts.build) commands.push({ name: 'build', argv: ['npm', 'run', 'build'] })
      if (scripts.test) commands.push({ name: 'test', argv: ['npm', 'test'] })
      if (scripts.lint) commands.push({ name: 'lint', argv: ['npm', 'run', 'lint'] })
    } catch {
      // Ignore malformed package metadata; the worker result remains authoritative.
    }
  }

  if (await fileExists(join(workdir, 'pyproject.toml'))) {
    const files = await pythonFiles(workdir)
    if (files.length) {
      commands.push({ name: 'python-compile', argv: ['python3', '-m', 'py_compile', ...files] })
    }
  }

  if (await fileExists(join(workdir, 'Cargo.toml'))) {
    commands.push({ name: 'cargo-check', argv: ['cargo', 'check'] })
    commands.push({ name: 'cargo-test', argv: ['cargo', 'test'] })
  }

  const makePath = join(workdir, 'Makefile')
  if (await fileExists(makePath)) {
    try {
      const content = await readFile(makePath, 'utf8')
      if (/^check:/m.test(content)) commands.push({ name: 'make-check', argv: ['make', 'check'] })
      else if (/^test:/m.test(content)) commands.push({ name: 'make-test', argv: ['make', 'test'] })
      else if (/^build:/m.test(content)) commands.push({ name: 'make-build', argv: ['make', 'build'] })
    } catch {
      // Ignore unreadable Makefile
    }
  }
  return commands
}

async function pythonFiles(workdir: string, current = workdir): Promise<string[]> {
  const entries = (await readdir(current, { withFileTypes: true }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const files: string[] = []
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === '.venv' || entry.name === 'node_modules' || entry.name === 'dist') continue
    const path = join(current, entry.name)
    if (entry.isDirectory()) {
      files.push(...await pythonFiles(workdir, path))
    } else if (entry.isFile() && entry.name.endsWith('.py')) {
      files.push(relative(workdir, path))
    }
  }
  return files
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
