import { constants } from 'node:fs'
import { access, readdir, realpath } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { discoverVerificationCommands } from './verifier.js'

const DETECTED_FILES = [
  'package.json', 'pyproject.toml', 'Cargo.toml', 'Makefile',
  '.env', '.suit/policy.yaml',
] as const
const LOCKFILES = new Set([
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'uv.lock',
  'poetry.lock', 'Cargo.lock', 'bun.lock', 'bun.lockb',
])

export interface TargetSurvey {
  workdir: string
  capturedAt: string
  status: 'ready' | 'blocked' | 'no_checks'
  /** Names only. The survey does not read .env content or print script bodies. */
  detectedFiles: string[]
  lockfiles: string[]
  checks: Array<{ name: string; argv: string[] }>
  tools: Array<{ name: string; available: boolean }>
  rulingFiles: number
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function entries(path: string): Promise<string[]> {
  try {
    return await readdir(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function onPath(executable: string, path: string): Promise<boolean> {
  for (const directory of path.split(delimiter).filter(Boolean)) {
    try {
      await access(join(directory, executable), constants.X_OK)
      return true
    } catch (error) {
      if (['ENOENT', 'EACCES', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) continue
      throw error
    }
  }
  return false
}

/** Read-only target census; never invokes build scripts, providers, or Git hooks. */
export async function surveyTarget(
  workdir: string,
  options: { path?: string } = {},
): Promise<TargetSurvey> {
  const root = await realpath(workdir)
  const detectedFiles: string[] = []
  for (const name of DETECTED_FILES) {
    if (await exists(join(root, name))) detectedFiles.push(name)
  }
  const [topLevel, rulingEntries, checks] = await Promise.all([
    entries(root),
    entries(join(root, '.sisyphus', 'rulings')),
    discoverVerificationCommands(root),
  ])
  const lockfiles = topLevel.filter(name => LOCKFILES.has(name)).sort()
  const toolNames = [...new Set(checks.map(check => check.argv[0]).filter((name): name is string => Boolean(name)))].sort()
  const tools = await Promise.all(toolNames.map(async name => ({
    name, available: await onPath(name, options.path ?? process.env.PATH ?? ''),
  })))
  return {
    workdir: root,
    capturedAt: new Date().toISOString(),
    status: checks.length === 0 ? 'no_checks'
      : tools.some(tool => !tool.available) ? 'blocked' : 'ready',
    detectedFiles,
    lockfiles,
    checks,
    tools,
    rulingFiles: rulingEntries.filter(name => /^run_[0-9a-f-]+\.json$/.test(name)).length,
  }
}
