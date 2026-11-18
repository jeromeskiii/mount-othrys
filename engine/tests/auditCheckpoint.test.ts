import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AuditTrail, hashAuditEntry } from '../src/storage/AuditTrail'
import { AuditCheckpoint, checkpointKey } from '../src/storage/AuditCheckpoint'

/**
 * The checkpoint holds a copy of the audit chain outside the target workdir.
 * The trail's own chain cannot tell a rewritten file from an untouched one,
 * because a rewritten file can carry a recomputed chain. The checkpoint can.
 */
async function fixture(): Promise<{
  root: string
  baseDir: string
  trail: AuditTrail
  checkpoint: AuditCheckpoint
}> {
  const root = await mkdtemp(join(tmpdir(), 'othrys-checkpoint-'))
  const baseDir = await mkdtemp(join(tmpdir(), 'othrys-checkpoint-store-'))
  const checkpoint = new AuditCheckpoint(root, { baseDir })
  return { root, baseDir, trail: new AuditTrail(root, checkpoint), checkpoint }
}

describe('audit checkpoint', () => {
  it('keeps the checkpoint outside the target workdir', async () => {
    const { root, checkpoint } = await fixture()

    expect(checkpoint.file.startsWith(root)).toBe(false)
    expect(checkpoint.directory).toContain(checkpointKey(root))
  })

  it('copies every appended entry into the checkpoint', async () => {
    const { trail, checkpoint } = await fixture()

    const first = await trail.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    const second = await trail.append({ subject: 'b', action: 'run.completed', operator: 'cli' })

    const entries = await checkpoint.read()
    expect(entries.map(entry => entry.hash)).toEqual([first.hash, second.hash])
  })

  it('seeds a checkpoint with entries from a legacy trail', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-checkpoint-legacy-'))
    const baseDir = await mkdtemp(join(tmpdir(), 'othrys-checkpoint-store-'))
    const legacyTrail = new AuditTrail(root)
    const first = await legacyTrail.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    const second = await legacyTrail.append({ subject: 'b', action: 'run.completed', operator: 'cli' })
    const checkpoint = new AuditCheckpoint(root, { baseDir })
    const upgradedTrail = new AuditTrail(root, checkpoint)
    const third = await upgradedTrail.append({ subject: 'c', action: 'run.completed', operator: 'cli' })

    const comparison = await checkpoint.compare(await upgradedTrail.read())

    expect(comparison.status).toBe('match')
    expect((await checkpoint.read()).map(entry => entry.hash)).toEqual([first.hash, second.hash, third.hash])
  })

  it('matches the trail it copied', async () => {
    const { trail, checkpoint } = await fixture()
    await trail.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    await trail.append({ subject: 'b', action: 'run.completed', operator: 'cli' })

    const comparison = await checkpoint.compare(await trail.read())

    expect(comparison.status).toBe('match')
    expect(comparison.entries).toBe(2)
  })

  it('reports no checkpoint when none was written', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-checkpoint-empty-'))
    const baseDir = await mkdtemp(join(tmpdir(), 'othrys-checkpoint-store-'))
    const trail = new AuditTrail(root)
    await trail.append({ subject: 'a', action: 'run.started', operator: 'cli' })

    const comparison = await new AuditCheckpoint(root, { baseDir }).compare(await trail.read())

    expect(comparison.status).toBe('missing')
  })

  it('detects a trail that was replaced and its chain recomputed', async () => {
    const { root, trail, checkpoint } = await fixture()
    const first = await trail.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    const second = await trail.append({ subject: 'b', action: 'run.completed', operator: 'cli' })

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

    const replacement = new AuditTrail(root)
    expect((await replacement.verify()).valid).toBe(true)

    const comparison = await checkpoint.compare(await replacement.read())
    expect(comparison.status).toBe('diverged')
    expect(comparison.index).toBe(1)
  })

  it('detects entries that were cut from the trail', async () => {
    const { root, trail, checkpoint } = await fixture()
    await trail.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    await trail.append({ subject: 'b', action: 'run.completed', operator: 'cli' })
    await trail.append({ subject: 'c', action: 'run.failed', operator: 'cli' })

    const file = join(root, '.sisyphus', 'audit.jsonl')
    const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean)
    await writeFile(file, `${lines[0]}\n`, 'utf8')

    const comparison = await checkpoint.compare(await new AuditTrail(root).read())
    expect(comparison.status).toBe('diverged')
    expect(comparison.reason).toContain('fewer entries')
  })
})
