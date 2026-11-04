import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * `audit-verify` is how an operator tells an intact trail from a tampered
 * one. It has to exit non-zero on a break and name what broke.
 */
describe('audit-verify command', () => {
  it('reports an intact trail and exits zero', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-audit-cli-'))
    const trail = join(root, '.sisyphus', 'audit.jsonl')

    const { AuditTrail } = await import('../src/storage/AuditTrail')
    const audit = new AuditTrail(root)
    await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    await audit.append({ subject: 'b', action: 'run.completed', operator: 'cli' })

    const output = execFileSync(
      'node',
      ['dist/cli.js', 'audit-verify', '--workdir', root],
      { encoding: 'utf8', stdio: 'pipe' },
    )

    expect(output).toContain('audit trail verified: 2 entries')
    expect(trail).toContain('.sisyphus')
  })

  it('exits non-zero and names the break when a record is edited', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-audit-cli-'))
    const { AuditTrail } = await import('../src/storage/AuditTrail')
    const audit = new AuditTrail(root)
    await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    await audit.append({ subject: 'b', action: 'run.completed', operator: 'cli' })

    const file = join(root, '.sisyphus', 'audit.jsonl')
    const raw = await readFile(file, 'utf8')
    await writeFile(file, raw.replace('"subject":"b"', '"subject":"x"'), 'utf8')

    let failed = false
    let stderr = ''
    try {
      execFileSync('node', ['dist/cli.js', 'audit-verify', '--workdir', root], {
        encoding: 'utf8',
        stdio: 'pipe',
      })
    } catch (error) {
      failed = true
      stderr = String((error as { stderr?: Buffer }).stderr ?? '')
    }

    expect(failed, 'a tampered trail must exit non-zero').toBe(true)
    expect(stderr).toContain('audit trail is broken at entry 1')
  })
})
