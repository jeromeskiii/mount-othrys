import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  configPath,
  loadConfig,
  readConfigFile,
  resolveProviderModel,
  resolveThemisBackend,
  resolveVenvs,
  writeConfigFile,
} from '../src/config'

/**
 * D-9 regression coverage.
 *
 * The configuration surface was inert: `loadConfig` merged overrides that no
 * caller ever supplied, nothing wrote a file, and `--set-model` did not exist.
 * These tests pin that a setting written through the new surface survives a
 * process restart, which is the property the old surface could not provide.
 */

const created: string[] = []
const engineRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function scratchRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'othrys-config-'))
  created.push(dir)
  return dir
}

function runConfigWriter(root: string, key: string): Promise<void> {
  const configModule = join(engineRoot, 'dist', 'config.js')
  const script = [
    `import { writeConfigFile } from ${JSON.stringify(configModule)};`,
    `writeConfigFile(${JSON.stringify(root)}, { apiKeys: { ${JSON.stringify(key)}: 'present' } });`,
  ].join('\n')
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', script], { stdio: 'pipe' })
    let stderr = ''
    child.stderr.on('data', chunk => { stderr += chunk.toString() })
    child.on('error', reject)
    child.on('close', code => {
      if (code === 0) resolveResult()
      else reject(new Error(`config writer exited ${code}: ${stderr}`))
    })
  })
}

afterEach(() => {
  while (created.length) {
    rmSync(created.pop() as string, { recursive: true, force: true })
  }
})

describe('engine config persistence (D-9)', () => {
  it('returns pure defaults when nothing is persisted', () => {
    const root = scratchRoot()
    expect(loadConfig({ rootDir: root }).provider).toBe('openai')
    expect(loadConfig({ rootDir: root }).defaultModel).toBe('gpt-4o-mini')
  })

  it('round-trips a setting across independent loads', () => {
    const root = scratchRoot()
    writeConfigFile(root, { defaultModel: 'some-other-model' })

    // A fresh call stands in for a new process: no shared module state.
    const reloaded = loadConfig({ rootDir: root })
    expect(reloaded.defaultModel).toBe('some-other-model')
  })

  it('merges successive writes instead of replacing the file', () => {
    const root = scratchRoot()
    writeConfigFile(root, { defaultModel: 'first' })
    writeConfigFile(root, { timeout: 42 })

    const config = loadConfig({ rootDir: root })
    expect(config.defaultModel).toBe('first')
    expect(config.timeout).toBe(42)
  })

  it('still honours explicit caller overrides above the file', () => {
    const root = scratchRoot()
    writeConfigFile(root, { defaultModel: 'from-file' })
    expect(loadConfig({ rootDir: root, defaultModel: 'from-caller' }).defaultModel).toBe('from-caller')
  })

  it('persists pythonVenvs overrides', () => {
    const root = scratchRoot()
    writeConfigFile(root, { pythonVenvs: { talos: '/custom/talos/python' } })

    const config = loadConfig({ rootDir: root })
    expect(config.pythonVenvs.talos).toBe('/custom/talos/python')
    // The derived defaults remain available for everyone else.
    expect(config.pythonVenvs.atlas).toBeUndefined()
    expect(resolveVenvs(root).atlas).toContain('atlas/.venv/bin/python')
  })

  it('drops values that fail validation instead of persisting junk', () => {
    const root = scratchRoot()
    writeConfigFile(root, {
      timeout: -5 as unknown as number,
      maxTokens: Number.NaN as unknown as number,
      defaultModel: '   ' as string,
    })
    const config = loadConfig({ rootDir: root })
    expect(config.timeout).toBe(600)
    expect(config.maxTokens).toBe(16_000)
    expect(config.defaultModel).toBe('gpt-4o-mini')
  })

  it('ignores a corrupt config file rather than failing to start', () => {
    const root = scratchRoot()
    const dir = join(root, '.othrys')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'config.json'), '{ not json')
    expect(() => loadConfig({ rootDir: root })).not.toThrow()
    expect(loadConfig({ rootDir: root }).defaultModel).toBe('gpt-4o-mini')
  })

  it('creates the file with owner-only permissions because it can hold keys', () => {
    const root = scratchRoot()
    const file = writeConfigFile(root, { apiKeys: { default: 'sk-not-a-real-key' } })
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('keeps persisted keys readable by the loader but owner-only on disk', () => {
    const root = scratchRoot()
    writeConfigFile(root, { apiKeys: { default: 'sk-not-a-real-key' } })
    expect(readConfigFile(root).apiKeys?.default).toBe('sk-not-a-real-key')
    expect(statSync(configPath(root)).mode & 0o077).toBe(0o000)
  })

  it('repairs permissions when an existing config file is too broad', () => {
    const root = scratchRoot()
    const file = writeConfigFile(root, { defaultModel: 'first' })
    chmodSync(file, 0o644)

    writeConfigFile(root, { apiKeys: { default: 'sk-not-a-real-key' } })

    expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it(
    'serializes concurrent writes and never exposes a partial JSON file',
    { timeout: 60_000 },
    async () => {
    const root = scratchRoot()
    writeConfigFile(root, { defaultModel: 'first' })
    execFileSync('npm', ['run', 'build'], { cwd: engineRoot, stdio: 'pipe' })

    const lock = `${configPath(root)}.lock`
    writeFileSync(lock, 'held')
    const waitingWriter = runConfigWriter(root, 'waiting')
    await new Promise(resolveResult => setTimeout(resolveResult, 50))
    rmSync(lock)
    await waitingWriter

    await Promise.all(Array.from({ length: 8 }, (_, index) => runConfigWriter(root, `worker-${index}`)))
    const persisted = readConfigFile(root)
    expect(Object.keys(persisted.apiKeys ?? {})).toEqual(expect.arrayContaining([
      'waiting',
      ...Array.from({ length: 8 }, (_, index) => `worker-${index}`),
    ]))
    expect(() => JSON.parse(readFileSync(configPath(root), 'utf8'))).not.toThrow()
    expect(existsSync(`${configPath(root)}.lock`)).toBe(false)
  })

  it('stores the config outside any git-tracked path', () => {
    const root = scratchRoot()
    expect(configPath(root).replace(/\\/g, '/')).toContain('/.othrys/config.json')
  })

  it('persists the Themis backend independently of the Python provider', () => {
    const root = scratchRoot()
    writeConfigFile(root, {
      provider: 'anthropic',
      themisBackend: 'codex',
      themisModel: 'gpt-6-sol',
    })

    const config = loadConfig({ rootDir: root })
    expect(config.provider).toBe('anthropic')
    expect(config.themisBackend).toBe('codex')
    expect(config.themisModel).toBe('gpt-6-sol')
    expect(resolveThemisBackend(config)).toBe('codex')
  })

  it('keeps the old humanizer-to-Themis behaviour when the backend is unset', () => {
    const root = scratchRoot()
    writeConfigFile(root, { provider: 'humanizer' })

    const config = loadConfig({ rootDir: root })
    expect(config.themisBackend).toBeUndefined()
    expect(resolveThemisBackend(config)).toBe('humanizer')
    expect(resolveThemisBackend(loadConfig({ rootDir: root, provider: 'openai' }))).toBe('openai')
    expect(resolveThemisBackend(loadConfig({ rootDir: root, provider: 'anthropic' }))).toBe('anthropic')
    expect(resolveThemisBackend(loadConfig({ rootDir: root, provider: 'martllm' }))).toBe('martllm')
  })

  it('maps GPT model defaults away from the Anthropic API', () => {
    expect(resolveProviderModel('anthropic', 'gpt-4o-mini')).toBe('claude-opus-4-5')
    expect(resolveProviderModel('anthropic', 'codex-mini')).toBe('claude-opus-4-5')
    expect(resolveProviderModel('anthropic', 'claude-sonnet-4-5')).toBe('claude-sonnet-4-5')
    expect(resolveProviderModel('openai', 'gpt-4o-mini')).toBe('gpt-4o-mini')
  })

  it('drops an invalid Themis backend instead of persisting it', () => {
    const root = scratchRoot()
    const file = writeConfigFile(root, {
      themisBackend: 'not-a-backend' as unknown as 'codex',
    })

    expect(JSON.parse(readFileSync(file, 'utf8')).themisBackend).toBeUndefined()
    expect(loadConfig({ rootDir: root }).themisBackend).toBeUndefined()
  })
})
