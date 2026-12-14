import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { WorkflowRunner, workflowSucceeded } from '../src/workflow/runner'
import { FileRunJournal } from '../src/storage/RunJournal'
import { FileRulingRegister } from '../src/storage/RulingRegister'
import { TITAN_AUTONOMY_CEILINGS } from '../src/workflow/AutonomyPolicy'
import { TitanMode } from '../src/modes/types'
import type { TitanAdapter } from '../src/adapters/types'

function fixture() {
  let calls = 0
  const adapter: TitanAdapter = {
    name: 'Talos', mode: TitanMode.TALOS,
    async execute() {
      calls += 1
      return { output: 'answer', metadata: {}, passed: true, status: 'completed', checks: [] }
    },
  }
  return { adapter, calls: () => calls }
}

describe('explicit autonomy phases', () => {
  it('shadows a request without calling a worker or target checks', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-shadow-phase-'))
    const journal = new FileRunJournal(workdir)
    const { adapter, calls } = fixture()
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), {
      rootDir: workdir, workdir, journal,
    })
    const result = await runner.run('probe', { rootDir: workdir, workdir, autonomyPhase: 'shadow' })
    expect(calls()).toBe(0)
    expect(result.status).toBe('intermediate')
    expect(result.metadata.autonomyPhase).toBe('shadow')
    expect(workflowSucceeded(result)).toBe(false)
    expect((await journal.get(String(result.metadata.runId)))?.status).toBe('intermediate')
    expect((await new FileRulingRegister(workdir).get(String(result.metadata.runId)))?.verdict).toBe('intermediate')
  })

  it('rejects incompatible shadow verification without running target code', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-shadow-phase-'))
    const { adapter, calls } = fixture()
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), { rootDir: workdir })
    const result = await runner.run('probe', {
      rootDir: workdir, workdir, autonomyPhase: 'shadow', verifyCommands: ['python3 --version'],
    })
    expect(result.status).toBe('failed')
    expect(calls()).toBe(0)
  })

  it('rejects supervised runs without requested checks or with dry-run', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-supervised-'))
    const { adapter, calls } = fixture()
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), { rootDir: workdir })
    for (const opts of [
      { autonomyPhase: 'supervised' as const },
      { autonomyPhase: 'supervised' as const, dryRun: true, verifyTarget: true },
    ]) {
      const result = await runner.run('probe', { rootDir: workdir, workdir, ...opts })
      expect(result.status).toBe('failed')
      expect(workflowSucceeded(result)).toBe(false)
    }
    expect(calls()).toBe(0)
  })

  it('requires a target check to pass before a supervised run passes', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-supervised-'))
    const { adapter, calls } = fixture()
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), { rootDir: process.cwd() })
    const result = await runner.run('probe', {
      rootDir: process.cwd(), workdir,
      autonomyPhase: 'supervised',
      verifyCommands: ['python3 --version'],
    })
    expect(calls()).toBe(1)
    expect(result.status).toBe('completed')
    expect(result.metadata.autonomyPhase).toBe('supervised')
    expect(workflowSucceeded(result)).toBe(true)
    expect(result.verification.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'custom-1', status: 'passed' }),
    ]))
  })

  it('does not approve a supervised run when no checks are discovered', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-supervised-'))
    const { adapter, calls } = fixture()
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), { rootDir: process.cwd() })
    const result = await runner.run('probe', {
      rootDir: process.cwd(), workdir, autonomyPhase: 'supervised', verifyTarget: true,
    })
    expect(calls()).toBe(1)
    expect(result.status).toBe('failed')
    expect(result.verification.checks).toEqual([
      expect.objectContaining({ name: 'verification', status: 'failed' }),
    ])
    expect(workflowSucceeded(result)).toBe(false)
  })

  it('enforces an installation ceiling before worker spawn across routed and replay paths', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-autonomy-cap-'))
    await mkdir(join(workdir, '.suit'))
    await writeFile(join(workdir, '.suit', 'policy.yaml'), 'titan_autonomy_ceiling:\n  talos: autonomous\n')
    const journal = new FileRunJournal(workdir)
    const { adapter, calls } = fixture()
    const ceilings = { ...TITAN_AUTONOMY_CEILINGS, [TitanMode.TALOS]: 'supervised' as const }
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), {
      rootDir: process.cwd(), workdir, journal, autonomyCeilings: ceilings,
    })
    for (const options of [
      { rootDir: process.cwd(), workdir },
      { rootDir: process.cwd(), workdir, autonomyPhase: 'autonomous' as const },
      {
        rootDir: process.cwd(), workdir, titanOverride: 'talos',
        autonomyPhase: 'autonomous' as const,
        // A per-run policy cannot replace the constructor's installation map.
        autonomyCeilings: TITAN_AUTONOMY_CEILINGS,
      },
    ]) {
      const result = await runner.run('probe', options)
      const id = String(result.metadata.runId)
      expect(result.status).toBe('failed')
      expect(result.metadata.autonomyCeiling).toBe('supervised')
      expect(result.verification.checks).toEqual([
        expect.objectContaining({ name: 'autonomy', status: 'failed', passed: false }),
      ])
      expect(workflowSucceeded(result)).toBe(false)
      expect((await journal.get(id))?.status).toBe('failed')
      expect((await new FileRulingRegister(workdir).get(id))?.reason).toBe('autonomy_denied')
    }
    expect(calls()).toBe(0)
  })

  it('permits lower phases and requires verification at a supervised ceiling', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'othrys-autonomy-cap-'))
    const { adapter, calls } = fixture()
    const ceilings = { ...TITAN_AUTONOMY_CEILINGS, [TitanMode.TALOS]: 'supervised' as const }
    const runner = new WorkflowRunner(new Map([[TitanMode.TALOS, adapter]]), {
      rootDir: process.cwd(), autonomyCeilings: ceilings,
    })
    const shadow = await runner.run('probe', { rootDir: process.cwd(), workdir, autonomyPhase: 'shadow' })
    expect(shadow.status).toBe('intermediate')
    const supervised = await runner.run('probe', {
      rootDir: process.cwd(), workdir, autonomyPhase: 'supervised',
      verifyCommands: ['python3 --version'],
    })
    expect(supervised.status).toBe('completed')
    expect(calls()).toBe(1)
  })
})
