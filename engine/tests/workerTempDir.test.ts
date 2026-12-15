import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildTitanInvocation, spawnPythonTitan, workerTempDirectory, workerWriteRoots } from '../src/adapters/python-bridge'
import { TITAN_REGISTRY } from '../src/modes/registry'
import type { TitanConfig } from '../src/modes/types'
import type { TitanInput } from '../src/adapters/types'

function isolationAvailable(): boolean {
  if (process.platform === 'darwin') return existsSync('/usr/bin/sandbox-exec')
  if (process.platform === 'linux') {
    return ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'].some(existsSync)
  }
  return false
}

describe('per-run worker TMPDIR', () => {
  it('names one run-scoped directory under .sisyphus/tmp and exports it', () => {
    const workdir = '/work/project'
    const input: TitanInput = { prompt: 'inspect', workdir, correlationId: 'corr_run_abc' }
    const invocation = buildTitanInvocation(TITAN_REGISTRY.talos, input, '/repo', {}, {}, { provider: 'humanizer' })

    expect(workerTempDirectory(workdir, 'corr_run_abc')).toBe(join(workdir, '.sisyphus', 'tmp', 'run_corr_run_abc'))
    expect(invocation.env.TMPDIR).toBe(join(workdir, '.sisyphus', 'tmp', 'run_corr_run_abc'))
  })

  it('sanitizes a correlation id instead of letting it name a path outside the run', () => {
    const path = workerTempDirectory('/work', '../../escape')
    expect(path).toBe(join('/work', '.sisyphus', 'tmp', 'run_.._.._escape'))
    expect(path.startsWith(join('/work', '.sisyphus', 'tmp', 'run_'))).toBe(true)
  })

  it('grants the temp root as the only extra write root for a task grant', () => {
    const input: TitanInput = {
      prompt: 'inspect',
      workdir: '/work',
      correlationId: 'corr_x',
      taskGrant: { tools: ['read'], writePaths: ['src'], reason: 'probe', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    }
    expect(workerWriteRoots(TITAN_REGISTRY.talos, input, '.sisyphus/tmp/run_corr_x')).toEqual([
      'src', '.sisyphus/tmp/run_corr_x',
    ])
  })

  it('writes through the sandbox into TMPDIR and removes the run directory on settle', async () => {
    if (!isolationAvailable()) return
    const root = mkdtempSync(join(tmpdir(), 'othrys-worker-tmp-'))
    const workdir = join(root, 'project')
    mkdirSync(workdir, { recursive: true })
    // The module lives inside the workdir: bwrap mounts a tmpfs over /tmp, so
    // a module beside the temp root would be invisible inside the sandbox.
    writeFileSync(join(workdir, 'faketitan.py'), [
      'import json, os, pathlib',
      'target = pathlib.Path(os.environ["TMPDIR"]) / "probe.txt"',
      'target.write_text("written")',
      'print(json.dumps({"output": str(target), "passed": True}))',
    ].join('\n'))
    const titan: TitanConfig = {
      ...TITAN_REGISTRY.talos,
      name: 'faketitan',
      pythonModule: 'faketitan',
      pythonBinary: process.env.OTHRYS_PYTHON ?? 'python3',
      writablePaths: ['.'],
    }
    const tmp = workerTempDirectory(workdir, 'corr_spawn')
    try {
      const result = await spawnPythonTitan(titan, {
        prompt: 'write', workdir, correlationId: 'corr_spawn',
      }, root, {}, {}, { provider: 'humanizer', timeoutSeconds: 60 })
      expect(result.passed, `${result.output}\n${String(result.metadata?.stderr ?? '')}`).toBe(true)
      expect(result.output).toBe(join(tmp, 'probe.txt'))
      expect(existsSync(tmp)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})
