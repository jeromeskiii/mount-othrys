import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { PYTHON_TOOLS, type PythonTool, type TitanConfig } from '../modes/types.js'

export interface TaskGrant {
  tools: PythonTool[]
  writePaths: string[]
  expiresAt: string
  reason: string
}

export interface EffectiveTaskGrant extends TaskGrant {
  tools: PythonTool[]
  writePaths: string[]
}

/** Only narrows the installation's registry scope; never adds a tool or root. */
export async function validateTaskGrant(
  grant: TaskGrant,
  titan: TitanConfig,
  workdir: string,
  now = Date.now(),
): Promise<EffectiveTaskGrant> {
  if (titan.adapterType !== 'python') throw new Error('Task grants require a Python Titan')
  if (!grant.reason?.trim() || grant.reason.length > 200) throw new Error('Task grant needs a short reason')
  const deadline = Date.parse(grant.expiresAt)
  if (!Number.isFinite(deadline) || deadline <= now || deadline - now > 600_000) {
    throw new Error('Task grant expiry must be within the next 600 seconds')
  }
  if (!Array.isArray(grant.tools) || grant.tools.length === 0
    || grant.tools.length > PYTHON_TOOLS.length
    || grant.tools.some(tool => !PYTHON_TOOLS.includes(tool) || !titan.pythonTools.includes(tool))) {
    throw new Error('Task grant tools must be a nonempty subset of the Titan scope')
  }
  if (!Array.isArray(grant.writePaths) || grant.writePaths.length > 16) {
    throw new Error('Task grant accepts at most 16 write roots')
  }
  const root = await realpath(workdir)
  const roots = await Promise.all(titan.writablePaths.map(async path => {
    const candidate = resolve(root, path)
    try {
      return await realpath(candidate)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return candidate
      throw error
    }
  }))
  const writePaths: string[] = []
  for (const path of grant.writePaths) {
    if (typeof path !== 'string' || !path || /[,\0-\x1f]/.test(path)
      || isAbsolute(path) || path.split(/[\\/]/).includes('..')) {
      throw new Error('Task grant write paths must be relative directories without traversal')
    }
    const candidate = resolve(root, path)
    const entry = await stat(candidate)
    if (!entry.isDirectory()) throw new Error('Task grant write paths must exist as directories')
    const canonical = await realpath(candidate)
    const within = (base: string): boolean => canonical === base || canonical.startsWith(base + sep)
    if (!within(root) || !roots.some(within)) throw new Error('Task grant write path exceeds the Titan scope')
    const normalized = relative(root, canonical) || '.'
    if (normalized.includes(',')) throw new Error('Task grant write path cannot contain a comma')
    writePaths.push(normalized)
  }
  return {
    tools: [...new Set(grant.tools)].sort() as PythonTool[],
    writePaths: [...new Set(writePaths)].sort(),
    expiresAt: grant.expiresAt,
    reason: grant.reason.trim(),
  }
}
