import { chmod, mkdtemp, mkdir, symlink, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TITAN_REGISTRY } from '../src/modes/registry'
import { TitanMode } from '../src/modes/types'
import { validateTaskGrant, type TaskGrant } from '../src/workflow/TaskGrant'
import { WorkflowRunner } from '../src/workflow/runner'
import { FileRunJournal } from '../src/storage/RunJournal'
import { FileRulingRegister } from '../src/storage/RulingRegister'
import { buildTitanInvocation, spawnPythonTitan } from '../src/adapters/python-bridge'
import type { TitanAdapter, TitanInput } from '../src/adapters/types'

function grant(tools: TaskGrant['tools'] = ['read'], writePaths: string[] = []): TaskGrant {
  return { tools, writePaths, reason: 'inspect target', expiresAt: new Date(Date.now() + 120_000).toISOString() }
}

describe('temporary task grants', () => {
  it('rejects expired, overlong, out-of-scope, and symlink-escaping grants', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-grant-'))
    const outside = await mkdtemp(join(tmpdir(), 'othrys-grant-outside-'))
    await mkdir(join(workdir, '.sisyphus'))
    await mkdir(join(workdir, 'src'))
    await symlink(outside, join(workdir, 'escape'))
    const talos = TITAN_REGISTRY.talos
    await expect(validateTaskGrant(grant(['read'], ['src']), talos, workdir))
      .resolves.toMatchObject({ tools: ['read'], writePaths: ['src'] })
    await expect(validateTaskGrant(grant(['bash'], ['../elsewhere']), talos, workdir))
      .rejects.toThrow('relative directories')
    await expect(validateTaskGrant(grant(['read'], ['escape']), talos, workdir))
      .rejects.toThrow('exceeds')
    await expect(validateTaskGrant(grant(['bash']), TITAN_REGISTRY.coeus, workdir))
      .rejects.toThrow('subset')
    await expect(validateTaskGrant({ ...grant(), expiresAt: new Date(Date.now() - 1).toISOString() }, talos, workdir))
      .rejects.toThrow('expiry')
    await expect(validateTaskGrant({ ...grant(), expiresAt: new Date(Date.now() + 700_000).toISOString() }, talos, workdir))
      .rejects.toThrow('expiry')
  })

  it('narrows the worker environment and OS sandbox write roots', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-grant-sandbox-'))
    await mkdir(join(workdir, 'src'))
    await mkdir(join(workdir, 'blocked'))
    const script = join(workdir, 'worker.sh')
    await writeFile(script, [
      '#!/bin/sh',
      'printf granted > src/yes',
      'printf denied > blocked/no 2>/dev/null',
      'printf \'{"output":"done","passed":true}\'',
    ].join('\n'))
    await chmod(script, 0o755)
    const taskGrant = await validateTaskGrant(grant(['bash', 'read'], ['src']), TITAN_REGISTRY.talos, workdir)
    const titan = { ...TITAN_REGISTRY.talos, pythonBinary: script }
    const input: TitanInput = { prompt: 'test', workdir, taskGrant }
    const invocation = buildTitanInvocation(titan, input, process.cwd(), {}, {})
    expect(invocation.env.OTHRYS_ALLOWED_TOOLS).toBe('bash,read')
    expect(invocation.env.OTHRYS_WRITABLE_PATHS).toBe('src')
    const result = await spawnPythonTitan(titan, input, process.cwd(), {}, {})
    expect(result.passed).toBe(true)
    await expect(access(join(workdir, 'src', 'yes'))).resolves.toBeUndefined()
    await expect(access(join(workdir, 'blocked', 'no'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('binds a grant to one run and rejects missing or widened retry grants before execution', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-grant-run-'))
    await mkdir(join(workdir, 'src'))
    const journal = new FileRunJournal(workdir)
    let calls = 0
    const adapter: TitanAdapter = {
      name: 'talos', mode: TitanMode.TALOS,
      async execute(input) {
        calls++
        expect(input.taskGrant?.tools).toEqual(['read'])
        return { output: 'answer', metadata: {}, passed: true, status: 'completed', checks: [] }
      },
    }
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), {
      rootDir: process.cwd(), workdir, journal,
    })
    const scope = { tools: ['read'] as TaskGrant['tools'], writePaths: [] }
    const first = await runner.run('probe', { rootDir: process.cwd(), workdir, taskGrant: grant() })
    expect(first.status).toBe('completed')
    expect(first.metadata.taskGrant).toMatchObject(scope)
    expect((await journal.get(String(first.metadata.runId)))?.metadata?.taskGrant).toMatchObject(scope)
    const without = await runner.run('probe', { rootDir: process.cwd(), workdir, retryGrantScope: scope })
    expect(without.status).toBe('failed')
    expect(without.verification.checks[0]?.name).toBe('task-grant')
    expect((await new FileRulingRegister(workdir).get(String(without.metadata.runId)))?.verdict).toBe('failed')
    const wider = await runner.run('probe', {
      rootDir: process.cwd(), workdir, retryGrantScope: scope,
      taskGrant: grant(['read', 'write'], ['src']),
    })
    expect(wider.status).toBe('failed')
    expect(calls).toBe(1)
  })

  // gstack-timing-ok: a 250ms grant against a 500ms worker is the expiry under test.
  it('cancels the worker when the grant expires before a successful reply', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-grant-expiry-'))
    const adapter: TitanAdapter = {
      name: 'talos', mode: TitanMode.TALOS,
      async execute() {
        await new Promise(resolve => setTimeout(resolve, 500))
        return { output: 'late answer', metadata: {}, passed: true, status: 'completed', checks: [] }
      },
    }
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), { rootDir: process.cwd() })
    const expired = await runner.run('probe', {
      rootDir: process.cwd(), workdir,
      taskGrant: { ...grant(), expiresAt: new Date(Date.now() + 250).toISOString() },
    })
    expect(expired.status).toBe('failed')
    expect(expired.verification.passed).toBe(false)
    expect(expired.metadata.cancelled).toBe(true)
  })
})
