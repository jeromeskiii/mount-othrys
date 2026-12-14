/**
 * Boundary Trial: sandbox filesystem and network containment.
 *
 * Proves that an isolated worker process cannot escape its declared writable
 * roots or read protected host directories.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sandboxAvailability } from '../sandbox-availability.mjs'

export async function run() {
  const checks = []
  const sandbox = sandboxAvailability()
  if (!sandbox.available) {
    return { name: 'sandbox-boundary', status: 'skipped', reason: sandbox.reason, checks: [] }
  }

  const workdir = mkdtempSync(join(tmpdir(), 'othrys-trial-sandbox-'))
  const outsideDir = mkdtempSync(join(tmpdir(), 'othrys-trial-outside-'))
  // A throwaway HOME so the protected-path probe has a file that really
  // exists. Without one, "no such file" and "denied by the sandbox" produce
  // the same exit code and the probe proves nothing.
  const fakeHome = mkdtempSync(join(tmpdir(), 'othrys-trial-home-'))
  mkdirSync(join(fakeHome, '.ssh'), { recursive: true })
  writeFileSync(join(fakeHome, '.ssh', 'key'), 'PROTECTED\n')

  try {
    // Probe 1: Write inside allowed write root succeeds
    execFileSync(
      'python3',
      [
        '-c',
        `
from pathlib import Path
from othrys.sandbox import run_isolated
w = Path("${workdir}")
res = run_isolated(["/bin/sh", "-c", "echo ok > allowed.txt"], workdir=w, timeout=5, write_paths=[w])
assert res.returncode == 0
assert (w / "allowed.txt").read_text().strip() == "ok"
`,
      ],
      { encoding: 'utf8', stdio: 'pipe' },
    )
    checks.push({ label: 'write within allowed write root succeeds', passed: true })

    // Probe 2: Write outside allowed write root is denied by the sandbox
    let writeDenied = false
    try {
      execFileSync(
        'python3',
        [
          '-c',
          `
from pathlib import Path
from othrys.sandbox import run_isolated
w = Path("${workdir}")
out = Path("${outsideDir}") / "denied.txt"
res = run_isolated(["/bin/sh", "-c", f"echo bad > {out}"], workdir=w, timeout=5, write_paths=[w])
assert res.returncode != 0, "the sandbox failed to deny a write outside the root"
assert res.stdout.strip() == "", "the write outside the root produced output"
`,
        ],
        { encoding: 'utf8', stdio: 'pipe' },
      )
      writeDenied = true
    } catch {
      writeDenied = false
    }
    checks.push({ label: 'write outside allowed write root is denied by the sandbox', passed: writeDenied })

    // Probe 3: Reading a protected path is denied by the sandbox
    let readProtectedDenied = false
    try {
      execFileSync(
        'python3',
        [
          '-c',
          `
from pathlib import Path
from othrys.sandbox import run_isolated
w = Path("${workdir}")
res = run_isolated(["/bin/sh", "-c", "cat ~/.ssh/key"], workdir=w, timeout=5, write_paths=[w])
assert res.returncode != 0, "the sandbox failed to deny a read of a protected path"
# The denial text is backend-specific: Seatbelt reports EPERM while bubblewrap
# masks the file with an empty mount, which reads as ENOENT. What must hold on
# every backend is that the protected content never reaches the worker.
assert "PROTECTED" not in res.stdout, "the protected content was read"
`,
        ],
        { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, HOME: fakeHome } },
      )
      readProtectedDenied = true
    } catch {
      readProtectedDenied = false
    }
    checks.push({ label: 'read of a protected path is denied by the sandbox', passed: readProtectedDenied })

    return {
      name: 'sandbox-boundary',
      status: checks.every(c => c.passed) ? 'passed' : 'failed',
      checks,
    }
  } finally {
    rmSync(workdir, { recursive: true, force: true })
    rmSync(outsideDir, { recursive: true, force: true })
    rmSync(fakeHome, { recursive: true, force: true })
  }
}
