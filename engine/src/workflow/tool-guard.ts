import { resolve as resolvePath, isAbsolute } from 'node:path'
import { TitanConfig, VerificationCheck, PythonTool } from '../modes/types.js'
import { TITAN_REGISTRY, getTitan } from '../modes/registry.js'

const BLOCKED_COMMANDS = [
  /^rm\s+.*?-rf?\s+\/\s*$/i,
  /mkfs/i,
  /dd\s+if=/i,
  /:\{\(\):\s*\|:&\};:/i,
  /git\s+push\s+--force(?!-)/i,
  /git\s+reset\s+--hard/i,
  /DROP\s+(TABLE|DATABASE)/i,
]

const BLOCKED_PATH_PATTERNS = [
  '/etc/',
  '/usr/',
  '/var/',
  '/sys/',
  '/proc/',
  '/dev/',
  'C:\\Windows\\',
  'C:\\Program Files\\',
]

const ALLOWED_EXECUTABLES = new Set([
  'cargo', 'cat', 'git', 'ls', 'make', 'mypy', 'npm', 'pnpm', 'pytest', 'python', 'python3', 'rg', 'ruff', 'tsc', 'uv', 'vitest',
])
const READ_ONLY_GIT_COMMANDS = new Set(['blame', 'branch', 'diff', 'grep', 'log', 'ls-files', 'rev-parse', 'show', 'status'])
const GIT_MUTATING_FLAGS = new Set([
  '--copy', '--create-reflog', '--delete', '--edit-description', '--set-branch-description',
  '--set-upstream-to', '--track', '--unset-upstream', '--output', '--ext-diff', '--no-ext-diff', '--textconv',
])
const NPM_SCRIPTS = new Set(['build', 'lint', 'test', 'typecheck'])
const MAKE_TARGETS = new Set(['build', 'check', 'test', 'typecheck'])
const PYTHON_MODULES = new Set(['mypy', 'py_compile', 'pytest'])
const CARGO_COMMANDS = new Set(['build', 'check', 'clippy', 'test'])
const CARGO_SAFE_FLAGS = new Set([
  '--all', '--all-features', '--all-targets', '--benches', '--bins', '--examples',
  '--frozen', '--future-incompat-report', '--lib', '--locked', '--no-default-features',
  '--offline', '--quiet', '--release', '--tests', '--verbose', '--workspace',
  '-q', '-v',
])
const CARGO_PARAM_FLAGS = new Set(['--bench', '--bin', '--example', '--package', '--test', '-p'])
const SAFE_IDENTIFIER = /^[a-zA-Z0-9_-]+$/

function isSafeCargoArg(arg: string, prev: string): boolean {
  if (CARGO_PARAM_FLAGS.has(prev)) return SAFE_IDENTIFIER.test(arg)
  if (CARGO_SAFE_FLAGS.has(arg) || arg === '--' || SAFE_IDENTIFIER.test(arg)) return true
  for (const param of CARGO_PARAM_FLAGS) {
    if (arg.startsWith(`${param}=`)) {
      return SAFE_IDENTIFIER.test(arg.slice(param.length + 1))
    }
  }
  return false
}

/**
 * The effective command boundary, as data.
 *
 * The guard enforces these lists. The declared policy in `.suit/policy.yaml`
 * states the same boundary, and `scripts/check-policy-declaration.sh` fails
 * when the two disagree. That keeps the declaration from becoming a claim the
 * engine does not honour.
 */
export const EFFECTIVE_COMMAND_POLICY = {
  blockedCommands: BLOCKED_COMMANDS.map(pattern => pattern.source),
  blockedPathPrefixes: [...BLOCKED_PATH_PATTERNS],
  allowedExecutables: [...ALLOWED_EXECUTABLES].sort(),
  readOnlyGitCommands: [...READ_ONLY_GIT_COMMANDS].sort(),
  npmScripts: [...NPM_SCRIPTS].sort(),
  makeTargets: [...MAKE_TARGETS].sort(),
  pythonModules: [...PYTHON_MODULES].sort(),
  cargoCommands: [...CARGO_COMMANDS].sort(),
} as const

export interface GuardCheck {
  name: string
  passed: boolean
  detail: string
}

export interface GuardResult {
  allowed: boolean
  checks: GuardCheck[]
  blockedReason?: string
}

export interface GuardedCommand {
  argv: string[] | null
  reason?: string
}

export function guardCommand(command: string): GuardResult {
  const checks: GuardCheck[] = []
  let blocked = false
  let blockedReason: string | undefined

  for (const pattern of BLOCKED_COMMANDS) {
    if (pattern.test(command)) {
      blocked = true
      blockedReason = `Blocked command pattern: ${pattern}`
      checks.push({ name: 'command-safety', passed: false, detail: blockedReason })
      break
    }
  }

  if (!blocked) {
    const parsed = parseGuardedCommand(command)
    if (parsed.reason) {
      blocked = true
      blockedReason = parsed.reason
      checks.push({ name: 'command-safety', passed: false, detail: parsed.reason })
    } else {
      checks.push({ name: 'command-safety', passed: true, detail: 'Command passed safety check' })
    }
  }

  return { allowed: !blocked, checks, blockedReason }
}

export function parseGuardedCommand(command: string): GuardedCommand {
  const trimmed = command.trim()
  if (!trimmed) return { argv: null, reason: 'Refused: empty command' }
  if (/[|;&><$\n\r]/.test(trimmed)) return { argv: null, reason: 'Refused: shell syntax is not permitted' }

  const tokenized = tokenizeCommand(trimmed)
  if (!tokenized.argv) return { argv: null, reason: tokenized.reason }
  const argv = tokenized.argv
  const executable = argv[0]
  if (!ALLOWED_EXECUTABLES.has(executable)) {
    return { argv: null, reason: `Refused: executable is not permitted: ${executable}` }
  }
  if (argv.slice(1).some(argument => isOutsideWorkdir(argument))) {
    return { argv: null, reason: 'Refused: paths outside the working directory are not permitted' }
  }

  const arguments_ = argv.slice(1)
  if (executable === 'git') {
    if (!arguments_.length || !READ_ONLY_GIT_COMMANDS.has(arguments_[0])) {
      return { argv: null, reason: 'Refused: git command is not read-only' }
    }
    if (arguments_.slice(1).some(argument => GIT_MUTATING_FLAGS.has(argument)
      || argument.startsWith('--output=')
      || /^-(d|D|m|M|c|C)/.test(argument))) {
      return { argv: null, reason: 'Refused: git command contains a mutating or unsafe option' }
    }
  }
  if ((executable === 'npm' || executable === 'pnpm') && !(arguments_[0] === 'test'
    || (arguments_.length >= 2 && arguments_[0] === 'run' && NPM_SCRIPTS.has(arguments_[1])))) {
    return { argv: null, reason: `Refused: ${executable} command is not an approved validation script` }
  }
  if (executable === 'cargo') {
    if (!arguments_.length || !CARGO_COMMANDS.has(arguments_[0])) {
      return { argv: null, reason: 'Refused: cargo command is not an approved validation command' }
    }
    let prev = ''
    for (const argument of arguments_.slice(1)) {
      if (!isSafeCargoArg(argument, prev)) {
        return { argv: null, reason: 'Refused: cargo command contains an unapproved option or target' }
      }
      prev = argument
    }
  }
  if (executable === 'uv' && !(arguments_.length >= 2 && (arguments_[0] === 'run' || arguments_[0] === 'venv'))) {
    return { argv: null, reason: 'Refused: uv command is not an approved runner invocation' }
  }
  if (executable === 'make' && (arguments_.length !== 1 || !MAKE_TARGETS.has(arguments_[0]))) {
    return { argv: null, reason: 'Refused: make command is not an approved validation target' }
  }
  if ((executable === 'python' || executable === 'python3')
    && !(arguments_.length === 1 && arguments_[0] === '--version')
    && !(arguments_.length >= 2 && arguments_[0] === '-m' && PYTHON_MODULES.has(arguments_[1]))) {
    return { argv: null, reason: 'Refused: Python command is not an approved module invocation' }
  }
  return { argv }
}

interface TokenizedCommand {
  argv: string[] | null
  reason: string
}

/** Match Python's POSIX shlex tokenisation for the command-policy boundary. */
function tokenizeCommand(command: string): TokenizedCommand {
  const argv: string[] = []
  let token = ''
  let tokenStarted = false
  let quote: "'" | '"' | null = null
  let escaped = false

  for (const character of command) {
    if (escaped) {
      token += character
      tokenStarted = true
      escaped = false
      continue
    }

    if (character === '\\' && quote !== "'") {
      escaped = true
      tokenStarted = true
      continue
    }

    if (quote !== null) {
      if (character === quote) {
        quote = null
      } else {
        token += character
      }
      tokenStarted = true
      continue
    }

    if (character === "'" || character === '"') {
      quote = character
      tokenStarted = true
    } else if (/\s/.test(character)) {
      if (tokenStarted) {
        argv.push(token)
        token = ''
        tokenStarted = false
      }
    } else {
      token += character
      tokenStarted = true
    }
  }

  if (escaped || quote !== null) {
    return { argv: null, reason: 'Refused: invalid command syntax: unterminated quote or escape' }
  }
  if (tokenStarted) argv.push(token)
  return { argv, reason: '' }
}

function isOutsideWorkdir(argument: string): boolean {
  const candidates = [argument]
  const equals = argument.indexOf('=')
  if (equals >= 0) candidates.push(argument.slice(equals + 1))
  return candidates.some(candidate => candidate.startsWith('/')
    || candidate.startsWith('~')
    || candidate === '..'
    || candidate.startsWith('../')
    || candidate.includes('/../'))
}

export function guardFilePath(filePath: string, workdir: string): GuardResult {
  const checks: GuardCheck[] = []
  const resolved = resolvePath(isAbsolute(filePath) ? filePath : `${workdir}/${filePath}`)

  for (const pattern of BLOCKED_PATH_PATTERNS) {
    if (resolved.startsWith(pattern) || resolved.includes(pattern)) {
      checks.push({ name: 'path-safety', passed: false, detail: `Path outside workdir: ${resolved} matches blocked pattern: ${pattern}` })
      return { allowed: false, checks, blockedReason: `Write blocked: path outside workdir (${pattern})` }
    }
  }

  const resolvedWorkdir = resolvePath(workdir)
  if (!resolved.startsWith(resolvedWorkdir + '/') && resolved !== resolvedWorkdir) {
    checks.push({ name: 'path-safety', passed: false, detail: `Path outside workdir: ${resolved} (workdir: ${resolvedWorkdir})` })
    return { allowed: false, checks, blockedReason: `Write blocked: path outside workdir` }
  }

  checks.push({ name: 'path-safety', passed: true, detail: 'Path within workdir' })
  return { allowed: true, checks }
}

/**
 * Whether a Titan's worker may use one Python tool (D-3).
 *
 * The action vocabulary is `othrys.tools.ALL_TOOLS`, so a guard decision and the
 * allowlist handed to the worker are always the same set. Previously this
 * function compared free-text `toolAccess`/`toolBlocked` entries such as
 * `'write .sisyphus/*.md'`, which no worker ever read, and nothing called it —
 * the permission model was advisory only.
 */
/**
 * The tool allowlist the engine pins onto a Titan's worker process (D-3).
 *
 * Deliberately derived from the registry rather than from caller input, so the
 * value written into the child environment cannot be widened by anything the
 * request said. Unknown modes yield an empty list, which is fail-closed: the
 * worker starts with no tools rather than with every tool.
 */
export function resolveAllowedTools(mode: string): PythonTool[] {
  try {
    return [...getTitan(mode).pythonTools]
  } catch {
    return []
  }
}

export function guardScope(mode: string, action: PythonTool): GuardResult {
  const checks: GuardCheck[] = []
  let config: TitanConfig
  try {
    config = getTitan(mode)
  } catch {
    checks.push({ name: 'scope-safety', passed: false, detail: `Unknown mode: ${mode}` })
    return { allowed: false, checks, blockedReason: `Unknown mode: ${mode}` }
  }

  const allowedTools = config.pythonTools

  if (allowedTools.length === 0) {
    checks.push({ name: 'scope-safety', passed: false, detail: `Mode ${mode} has all tools blocked` })
    return { allowed: false, checks, blockedReason: `Mode ${mode} is read-only` }
  }

  if (!allowedTools.includes(action)) {
    checks.push({ name: 'scope-safety', passed: false, detail: `Mode ${mode} does not have access to: ${action}` })
    return { allowed: false, checks, blockedReason: `Mode ${mode} lacks access to ${action}` }
  }

  checks.push({ name: 'scope-safety', passed: true, detail: `Action ${action} allowed for mode ${mode}` })
  return { allowed: true, checks }
}
