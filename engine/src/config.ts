import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'

export interface EngineConfig {
  rootDir: string
  defaultModel: string
  apiKeys: Record<string, string>
  pythonVenvs: Record<string, string>
  thinkingBudget: number
  maxTokens: number
  timeout: number
}

const DEFAULT_CONFIG: EngineConfig = {
  rootDir: resolve(import.meta.dirname, '../../'),
  defaultModel: 'claude-sonnet-4-5',
  apiKeys: {},
  pythonVenvs: {},
  thinkingBudget: 32_000,
  maxTokens: 64_000,
  timeout: 600,
}

/**
 * Where persisted engine settings live, relative to the repository root (D-9).
 *
 * The surface was previously inert: `loadConfig` accepted overrides no caller
 * ever supplied and nothing wrote a file, so every documented knob silently
 * reverted to its default. Settings now round-trip through this path.
 */
export const CONFIG_DIR_NAME = '.othrys'
export const CONFIG_FILE_NAME = 'config.json'

export function configPath(rootDir: string): string {
  return resolve(rootDir, CONFIG_DIR_NAME, CONFIG_FILE_NAME)
}

const NUMERIC_KEYS = ['thinkingBudget', 'maxTokens', 'timeout'] as const

function coerce(raw: unknown): Partial<EngineConfig> {
  if (typeof raw !== 'object' || raw === null) {
    return {}
  }
  const value = raw as Record<string, unknown>
  const out: Partial<EngineConfig> = {}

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
 * The file can hold API keys, so it is created with owner-only permissions and
 * its directory with owner-only traversal.
 */
export function writeConfigFile(rootDir: string, patch: Partial<EngineConfig>): string {
  const file = configPath(rootDir)
  const dir = dirname(file)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  const merged = { ...readConfigFile(rootDir), ...coerce(patch) }
  writeFileSync(file, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 })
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