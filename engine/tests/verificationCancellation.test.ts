import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runVerifications } from '../src/workflow/verifier'

function isolationAvailable(): boolean {
  if (process.platform === 'darwin') return existsSync('/usr/bin/sandbox-exec')
  if (process.platform === 'linux') {
    return ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap'].some(existsSync)
  }
  return false
}

/**
 * `python3 -m pytest` resolves this local module first. Its argv selects the
 * behavior, because the guard permits only approved module invocations.
 */
const FAKE_PYTEST = [
  'import os, subprocess, sys, time',
  'mode = sys.argv[1] if len(sys.argv) > 1 else "slow"',
  'if mode == "orphan":',
  '    child = subprocess.Popen(["sleep", "30"])',
  '    print("CHILD", child.pid, flush=True)',
  '    time.sleep(30)',
  'elif mode == "tmp":',
  '    print("TMPDIR=" + os.environ.get("TMPDIR", ""), flush=True)',
  'else:',
  '    time.sleep(30)',
].join('\n')

async function fixture(): Promise<string> {
  const workdir = await mkdtemp(join(tmpdir(), 'othrys-verify-cancel-'))
  await writeFile(join(workdir, 'pytest.py'), FAKE_PYTEST)
  return workdir
}

describe('verification cancellation', () => {
  it('kills a running verification command when the caller aborts', async () => {
    const workdir = await fixture()
    const controller = new AbortController()
    const started = Date.now()
    const pending = runVerifications({
      workdir,
      sandbox: false,
      signal: controller.signal,
      commands: [{ name: 'slow', command: 'python3 -m pytest slow' }],
    })
    setTimeout(() => controller.abort(), 150)
    const result = await pending
    expect(result.passed).toBe(false)
    expect(result.checks[0]).toMatchObject({ name: 'slow', status: 'failed' })
    expect(result.checks[0]?.detail.toLowerCase()).toContain('cancel')
    expect(Date.now() - started).toBeLessThan(5_000)
  }, 30_000)

  it('kills the process group, so a verification orphan does not survive', async () => {
    const workdir = await fixture()
    let childPid: number | undefined
    const result = await runVerifications({
      workdir,
      sandbox: false,
      commands: [{ name: 'orphan', command: 'python3 -m pytest orphan', timeout: 500 }],
    })
    expect(result.passed).toBe(false)
    const stdout = result.checks[0]?.detail ?? ''
    const match = /CHILD (\d+)/.exec(stdout)
    expect(match, `child pid missing from: ${stdout}`).not.toBeNull()
    childPid = Number(match![1])
    const deadline = Date.now() + 2_000
    let alive = true
    while (alive && Date.now() < deadline) {
      try {
        process.kill(childPid, 0)
        await new Promise(wait => setTimeout(wait, 50))
      } catch {
        alive = false
      }
    }
    expect(alive, `grandchild ${childPid} survived the group kill`).toBe(false)
  }, 30_000)

  it('removes the verification temp directory after the process closes', async () => {
    if (!isolationAvailable()) return
    const workdir = await fixture()
    const result = await runVerifications({
      workdir,
      commands: [{ name: 'tmp', command: 'python3 -m pytest tmp' }],
    })
    expect(result.passed, result.checks[0]?.detail).toBe(true)
    const tempDir = /TMPDIR=(\S+)/.exec(result.checks[0]?.detail ?? '')?.[1]
    expect(tempDir).toBeTruthy()
    expect(existsSync(tempDir!)).toBe(false)
  }, 30_000)
})
