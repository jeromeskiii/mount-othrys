import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdtemp, open, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  VerificationCheck,
  VerificationCommandProvenance,
  VerificationGitRevision,
  VerificationLockfileProvenance,
  VerificationResult,
  VerificationStatus,
  VerificationToolchainProvenance,
  VerificationWorkingTree,
} from '../modes/types.js'
import { parseGuardedCommand } from './tool-guard.js'

const execFileAsync = promisify(execFile)
const DEFAULT_TIMEOUT_MS = 120_000

/**
 * Repository-controlled values that must never run during provenance capture.
 *
 * `git status` honors `core.fsmonitor`, which is a repository-controlled hook.
 * The verifier runs before target commands and must not become a host-code
 * execution path, so every Git probe disables repository hooks and ignores host
 * Git configuration.
 */
const GIT_PROBE_CONFIG = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.untrackedCache=false',
  '-c', 'core.hooksPath=/dev/null',
] as const
const LOCKFILE_NAMES = [
  'bun.lock', 'bun.lockb', 'Cargo.lock', 'composer.lock', 'Gemfile.lock', 'go.sum',
  'mix.lock', 'npm-shrinkwrap.json', 'package-lock.json', 'Pipfile.lock', 'pnpm-lock.yaml',
  'poetry.lock', 'pubspec.lock', 'uv.lock', 'yarn.lock', 'flake.lock',
] as const
const LOCKFILE_NAME_SET = new Set<string>(LOCKFILE_NAMES)
/** Scan nested directories below the target root for workspace lockfiles. */
const LOCKFILE_SCAN_MAX_DEPTH = 3
const LOCKFILE_MAX_FILE_BYTES = 32 * 1024 * 1024
const LOCKFILE_TOTAL_BUDGET_BYTES = 64 * 1024 * 1024
const LOCKFILE_SKIPPED_DIRECTORIES = new Set([
  '.git', '.hg', '.svn', '.tox', '.venv', '.mypy_cache', '.pytest_cache', '.ruff_cache',
  '.next', '.nuxt', '.output', 'node_modules', 'venv', 'site-packages', 'dist', 'build',
  'target', 'vendor', 'out', 'coverage', '__pycache__',
])
const TOOL_VERSION_PROBES: Record<string, string[][]> = {
  cargo: [['cargo', '--version']],
  git: [['git', '--version']],
  make: [['make', '--version']],
  mypy: [['mypy', '--version']],
  node: [['node', '--version']],
  npm: [['npm', '--version']],
  pnpm: [['pnpm', '--version']],
  pytest: [['pytest', '--version']],
  python: [['python', '--version']],
  python3: [['python3', '--version']],
  ruff: [['ruff', '--version']],
  rustc: [['rustc', '--version']],
  tsc: [['tsc', '--version']],
  uv: [['uv', '--version']],
  vitest: [['vitest', '--version']],
}
/** The record pairs a tool with its runtime, so a Node or Rust toolchain stays identifiable. */
const TOOL_RUNTIME_COMPANIONS: Record<string, string[]> = {
  cargo: ['rustc'],
  npm: ['node'],
  pnpm: ['node'],
  tsc: ['node'],
  vitest: ['node'],
}
/** Target files that name the tools a build runs. */
const TARGET_TOOLCHAIN_FILES = [
  'package.json', 'Makefile', 'makefile', 'GNUmakefile', 'tox.ini', 'setup.cfg',
  'pyproject.toml', 'requirements.txt', 'requirements-dev.txt', '.pre-commit-config.yaml',
  'Cargo.toml', 'Gemfile', 'justfile', 'Taskfile.yml',
]
const TOOLCHAIN_FILE_MAX_BYTES = 256 * 1024

export interface VerifyOptions {
  workdir: string
  rootDir?: string
  commands?: Array<{ name: string; command: string; timeout?: number }>
  /** Run target commands in the current host environment when enabled by the caller. */
  sandbox?: boolean
  fileChecks?: Array<{ name: string; path: string; shouldExist: boolean }>
  /** Cancels a running target command and its process group. */
  signal?: AbortSignal
}

interface VerificationCommand {
  name: string
  argv: string[] | null
  requested?: string
  reason?: string
  timeout?: number
}

/** Inspect the verifier's canonical command plan without running target code. */
export async function discoverVerificationCommands(workdir: string): Promise<Array<{ name: string; argv: string[] }>> {
  return (await defaultCommands(workdir))
    .filter((command): command is VerificationCommand & { argv: string[] } => command.argv !== null)
    .map(command => ({ name: command.name, argv: [...command.argv] }))
}

function makeCheck(name: string, status: VerificationStatus, detail: string): VerificationCheck {
  return { name, status, passed: status === 'passed' || status === 'skipped', detail }
}

export function classifyVerificationFailure(
  argv: string[],
  error: { code?: string | number; stderr?: string; stdout?: string },
): VerificationStatus {
  if (error.code === 'ENOENT') return 'blocked'

  const detail = [error.stderr ?? '', error.stdout ?? ''].join('\n')
  if (/\bcommand not found\b/i.test(detail)
    || /\bnot found in PATH\b/i.test(detail)
    || /\bNo module named ['"]?(?:pytest|ruff)\b/i.test(detail)
    || /\b(?:sandbox-exec|bwrap): execvp\(\)/i.test(detail)
    || /\bmake: (?:bazel|bazelisk): No such file or directory\b/i.test(detail)
    || /\b(?:bazel|bazelisk) not found\b/i.test(detail)
    || /\btried bazel, bazelisk\b/i.test(detail)) {
    return 'blocked'
  }

  void argv
  return 'failed'
}

export async function runVerifications(options: VerifyOptions): Promise<VerificationResult> {
  const checks: VerificationCheck[] = []
  const customCommands = options.commands?.map(command => {
      const parsed = parseGuardedCommand(command.command)
      return {
        name: command.name,
        requested: command.command,
        argv: parsed.argv,
        reason: parsed.reason,
        timeout: command.timeout,
      }
    })
  // User-supplied commands add coverage; they must not replace discovered
  // build/test/lint checks and thereby hide a failing canonical target.
  const commands = [
    ...await defaultCommands(options.workdir),
    ...(customCommands ?? []),
  ]
  const workdir = await realpath(options.workdir).catch(() => resolve(options.workdir))
  const [gitRevision, workingTree, lockfiles] = await Promise.all([
    captureGitRevision(workdir),
    captureWorkingTree(workdir),
    captureLockfiles(workdir),
  ])
  const capturedAt = new Date().toISOString()

  for (const command of commands) {
    if (options.signal?.aborted) {
      checks.push(makeCheck('verification', 'failed', 'Verification cancelled by caller'))
      break
    }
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
        options.signal,
      )
      checks.push(makeCheck(command.name, 'passed', (stdout || stderr || '').trim().slice(0, 500)))
    } catch (err: unknown) {
      const error = err as { stdout?: string; stderr?: string; code?: string | number; message?: string }
      const status = classifyVerificationFailure(command.argv, error)
      const synthetic = error.code === 'EABORT' || error.code === 'ETIMEDOUT'
      const rawDetail = (error.stderr || error.stdout || (synthetic ? error.message : '')
        || `exit code ${error.code ?? 1}`).trim().slice(0, 500)
      const detail = status === 'blocked'
        ? `Blocked: required verification tooling is unavailable for ${command.argv[0]}. Install/configure the missing executable and rerun the canonical target check. ${rawDetail}`
        : rawDetail
      checks.push(makeCheck(command.name, status, detail))
    }
  }

  const fileChecks = options.fileChecks ?? []
  for (const fileCheck of fileChecks) {
    try {
      const canonical = await realpath(fileCheck.path)
      const within = relative(workdir, canonical)
      if (within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)
        || !(await lstat(canonical)).isFile()) {
        throw new Error('Not a regular file inside the workdir')
      }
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
  const toolchain = await captureToolchainVersions(commands, workdir)

  return {
    passed: checks.every(check => check.passed),
    checks,
    provenance: {
      workdir,
      gitRevision,
      workingTree,
      capturedAt,
      commands: commandProvenance,
      toolchain,
      lockfiles,
    },
  }
}

/**
 * Run a Git provenance probe without executing repository hooks.
 *
 * A verifier meant to contain target code cannot trust the target's
 * `.git/config`. Passing the flags here keeps every Git probe safe even without
 * the platform sandbox, and `GIT_CONFIG_NOSYSTEM` stops a host-level
 * configuration from adding a hook back.
 */
async function runGitProbe(
  workdir: string,
  args: string[],
  maxBuffer: number,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', [...GIT_PROBE_CONFIG, '-C', workdir, ...args], {
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_OPTIONAL_LOCKS: '0',
    },
    timeout: 5_000,
    maxBuffer,
  })
}

async function captureGitRevision(workdir: string): Promise<VerificationGitRevision> {
  try {
    const { stdout } = await runGitProbe(workdir, ['rev-parse', '--verify', 'HEAD'], 1024)
    return { status: 'available', commit: stdout.trim() }
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error)
    return { status: 'unavailable', reason: detail.slice(0, 300) }
  }
}

async function captureWorkingTree(workdir: string): Promise<VerificationWorkingTree> {
  try {
    const { stdout } = await runGitProbe(
      workdir,
      ['status', '--porcelain=v1', '--untracked-files=normal'],
      1024 * 1024,
    )
    return { status: stdout.trim() ? 'dirty' : 'clean' }
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error)
    return { status: 'unavailable', reason: detail.slice(0, 300) }
  }
}

async function captureLockfiles(workdir: string): Promise<VerificationLockfileProvenance[]> {
  const entries: VerificationLockfileProvenance[] = []
  let remainingBytes = LOCKFILE_TOTAL_BUDGET_BYTES

  for (const name of LOCKFILE_NAMES) {
    const captured = await captureLockfile(workdir, join(workdir, name), name, remainingBytes)
    remainingBytes -= captured.sizeBytes
    entries.push(captured.entry)
  }

  for (const candidate of await discoverWorkspaceLockfiles(workdir)) {
    const captured = await captureLockfile(workdir, candidate.path, candidate.relativePath, remainingBytes)
    remainingBytes -= captured.sizeBytes
    entries.push(captured.entry)
  }

  return entries
}

interface LockfileCandidate {
  path: string
  relativePath: string
}

/**
 * Find lockfiles in nested workspace directories.
 *
 * The scan walks a fixed number of directory levels, skips vendored and build
 * directories, and never follows a symbolic link that leaves the target root.
 */
async function discoverWorkspaceLockfiles(workdir: string): Promise<LockfileCandidate[]> {
  const found: LockfileCandidate[] = []
  let level = [{ directory: workdir, depth: 0 }]

  while (level.length > 0) {
    const next: typeof level = []
    for (const { directory, depth } of level) {
      const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
      for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.isSymbolicLink()) continue
        const path = join(directory, entry.name)
        if (entry.isDirectory()) {
          if (depth + 1 > LOCKFILE_SCAN_MAX_DEPTH) continue
          if (LOCKFILE_SKIPPED_DIRECTORIES.has(entry.name)) continue
          const canonical = await realpath(path).catch(() => null)
          if (!canonical || !isInside(workdir, canonical)) continue
          next.push({ directory: path, depth: depth + 1 })
          continue
        }
        if (entry.isFile() && depth > 0 && LOCKFILE_NAME_SET.has(entry.name)) {
          found.push({ path, relativePath: toTargetPath(workdir, path) })
        }
      }
    }
    level = next
  }

  return found
}

async function captureLockfile(
  workdir: string,
  path: string,
  relativePath: string,
  remainingBytes: number,
): Promise<{ entry: VerificationLockfileProvenance; sizeBytes: number }> {
  try {
    const metadata = await lstat(path)
    if (!metadata.isFile() && !metadata.isSymbolicLink()) {
      return { entry: { name: relativePath, status: 'unavailable', reason: 'not a regular file' }, sizeBytes: 0 }
    }

    const canonicalPath = await realpath(path)
    if (!isInside(workdir, canonicalPath)) {
      return { entry: { name: relativePath, status: 'unavailable', reason: 'resolved path escapes workdir' }, sizeBytes: 0 }
    }

    const file = await open(canonicalPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const fileMetadata = await file.stat()
      if (!fileMetadata.isFile()) {
        return { entry: { name: relativePath, status: 'unavailable', reason: 'not a regular file' }, sizeBytes: 0 }
      }
      if (fileMetadata.size > LOCKFILE_MAX_FILE_BYTES) {
        return {
          entry: { name: relativePath, status: 'unavailable', reason: 'lockfile exceeds the capture size limit' },
          sizeBytes: 0,
        }
      }
      if (fileMetadata.size > remainingBytes) {
        return {
          entry: { name: relativePath, status: 'unavailable', reason: 'lockfile exceeds the remaining capture budget' },
          sizeBytes: 0,
        }
      }
      const hash = createHash('sha256')
      let sizeBytes = 0
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        hash.update(chunk)
        sizeBytes += chunk.length
      }
      return {
        entry: { name: relativePath, status: 'captured', sha256: hash.digest('hex'), sizeBytes },
        sizeBytes,
      }
    } finally {
      await file.close()
    }
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { entry: { name: relativePath, status: 'absent' }, sizeBytes: 0 }
    const detail = error instanceof Error ? error.message : String(error)
    return { entry: { name: relativePath, status: 'unavailable', reason: detail.slice(0, 300) }, sizeBytes: 0 }
  }
}

function isInside(root: string, candidate: string): boolean {
  const relativePath = relative(root, candidate)
  return relativePath !== ''
    && relativePath !== '..'
    && !relativePath.startsWith(`..${sep}`)
    && !isAbsolute(relativePath)
}

function toTargetPath(root: string, path: string): string {
  return relative(root, path).split(sep).join('/')
}

async function captureToolchainVersions(
  commands: VerificationCommand[],
  workdir: string,
): Promise<VerificationToolchainProvenance[]> {
  const commandTools = new Set<string>()
  for (const command of commands) {
    const executable = command.argv?.[0]
    if (executable && TOOL_VERSION_PROBES[executable]) commandTools.add(executable)
  }
  const configTools = await referencedTools(workdir)

  const sources = new Map<string, 'command' | 'target-config'>()
  for (const tool of commandTools) sources.set(tool, 'command')
  for (const tool of configTools) if (!sources.has(tool)) sources.set(tool, 'target-config')

  const probes = new Map<string, string[]>()
  const probeSources = new Map<string, 'command' | 'target-config'>()
  for (const [tool, source] of sources) {
    for (const probe of TOOL_VERSION_PROBES[tool] ?? []) {
      probes.set(probe[0], probe)
      if (!probeSources.has(probe[0])) probeSources.set(probe[0], source)
    }
    for (const companion of TOOL_RUNTIME_COMPANIONS[tool] ?? []) {
      for (const probe of TOOL_VERSION_PROBES[companion] ?? []) {
        probes.set(probe[0], probe)
        if (!probeSources.has(probe[0])) probeSources.set(probe[0], source)
      }
    }
  }

  return Promise.all([...probes].sort(([a], [b]) => a.localeCompare(b)).map(async ([tool, argv]) => {
    const source = probeSources.get(tool) ?? 'target-config'
    try {
      const { stdout, stderr } = await runVersionProbe(argv, workdir)
      const version = (stdout || stderr).trim().split(/\r?\n/, 1)[0]?.slice(0, 200) ?? ''
      return {
        tool,
        source,
        result: version
          ? { status: 'available' as const, version }
          : { status: 'unavailable' as const, reason: 'version command returned no output' },
      }
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error)
      return {
        tool,
        source,
        result: { status: 'unavailable' as const, reason: detail.slice(0, 300) },
      }
    }
  }))
}

/**
 * Find the tools a target's build configuration names.
 *
 * The scan reads the target's build files and keeps whole-word matches for
 * known tools. It reports what the configuration declares, not what a build
 * ran, and it never executes a tool that the configuration only mentions.
 */
async function referencedTools(workdir: string): Promise<Set<string>> {
  const tools = new Set<string>()
  for (const name of TARGET_TOOLCHAIN_FILES) {
    const path = join(workdir, name)
    let content: string
    try {
      const metadata = await lstat(path)
      if (!metadata.isFile() || metadata.size > TOOLCHAIN_FILE_MAX_BYTES) continue
      content = await readFile(path, 'utf8')
    } catch {
      continue
    }
    for (const token of content.match(/[A-Za-z0-9_][A-Za-z0-9_.-]*/g) ?? []) {
      if (TOOL_VERSION_PROBES[token]) tools.add(token)
    }
  }
  return tools
}

/**
 * Report a tool's version.
 *
 * The probe runs outside the OS sandbox. It starts a sandbox per command on
 * this platform, which would add seconds to every verification, and it runs
 * one fixed argument against a known tool: `<tool> --version`. The
 * verification commands themselves stay sandboxed.
 */
async function runVersionProbe(argv: string[], workdir: string): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(argv[0], argv.slice(1), {
    cwd: workdir,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LANG: process.env.LANG,
      LC_ALL: process.env.LC_ALL,
    },
    timeout: 5_000,
    maxBuffer: 1024 * 1024,
  })
}

async function runVerificationCommand(
  argv: string[],
  workdir: string,
  timeoutMs: number,
  rootDir = resolve(import.meta.dirname, '../../..'),
  sandboxed: boolean,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  const repositoryRoot = resolve(import.meta.dirname, '../../..')
  const pythonRoot = sandboxed && existsSync(join(rootDir, 'othrys', 'src')) ? rootDir : repositoryRoot
  const pythonPath = join(pythonRoot, 'othrys', 'src')
  const existingPythonPath = process.env.PYTHONPATH
  const sandboxTmp = sandboxed ? await mkdtemp(join(tmpdir(), 'mount-othrys-verify-')) : undefined
  const env: NodeJS.ProcessEnv = sandboxed ? {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    TMPDIR: sandboxTmp,
    PYTHONPATH: existingPythonPath ? `${pythonPath}:${existingPythonPath}` : pythonPath,
  } : process.env
  const command = sandboxed ? (process.env.OTHRYS_PYTHON ?? 'python3') : argv[0]!
  const args = sandboxed ? [
    '-m', 'othrys.sandbox_runner',
    '--workdir', workdir,
    '--timeout', String(Math.max(1, Math.ceil(timeoutMs / 1000))),
    '--write-path', sandboxTmp!,
    '--',
    ...argv,
  ] : argv.slice(1)

  const removeTemp = async (): Promise<void> => {
    if (sandboxTmp) await rm(sandboxTmp, { recursive: true, force: true }).catch(() => {})
  }

  return new Promise((resolveResult, rejectResult) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    let aborted = false
    const child = spawn(command, args, {
      cwd: workdir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      // A worker started by the command must die with it: the group kill below
      // reaches children that the direct pid never names.
      detached: process.platform !== 'win32',
    })

    const killGroup = (): void => {
      try {
        if (child.pid !== undefined && process.platform !== 'win32') {
          process.kill(-child.pid, 'SIGKILL')
          return
        }
      } catch {
        // Fall through to the direct child when the group already exited.
      }
      child.kill('SIGKILL')
    }

    const onAbort = (): void => {
      aborted = true
      killGroup()
    }

    const timer = setTimeout(() => {
      timedOut = true
      killGroup()
    }, timeoutMs)

    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      // Delete the temp directory only after the process closed, never while a
      // child may still hold a handle to it.
      void removeTemp().finally(() => {
        if (error) rejectResult(error)
        else resolveResult({ stdout, stderr })
      })
    }

    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    child.on('error', error => finish(Object.assign(error, { stdout, stderr })))
    child.on('close', (code, killedBy) => {
      if (aborted) {
        finish(Object.assign(new Error('Verification cancelled by caller'), {
          code: 'EABORT', stdout, stderr,
        }))
        return
      }
      if (timedOut || (killedBy === 'SIGKILL' && code === null)) {
        finish(Object.assign(new Error(`Command timed out after ${timeoutMs}ms`), {
          code: 'ETIMEDOUT', stdout, stderr,
        }))
        return
      }
      if (code !== 0) {
        finish(Object.assign(new Error(stderr || stdout || `exit code ${code ?? 'unknown'}`), {
          code: code ?? 1, stdout, stderr,
        }))
        return
      }
      finish()
    })
  })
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

  const pyprojectPath = join(workdir, 'pyproject.toml')
  if (await fileExists(pyprojectPath)) {
    const files = await pythonFiles(workdir)
    if (files.length) {
      commands.push({ name: 'python-compile', argv: ['python3', '-m', 'py_compile', ...files] })
    }

    // Compilation alone cannot demonstrate that a Python target still works.
    // Declared tests run, declared Ruff config lints the target, and the
    // verifier reports missing tooling as blocked rather than as a failure.
    const pyproject = await readFile(pyprojectPath, 'utf8').catch(() => '')
    const hasTests = await directoryExists(join(workdir, 'tests'))
      || /\[tool\.pytest(?:\.ini_options)?\]/.test(pyproject)
    if (hasTests) {
      commands.push({ name: 'pytest', argv: ['python3', '-m', 'pytest', '-q'] })
    }

    const hasRuffConfig = /\[tool\.ruff(?:\.lint)?\]/.test(pyproject)
      || await fileExists(join(workdir, 'ruff.toml'))
      || await fileExists(join(workdir, '.ruff.toml'))
    if (hasRuffConfig) {
      commands.push({ name: 'ruff', argv: ['ruff', 'check', '.'] })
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

async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory()
  } catch {
    return false
  }
}
