import { mkdtemp, readFile, stat, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AuditTrail, AUDIT_ACTIONS, hashAuditEntry } from '../src/storage/AuditTrail'

async function trail(): Promise<{ audit: AuditTrail; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'othrys-audit-'))
  return { audit: new AuditTrail(root), root }
}

describe('AuditTrail', () => {
  it('records an entry with the operator that caused it', async () => {
    const { audit } = await trail()

    const entry = await audit.append({
      subject: 'run_1',
      action: AUDIT_ACTIONS.runStarted,
      operator: 'cli',
      correlationId: 'corr_test_123',
    })

    expect(entry.subject).toBe('run_1')
    expect(entry.action).toBe(AUDIT_ACTIONS.runStarted)
    expect(entry.operator).toBe('cli')
    expect(entry.correlationId).toBe('corr_test_123')
    expect(entry.previousHash).toBe('genesis')
    expect(entry.hash).toHaveLength(64)
  })

  it('chains every entry from the one before it', async () => {
    const { audit } = await trail()

    const first = await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    const second = await audit.append({ subject: 'b', action: 'run.completed', operator: 'cli' })
    const third = await audit.append({ subject: 'c', action: 'run.failed', operator: 'agent' })

    expect(second.previousHash).toBe(first.hash)
    expect(third.previousHash).toBe(second.hash)

    const result = await audit.verify()
    expect(result.valid).toBe(true)
    expect(result.entries).toBe(3)
  })

  it('verifies an empty trail', async () => {
    const { audit } = await trail()

    const result = await audit.verify()

    expect(result.valid).toBe(true)
    expect(result.entries).toBe(0)
  })

  it('detects an edited record and names the break', async () => {
    const { audit, root } = await trail()
    await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    await audit.append({ subject: 'b', action: 'run.completed', operator: 'cli' })

    const file = join(root, '.sisyphus', 'audit.jsonl')
    const raw = await readFile(file, 'utf8')
    await writeFile(file, raw.replace('"subject":"b"', '"subject":"x"'), 'utf8')

    const result = await audit.verify()

    expect(result.valid).toBe(false)
    expect(result.breakIndex).toBe(1)
    expect(result.breakReason).toBe('record content does not match its hash')
  })

  it('detects a removed record and names the break', async () => {
    const { audit, root } = await trail()
    await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })
    await audit.append({ subject: 'b', action: 'run.completed', operator: 'cli' })
    await audit.append({ subject: 'c', action: 'run.failed', operator: 'cli' })

    const file = join(root, '.sisyphus', 'audit.jsonl')
    const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean)
    await writeFile(file, `${lines[0]}\n${lines[2]}\n`, 'utf8')

    const result = await audit.verify()

    expect(result.valid).toBe(false)
    expect(result.breakIndex).toBe(1)
    expect(result.breakReason).toBe('record does not chain from the previous record')
  })

  it('reports a record that is not JSON at all', async () => {
    const { audit, root } = await trail()
    await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })

    const file = join(root, '.sisyphus', 'audit.jsonl')
    await writeFile(file, `${await readFile(file, 'utf8')}not json at all\n`, 'utf8')

    const result = await audit.verify()

    expect(result.valid).toBe(false)
    expect(result.breakReason).toBe('audit record is not valid JSON')
  })

  it('reports a record with no hash', async () => {
    const { audit, root } = await trail()
    await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })

    const file = join(root, '.sisyphus', 'audit.jsonl')
    await writeFile(file, `${JSON.stringify({ subject: 'a' })}\n`, 'utf8')

    const result = await audit.verify()

    expect(result.valid).toBe(false)
    expect(result.breakReason).toBe('record is missing its chained hash')
  })

  it('writes the trail owner-only', async () => {
    const { audit, root } = await trail()
    await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })

    const info = await stat(join(root, '.sisyphus', 'audit.jsonl'))
    expect(info.mode & 0o777).toBe(0o600)
  })

  it('leaves no lock file behind after an append', async () => {
    const { audit, root } = await trail()
    await audit.append({ subject: 'a', action: 'run.started', operator: 'cli' })

    const entries = await readdir(join(root, '.sisyphus'))
    expect(entries.filter(entry => entry.endsWith('.lock'))).toEqual([])
  })

  it('maintains a valid hash chain under concurrent appends', async () => {
    const { audit } = await trail()
    const count = 15
    await Promise.all(
      Array.from({ length: count }, (_, i) =>
        audit.append({ subject: `item-${i}`, action: 'run.started', operator: 'cli', correlationId: `corr-${i}` }),
      ),
    )

    const verification = await audit.verify()
    expect(verification.valid).toBe(true)
    expect(verification.entries).toBe(count)
  })

  it('hashes the content and the chain link together', () => {
    const content = {
      subject: 'a',
      action: 'run.started',
      operator: 'cli',
      correlationId: 'corr_1',
      at: '2026-11-04T00:00:00.000Z',
      previousHash: 'genesis',
    }

    expect(hashAuditEntry(content)).toBe(hashAuditEntry({ ...content }))
    expect(hashAuditEntry(content)).not.toBe(hashAuditEntry({ ...content, operator: 'agent' }))
    expect(hashAuditEntry(content)).not.toBe(hashAuditEntry({ ...content, correlationId: 'corr_2' }))
    expect(hashAuditEntry(content)).not.toBe(hashAuditEntry({ ...content, previousHash: 'other' }))
  })
})
