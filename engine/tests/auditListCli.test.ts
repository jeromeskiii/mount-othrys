import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AuditTrail } from '../src/storage/AuditTrail'

describe('audit list command', () => {
  it('prints correlation IDs and filters by exact correlation or run', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-audit-list-'))
    const trail = new AuditTrail(root)
    await trail.append({ subject: 'run_a', action: 'run.started', operator: 'cli', correlationId: 'corr_a' })
    await trail.append({ subject: 'run_a', action: 'run.completed', operator: 'cli', correlationId: 'corr_a' })
    await trail.append({ subject: 'run_b', action: 'run.started', operator: 'agent', correlationId: 'corr_b' })

    const run = (...args: string[]) => execFileSync('node', ['dist/cli.js', 'audit', 'list', '--workdir', root, ...args], { encoding: 'utf8' })
    expect(run()).toContain('corr_a')
    expect(run()).toContain('corr_b')
    const filtered = JSON.parse(run('--correlation', 'corr_a', '--json'))
    expect(filtered).toHaveLength(2)
    expect(filtered.every((entry: { subject: string; correlationId: string }) => entry.subject === 'run_a' && entry.correlationId === 'corr_a')).toBe(true)
    expect(JSON.parse(run('--run', 'run_b', '--json'))).toMatchObject([{ subject: 'run_b', correlationId: 'corr_b' }])
    expect(JSON.parse(run('--correlation', 'missing', '--json'))).toEqual([])
  })

  it('refuses to list a damaged trail instead of showing only its readable prefix', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-audit-list-'))
    const trail = new AuditTrail(root)
    await trail.append({ subject: 'run_a', action: 'run.started', operator: 'cli', correlationId: 'corr_a' })
    const raw = await readFile(trail.path, 'utf8')
    await writeFile(trail.path, raw + 'not json\n')

    const result = spawnSync('node', ['dist/cli.js', 'audit', 'list', '--workdir', root], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('audit trail is broken at entry 1')
  })
})