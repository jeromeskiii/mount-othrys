import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { resolve, dirname } from 'node:path'

export type ThemisBackend = 'anthropic' | 'openai' | 'humanizer' | 'martllm' | 'codex'

export const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-4-5'

export interface EngineConfig {
  rootDir: string
  provider: 'anthropic' | 'openai' | 'humanizer' | 'martllm'
  /**
   * Backend for the native Themis advisor.
   *
   * This stays separate from `provider` because Codex OAuth is an agent CLI,
   * not a drop-in chat completion provider for the Python Titan tool loop.
   * Leaving it unset follows the selected provider, including Anthropic.
   */
  themisBackend?: ThemisBackend
  /** Optional Codex model for the Codex Themis backend. */
  themisModel?: string
  defaultModel: string
  apiKeys: Record<string, string>
  pythonVenvs: Record<string, string>
  thinkingBudget: number
  maxTokens: number
  timeout: number
}

const DEFAULT_CONFIG: EngineConfig = {
  rootDir: resolve(import.meta.dirname, '../../'),
  provider: 'openai',
  defaultModel: 'gpt-4o-mini',
  apiKeys: {},
  pythonVenvs: {},
  thinkingBudget: 32_000,
  maxTokens: 16_000,
  timeout: 600,
}

/**
 * Persisted engine settings live here, relative to the repository root (D-9).
 *
 * The surface used to be inert: `loadConfig` accepted overrides no caller ever
 * supplied and nothing wrote a file, so every documented knob reverted to its
 * default without a word. Settings now round-trip through this path.
 */
export const CONFIG_DIR_NAME = '.othrys'
export const CONFIG_FILE_NAME = 'config.json'

/** Resolve Themis's effective backend, preserving the pre-Codex behaviour. */
export function resolveThemisBackend(config: Pick<EngineConfig, 'themisBackend' | 'provider'>): ThemisBackend {
  if (config.themisBackend) return config.themisBackend
  return config.provider === 'anthropic' ? 'anthropic'
    : config.provider === 'humanizer' ? 'humanizer'
      : config.provider === 'martllm' ? 'martllm'
      : 'openai'
}

/** Keep a known GPT/Codex model id from reaching the Anthropic API. */
export function resolveProviderModel(provider: EngineConfig['provider'], model: string): string {
  if (provider === 'anthropic' && /^(?:gpt-|codex)/i.test(model)) return ANTHROPIC_DEFAULT_MODEL
  return model
}

export function configPath(rootDir: string): string {
  return resolve(rootDir, CONFIG_DIR_NAME, CONFIG_FILE_NAME)
}

const NUMERIC_KEYS = ['thinkingBudget', 'maxTokens', 'timeout'] as const
const CONFIG_LOCK_TIMEOUT_MS = 10_000
const CONFIG_LOCK_WAIT_MS = 10

function waitForConfigLock(): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, CONFIG_LOCK_WAIT_MS)
}

function withConfigLock<T>(file: string, action: () => T): T {
  const lock = `${file}.lock`
  const started = Date.now()
  let acquired = false

  while (!acquired) {
    try {
      const descriptor = openSync(lock, 'wx', 0o600)
      closeSync(descriptor)
      acquired = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error
      }
      if (Date.now() - started >= CONFIG_LOCK_TIMEOUT_MS) {
        throw new Error(`Timed out waiting for configuration lock: ${lock}`)
      }
      waitForConfigLock()
    }
  }

  try {
    return action()
  } finally {
    rmSync(lock, { force: true })
  }
}

function coerce(raw: unknown): Partial<EngineConfig> {
  if (typeof raw !== 'object' || raw === null) {
    return {}
  }
  const value = raw as Record<string, unknown>
  const out: Partial<EngineConfig> = {}

  if (value.provider === 'anthropic' || value.provider === 'openai' || value.provider === 'humanizer' || value.provider === 'martllm') {
    out.provider = value.provider
  }
  if (
    value.themisBackend === 'anthropic'
    || value.themisBackend === 'openai'
    || value.themisBackend === 'humanizer'
    || value.themisBackend === 'martllm'
    || value.themisBackend === 'codex'
  ) {
    out.themisBackend = value.themisBackend
  }
  if (typeof value.themisModel === 'string' && value.themisModel.trim()) {
    out.themisModel = value.themisModel.trim()
  }
  if (typeof value.defaultModel === 'string' && value.defaultModel.trim()) {
    out.defaultModel = value.defaultModel.trim()
  }
  for (const key of NUMERIC_KEYS) {
    const n = value[key]
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) {
      out[key] = n
    }
  }
  for (const key of ['apiKeys', 'pythonVenvs'] as const) {
    const group = value[key]
    if (typeof group === 'object' && group !== null) {
      const entries = Object.entries(group as Record<string, unknown>)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0)
      out[key] = Object.fromEntries(entries)
    }
  }
  return out
}

/**
 * Read persisted settings, ignoring anything malformed.
 *
 * A broken config file must not make the CLI unusable, so unreadable or
 * non-object content degrades to "no persisted settings" rather than throwing.
 */
export function readConfigFile(rootDir: string): Partial<EngineConfig> {
  const file = configPath(rootDir)
  if (!existsSync(file)) {
    return {}
  }
  try {
    return coerce(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return {}
  }
}

/**
 * Persist settings, merging over what is already on disk.
 *
 * The file can hold API keys, so the engine creates it with owner-only
 * permissions and its directory with owner-only traversal.
 */
export function writeConfigFile(rootDir: string, patch: Partial<EngineConfig>): string {
  const file = configPath(rootDir)
  const dir = dirname(file)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  chmodSync(dir, 0o700)
  withConfigLock(file, () => {
    const persisted = readConfigFile(rootDir)
    const incoming = coerce(patch)
    const merged = {
      ...persisted,
      ...incoming,
      apiKeys: { ...persisted.apiKeys, ...incoming.apiKeys },
      pythonVenvs: { ...persisted.pythonVenvs, ...incoming.pythonVenvs },
    }
    const temporary = `${file}.tmp.${process.pid}.${randomUUID()}`
    try {
      writeFileSync(temporary, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 })
      chmodSync(temporary, 0o600)
      renameSync(temporary, file)
      chmodSync(file, 0o600)
    } finally {
      rmSync(temporary, { force: true })
    }
  })
  return file
}

export function loadConfig(overrides?: Partial<EngineConfig>): EngineConfig {
  const rootDir = overrides?.rootDir ?? DEFAULT_CONFIG.rootDir
  const persisted = readConfigFile(rootDir)
  const merged: Partial<EngineConfig> = { ...persisted, ...overrides }

  return {
    ...DEFAULT_CONFIG,
    rootDir,
    ...merged,
    apiKeys: {
      ...DEFAULT_CONFIG.apiKeys,
      ...persisted.apiKeys,
      ...(overrides?.apiKeys ?? {}),
    },
    pythonVenvs: {
      ...DEFAULT_CONFIG.pythonVenvs,
      ...persisted.pythonVenvs,
      ...(overrides?.pythonVenvs ?? {}),
    },
  }
}

export function resolveVenvs(rootDir: string): Record<string, string> {
  return {
    kronos: `${rootDir}/kronos/.venv/bin/python`,
    coeus: `${rootDir}/coeus/.venv/bin/python`,
    atlas: `${rootDir}/atlas/.venv/bin/python`,
    iapetus: `${rootDir}/iapetus/.venv/bin/python`,
    talos: `${rootDir}/talos/.venv/bin/python`,
  }
}
