import { closeSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open, readFile, rm, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

/**
 * One exclusive lock file, shared by the audit trail and the config writer.
 *
 * A lock left behind by a killed process used to block every later writer until
 * a human removed the file. The lock now names its owner and its own age, so a
 * later writer can tell a live holder from a dead one or a stale leftover.
 *
 * The age is the file's mtime, so a lock written before timestamps existed
 * still ages normally. A lock whose content is unreadable stays respected
 * while it is young: a corrupt file may belong to a writer mid-acquisition,
 * and guessing would break mutual exclusion.
 */

export interface FileLockOptions {
  /** How long to wait before giving up, in milliseconds. */
  timeoutMs?: number
  /** Age after which a lock is stale even when its owner pid is alive. */
  staleMs?: number
  /** Delay between acquisition attempts, in milliseconds. */
  pollMs?: number
  /** Test seam for liveness; defaults to a signal-0 probe. */
  isAlive?: (pid: number) => boolean
}

const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_STALE_MS = 60_000
const DEFAULT_POLL_MS = 10

interface LockOwner {
  pid: number
  token: string
}

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function parseOwner(raw: string): LockOwner | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<LockOwner>
    if (typeof parsed.pid === 'number' && typeof parsed.token === 'string') {
      return { pid: parsed.pid, token: parsed.token }
    }
  } catch {
    // A partial or corrupt write is handled by the age rule.
  }
  return undefined
}

function shouldTakeOver(
  owner: LockOwner | undefined,
  ageMs: number,
  staleMs: number,
  isAlive: (pid: number) => boolean,
): boolean {
  if (!owner) return ageMs >= staleMs
  if (ageMs >= staleMs) return true
  return !isAlive(owner.pid)
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export async function withFileLock<T>(
  lockPath: string,
  action: () => Promise<T> | T,
  options: FileLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const isAlive = options.isAlive ?? defaultIsAlive
  const token = randomUUID()
  const started = Date.now()

  for (;;) {
    try {
      const handle = await open(lockPath, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, token }))
      } finally {
        await handle.close()
      }
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      let raw: string
      let mtimeMs: number
      try {
        raw = await readFile(lockPath, 'utf8')
        mtimeMs = (await stat(lockPath)).mtimeMs
      } catch (readError) {
        // The holder released between the open and the read; try again.
        if ((readError as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw readError
      }
      if (shouldTakeOver(parseOwner(raw), Date.now() - mtimeMs, staleMs, isAlive)) {
        await rm(lockPath, { force: true })
        continue
      }
      if (Date.now() - started >= timeoutMs) {
        throw new Error(`Timed out waiting for lock: ${lockPath}`)
      }
      await sleep(pollMs)
    }
  }

  try {
    return await action()
  } finally {
    await release(lockPath, token)
  }
}

export function withFileLockSync<T>(
  lockPath: string,
  action: () => T,
  options: FileLockOptions = {},
): T {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const isAlive = options.isAlive ?? defaultIsAlive
  const token = randomUUID()
  const started = Date.now()

  for (;;) {
    try {
      const descriptor = openSync(lockPath, 'wx', 0o600)
      try {
        writeFileSync(descriptor, JSON.stringify({ pid: process.pid, token }))
      } finally {
        closeSync(descriptor)
      }
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      let raw: string
      let mtimeMs: number
      try {
        raw = readFileSync(lockPath, 'utf8')
        mtimeMs = statSync(lockPath).mtimeMs
      } catch (readError) {
        if ((readError as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw readError
      }
      if (shouldTakeOver(parseOwner(raw), Date.now() - mtimeMs, staleMs, isAlive)) {
        rmSync(lockPath, { force: true })
        continue
      }
      if (Date.now() - started >= timeoutMs) {
        throw new Error(`Timed out waiting for lock: ${lockPath}`)
      }
      sleepSync(pollMs)
    }
  }

  try {
    return action()
  } finally {
    try {
      const owner = parseOwner(readFileSync(lockPath, 'utf8'))
      if (owner?.token === token) rmSync(lockPath, { force: true })
    } catch {
      // The lock is already gone; nothing to release.
    }
  }
}

async function release(lockPath: string, token: string): Promise<void> {
  try {
    const owner = parseOwner(await readFile(lockPath, 'utf8'))
    if (owner?.token === token) await rm(lockPath, { force: true })
  } catch {
    // The lock is already gone; nothing to release.
  }
}
