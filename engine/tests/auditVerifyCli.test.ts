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
    const baseDir = await mkdtemp(join(tmpdir(), 'othrys-audit-checkpoint-'))
    const trail = join(root, '.sisyphus', 'audit.jsonl')

    const { AuditTrail } = await import('../src/storage/AuditTrail')
    const { AuditCheckpoint } = await import('../src/storage/AuditCheckpoint')
    const audit = new AuditTrail(root, new AuditCheckpoint(root, { baseDir }))
    await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    await audit.append({ subject: 'b', action: 'run.completed', operator: 'cli' })

    const output = execFileSync(
      'node',
      ['dist/cli.js', 'audit-verify', '--workdir', root],
      { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, OTHRYS_AUDIT_CHECKPOINT_DIR: baseDir } },
    )

    expect(output).toContain('audit trail verified: 2 entries')
    expect(trail).toContain('.sisyphus')
  })

  it('exits non-zero when a non-empty trail has no checkpoint', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-audit-cli-'))
    const emptyCheckpointDir = await mkdtemp(join(tmpdir(), 'othrys-audit-empty-'))
    const { AuditTrail } = await import('../src/storage/AuditTrail')
    const audit = new AuditTrail(root)
    await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })

    let failed = false
    let stderr = ''
    try {
      execFileSync('node', ['dist/cli.js', 'audit-verify', '--workdir', root], {
        encoding: 'utf8',
        stdio: 'pipe',
        env: { ...process.env, OTHRYS_AUDIT_CHECKPOINT_DIR: emptyCheckpointDir },
      })
    } catch (error) {
      failed = true
      stderr = String((error as { stderr?: Buffer }).stderr ?? '')
    }

    expect(failed, 'a non-empty trail without a checkpoint must exit non-zero').toBe(true)
    expect(stderr).toContain('checkpoint is missing')
    expect(stderr).toContain('truncation has no independent record')
  })

  it('exits non-zero when the checkpoint has not copied the trail tail', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-audit-cli-'))
    const baseDir = await mkdtemp(join(tmpdir(), 'othrys-audit-checkpoint-'))
    const { AuditTrail } = await import('../src/storage/AuditTrail')
    const { AuditCheckpoint } = await import('../src/storage/AuditCheckpoint')
    const withCheckpoint = new AuditTrail(root, new AuditCheckpoint(root, { baseDir }))
    await withCheckpoint.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    const withoutCheckpoint = new AuditTrail(root)
    await withoutCheckpoint.append({ subject: 'b', action: 'run.completed', operator: 'cli' })

    let failed = false
    let stderr = ''
    try {
      execFileSync('node', ['dist/cli.js', 'audit-verify', '--workdir', root], {
        encoding: 'utf8',
        stdio: 'pipe',
        env: { ...process.env, OTHRYS_AUDIT_CHECKPOINT_DIR: baseDir },
      })
    } catch (error) {
      failed = true
      stderr = String((error as { stderr?: Buffer }).stderr ?? '')
    }

    expect(failed, 'a checkpoint that lags the trail must exit non-zero').toBe(true)
    expect(stderr).toContain('checkpoint holds 1 of 2 entries')
    expect(stderr).toContain('unanchored tail')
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

  it('exits non-zero when the trail diverges from the checkpoint outside the workdir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-audit-cli-'))
    const baseDir = await mkdtemp(join(tmpdir(), 'othrys-checkpoint-store-'))

    const { AuditTrail, hashAuditEntry } = await import('../src/storage/AuditTrail')
    const { AuditCheckpoint } = await import('../src/storage/AuditCheckpoint')
    const checkpoint = new AuditCheckpoint(root, { baseDir })
    const audit = new AuditTrail(root, checkpoint)
    const first = await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    const second = await audit.append({ subject: 'b', action: 'run.completed', operator: 'cli' })

    // Replace the trail with a self-consistent chain that says something else.
    const rewritten = [
      {
        subject: first.subject,
        action: first.action,
        operator: first.operator,
        correlationId: first.correlationId,
        at: first.at,
        previousHash: 'genesis',
      },
      {
        subject: 'x',
        action: 'run.completed',
        operator: 'cli',
        correlationId: 'x',
        at: second.at,
        previousHash: '',
      },
    ]
    rewritten[1].previousHash = hashAuditEntry(rewritten[0])
    const lines = rewritten
      .map(entry => JSON.stringify({ ...entry, hash: hashAuditEntry(entry) }))
      .join('\n')
    await writeFile(join(root, '.sisyphus', 'audit.jsonl'), `${lines}\n`, 'utf8')

    let failed = false
    let stderr = ''
    try {
      execFileSync('node', ['dist/cli.js', 'audit-verify', '--workdir', root], {
        encoding: 'utf8',
        stdio: 'pipe',
        env: { ...process.env, OTHRYS_AUDIT_CHECKPOINT_DIR: baseDir },
      })
    } catch (error) {
      failed = true
      stderr = String((error as { stderr?: Buffer }).stderr ?? '')
    }

    expect(failed, 'a rewritten trail must exit non-zero').toBe(true)
    expect(stderr).toContain('diverges from the checkpoint at entry 1')
  })
})
