import { existsSync } from 'node:fs'
import { mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { withFileLock, withFileLockSync } from '../src/storage/fileLock'

const DEAD_PID = 999_999

async function seedLock(path: string, owner: { pid: number; token: string } | 'corrupt', ageMs = 0): Promise<void> {
  await writeFile(path, owner === 'corrupt' ? 'not json' : JSON.stringify(owner), { mode: 0o600 })
  if (ageMs > 0) {
    const when = new Date(Date.now() - ageMs)
    await utimes(path, when, when)
  }
}

describe('shared file lock', () => {
  it('runs the action and removes the lock', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-lock-'))
    const path = join(dir, 'resource.lock')
    const result = await withFileLock(path, async () => 'done')
    expect(result).toBe('done')
    expect(existsSync(path)).toBe(false)
  })

  it('takes over a lock whose owner pid is dead', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-lock-'))
    const path = join(dir, 'resource.lock')
    await seedLock(path, { pid: DEAD_PID, token: 'dead' })
    const started = Date.now()
    expect(await withFileLock(path, async () => 'took-over', { timeoutMs: 2_000 })).toBe('took-over')
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('takes over a stale lock even when its owner pid is alive', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-lock-'))
    const path = join(dir, 'resource.lock')
    await seedLock(path, { pid: process.pid, token: 'stale' }, 5_000)
    expect(await withFileLock(path, async () => 'stale-takeover', {
      timeoutMs: 2_000, staleMs: 100,
    })).toBe('stale-takeover')
  })

  it('waits for a live holder and proceeds after it releases', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-lock-'))
    const path = join(dir, 'resource.lock')
    await seedLock(path, { pid: process.pid, token: 'holder' })
    let acquired = false
    const pending = withFileLock(path, async () => {
      acquired = true
      return 'after-release'
    }, { timeoutMs: 2_000, staleMs: 60_000 })
    await new Promise(wait => setTimeout(wait, 80))
    expect(acquired).toBe(false)
    await rm(path, { force: true })
    expect(await pending).toBe('after-release')
  })

  it('refuses a young corrupt lock until the timeout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-lock-'))
    const path = join(dir, 'resource.lock')
    await seedLock(path, 'corrupt')
    await expect(withFileLock(path, async () => 'never', {
      timeoutMs: 150, staleMs: 60_000,
    })).rejects.toThrow('Timed out waiting for lock')
  })

  it('takes over an old corrupt lock', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-lock-'))
    const path = join(dir, 'resource.lock')
    await seedLock(path, 'corrupt', 5_000)
    expect(await withFileLock(path, async () => 'recovered', {
      timeoutMs: 2_000, staleMs: 100,
    })).toBe('recovered')
  })

  it('offers the same takeover to synchronous callers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'othrys-lock-'))
    const path = join(dir, 'resource.lock')
    await seedLock(path, { pid: DEAD_PID, token: 'dead' })
    expect(withFileLockSync(path, () => 'sync-value', { timeoutMs: 2_000 })).toBe('sync-value')
    const meta = await stat(path).catch(() => null)
    expect(meta).toBeNull()
  })
})
