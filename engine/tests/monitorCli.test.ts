import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { FileRunJournal, createRunId } from '../src/storage/RunJournal'
import { FileRulingRegister, createRuling } from '../src/storage/RulingRegister'
import { TitanMode, WorkflowPhase, type WorkflowResult } from '../src/modes/types'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const wrapper = join(root, 'bin', 'mount-othrys')

describe('operator run monitor', () => {
  it('reports not_run for an empty workdir and lists no escalations', () => {
    const workdir = mkdtempSync(join(tmpdir(), 'othrys-monitor-cli-'))
    const monitor = spawnSync(wrapper, [
      'runs', 'monitor', '--workdir', workdir, '--rate', '1', '--json',
    ], { encoding: 'utf8' })
    expect(monitor.status).toBe(2)
    expect(JSON.parse(monitor.stdout)).toMatchObject({
      status: 'not_run', audit: { audited: 0, status: 'not_run' }, newAlerts: [],
    })
    const inbox = spawnSync(wrapper, ['runs', 'escalations', '--workdir', workdir, '--json'], {
      encoding: 'utf8',
    })
    expect(inbox.status).toBe(0)
    expect(JSON.parse(inbox.stdout)).toEqual([])
  })

  it('routes a policy-refusal alert into an operator-owned inbox without changing its ruling', async () => {
    const workdir = mkdtempSync(join(tmpdir(), 'othrys-monitor-cli-'))
    const home = mkdtempSync(join(tmpdir(), 'othrys-monitor-home-'))
    const id = createRunId()
    const correlationId = `corr_${id}`
    const now = new Date().toISOString()
    const result: WorkflowResult = {
      mode: TitanMode.TALOS, phase: WorkflowPhase.EXECUTE,
      output: 'sensitive answer', metadata: { correlationId },
      status: 'needs_review',
      verification: { passed: false, checks: [{ name: 'policy', passed: false, detail: 'refused' }] },
    }
    const journal = new FileRunJournal(workdir)
    await journal.start({
      id, correlationId, prompt: 'sensitive prompt', mode: 'talos',
      phase: WorkflowPhase.EXECUTE, status: 'running', startedAt: now, updatedAt: now,
    })
    await journal.complete(id, {
      status: 'needs_review', output: result.output, metadata: { correlationId, rulingRequired: true },
      verification: result.verification,
    })
    const ruling = new FileRulingRegister(workdir)
    await ruling.record(createRuling(id, result))
    const env = { ...process.env, HOME: home }
    const monitored = spawnSync(wrapper, [
      'runs', 'monitor', '--workdir', workdir, '--rate', '0', '--json',
    ], { encoding: 'utf8', env })
    expect(monitored.status).toBe(1)
    const report = JSON.parse(monitored.stdout)
    expect(report.status).toBe('escalated')
    expect(report.newAlerts).toEqual([expect.objectContaining({ runId: id, code: 'needs_review' })])
    expect(report.alertDirectory.startsWith(realpathSync(home))).toBe(true)
    expect(monitored.stdout).not.toMatch(/sensitive prompt|sensitive answer/)
    const listed = spawnSync(wrapper, ['runs', 'escalations', '--workdir', workdir, '--json'], {
      encoding: 'utf8', env,
    })
    expect(listed.status).toBe(0)
    expect(JSON.parse(listed.stdout)).toEqual(report.newAlerts)
    expect((await journal.get(id))?.status).toBe('needs_review')
    expect((await ruling.get(id))?.verdict).toBe('needs_review')

    const ack = spawnSync(wrapper, [
      'runs', 'escalations', 'ack', id, 'needs_review', '--reason', 'Reviewed by operator',
      '--workdir', workdir, '--json',
    ], { encoding: 'utf8', env })
    expect(ack.status, ack.stderr).toBe(0)
    expect(JSON.parse(ack.stdout)).toMatchObject({
      runId: id, code: 'needs_review', acknowledgement: { reason: 'Reviewed by operator' },
    })
    const repeated = spawnSync(wrapper, [
      'runs', 'monitor', '--workdir', workdir, '--rate', '1', '--json',
    ], { encoding: 'utf8', env })
    expect(repeated.status).toBe(0)
    expect(JSON.parse(repeated.stdout)).toMatchObject({ status: 'acknowledged', newAlerts: [], existingAlerts: 0 })
    const after = spawnSync(wrapper, ['runs', 'escalations', '--workdir', workdir, '--json'], {
      encoding: 'utf8', env,
    })
    expect(JSON.parse(after.stdout)).toMatchObject([
      { runId: id, acknowledgement: { reason: 'Reviewed by operator' } },
    ])
  })

  it('watches in a separate process and exits cleanly when stopped', async () => {
    const workdir = mkdtempSync(join(tmpdir(), 'othrys-monitor-watch-'))
    const child = spawn(wrapper, [
      'runs', 'monitor', '--watch', '--interval-seconds', '1',
      '--workdir', workdir, '--json',
    ], { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        rejectExit(new Error('Monitor did not emit two passes'))
      }, 6_000)
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString()
        if (output.split('\n').length >= 3) child.kill('SIGTERM')
      })
      child.on('error', error => { clearTimeout(timer); rejectExit(error) })
      child.on('exit', code => { clearTimeout(timer); resolveExit(code) })
    })
    expect(exitCode).toBe(0)
    expect(output.trim().split('\n').map(line => JSON.parse(line).status)).toEqual([
      'not_run', 'not_run',
    ])
  })

  it('clears a watch process exit status after its active alert is acknowledged', async () => {
    const workdir = mkdtempSync(join(tmpdir(), 'othrys-monitor-watch-'))
    const home = mkdtempSync(join(tmpdir(), 'othrys-monitor-home-'))
    const id = createRunId()
    const now = new Date().toISOString()
    await new FileRunJournal(workdir).start({
      id, prompt: 'private prompt', mode: 'talos', phase: WorkflowPhase.EXECUTE,
      status: 'needs_review', startedAt: now, updatedAt: now,
    })
    const env = { ...process.env, HOME: home }
    const child = spawn(wrapper, [
      'runs', 'monitor', '--watch', '--interval-seconds', '1',
      '--workdir', workdir, '--rate', '0', '--json',
    ], { stdio: ['ignore', 'pipe', 'pipe'], env })
    const statuses: string[] = []
    let pending = ''
    const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        rejectExit(new Error(`Monitor did not recover after acknowledgement: ${statuses}`))
      }, 6_000)
      child.stdout.on('data', (chunk: Buffer) => {
        pending += chunk.toString()
        while (pending.includes('\n')) {
          const end = pending.indexOf('\n')
          const line = pending.slice(0, end)
          pending = pending.slice(end + 1)
          const status = JSON.parse(line).status as string
          statuses.push(status)
          if (statuses.length === 1) {
            const ack = spawnSync(wrapper, [
              'runs', 'escalations', 'ack', id, 'needs_review', '--reason', 'Reviewed',
              '--workdir', workdir,
            ], { encoding: 'utf8', env })
            if (ack.status !== 0) {
              child.kill('SIGKILL')
              clearTimeout(timer)
              rejectExit(new Error(ack.stderr))
            }
          }
          if (status === 'acknowledged') child.kill('SIGTERM')
        }
      })
      child.on('error', error => { clearTimeout(timer); rejectExit(error) })
      child.on('exit', code => { clearTimeout(timer); resolveExit(code) })
    })
    expect(statuses).toEqual(['escalated', 'acknowledged'])
    expect(exitCode).toBe(0)
  })
})
