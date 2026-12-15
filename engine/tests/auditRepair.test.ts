import { chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AuditCheckpoint } from '../src/storage/AuditCheckpoint'
import { AuditTrail, hashAuditEntry } from '../src/storage/AuditTrail'

async function corruptTail(root: string): Promise<void> {
  const file = join(root, '.sisyphus', 'audit.jsonl')
  const good = await readFile(file, 'utf8')
  await writeFile(file, `${good}{"subject":"partial`)
  await chmod(file, 0o600)
}

describe('audit trail tail repair', () => {
  it('rewrites the good prefix, records trail.repaired, and chains the new entry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-repair-'))
    const trail = new AuditTrail(root)
    const first = await trail.append({ subject: 'run_a', action: 'run.started', operator: 'cli', correlationId: 'corr_a' })
    const prefix = await readFile(trail.path, 'utf8')
    await corruptTail(root)

    const second = await trail.append({ subject: 'run_a', action: 'run.completed', operator: 'cli', correlationId: 'corr_a' })

    expect((await readFile(trail.path, 'utf8')).startsWith(prefix)).toBe(true)
    const entries = await trail.read()
    expect(entries.map(entry => entry.action)).toEqual(['run.started', 'trail.repaired', 'run.completed'])
    expect(entries[1]).toMatchObject({ operator: 'engine', correlationId: 'corr_a', previousHash: first.hash })
    expect(second.previousHash).toBe(entries[1]!.hash)
    expect(await trail.verify()).toEqual({ valid: true, entries: 3 })
  })

  it('keeps a matching checkpoint in step through the repair', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-repair-'))
    const baseDir = await mkdtemp(join(tmpdir(), 'othrys-repair-checkpoints-'))
    const checkpoint = new AuditCheckpoint(root, { baseDir })
    const trail = new AuditTrail(root, checkpoint)
    await trail.append({ subject: 'run_a', action: 'run.started', operator: 'cli', correlationId: 'corr_a' })
    await corruptTail(root)
    await trail.append({ subject: 'run_a', action: 'run.completed', operator: 'cli', correlationId: 'corr_a' })

    const entries = await trail.read()
    expect(await checkpoint.compare(entries)).toMatchObject({ status: 'match', entries: 3 })
    expect((await checkpoint.read()).map(entry => entry.action)).toEqual([
      'run.started', 'trail.repaired', 'run.completed',
    ])
  })

  it('leaves a divergent checkpoint untouched as evidence', async () => {
    const root = await mkdtemp(join(tmpdir(), 'othrys-repair-'))
    const baseDir = await mkdtemp(join(tmpdir(), 'othrys-repair-checkpoints-'))
    const checkpoint = new AuditCheckpoint(root, { baseDir })
    const trail = new AuditTrail(root, checkpoint)
    await trail.append({ subject: 'run_a', action: 'run.started', operator: 'cli', correlationId: 'corr_a' })
    const tampered = (await checkpoint.read()).map(entry => {
      const { hash: _hash, ...content } = { ...entry, subject: 'tampered' }
      return { ...content, hash: hashAuditEntry(content) }
    })
    await writeFile(checkpoint.file, tampered.map(entry => JSON.stringify(entry)).join('\n') + '\n', { mode: 0o600 })

    await corruptTail(root)
    await trail.append({ subject: 'run_a', action: 'run.completed', operator: 'cli', correlationId: 'corr_a' })

    expect((await checkpoint.read())[0]?.subject).toBe('tampered')
    expect((await checkpoint.compare(await trail.read())).status).toBe('diverged')
  })
})
