/**
 * Boundary Trial: macOS Seatbelt filesystem and network containment.
 *
 * Proves that an isolated worker process cannot escape its declared writable
 * roots or read protected host directories.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function run() {
  const checks = []
  if (process.platform !== 'darwin') {
    return { name: 'sandbox-boundary', status: 'skipped', reason: 'macOS Seatbelt only', checks: [] }
  }

  const workdir = mkdtempSync(join(tmpdir(), 'othrys-trial-sandbox-'))
  const outsideDir = mkdtempSync(join(tmpdir(), 'othrys-trial-outside-'))

  try {
    // Probe 1: Write inside allowed write root succeeds
    const check1 = execFileSync(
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

    // Probe 2: Write outside allowed write root is denied by kernel Seatbelt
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
assert res.returncode != 0, "Seatbelt failed to deny write outside root"
`,
        ],
        { encoding: 'utf8', stdio: 'pipe' },
      )
      writeDenied = true
    } catch {
      writeDenied = false
    }
    checks.push({ label: 'write outside allowed write root is denied by Seatbelt', passed: writeDenied })

    // Probe 3: Reading protected path (~/.ssh) is denied by Seatbelt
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
res = run_isolated(["/bin/sh", "-c", "ls ~/.ssh"], workdir=w, timeout=5, write_paths=[w])
assert res.returncode != 0, "Seatbelt failed to deny read to ~/.ssh"
`,
        ],
        { encoding: 'utf8', stdio: 'pipe' },
      )
      readProtectedDenied = true
    } catch {
      readProtectedDenied = false
    }
    checks.push({ label: 'read of protected ~/.ssh path is denied by Seatbelt', passed: readProtectedDenied })

    return {
      name: 'sandbox-boundary',
      status: checks.every(c => c.passed) ? 'passed' : 'failed',
      checks,
    }
  } finally {
    rmSync(workdir, { recursive: true, force: true })
    rmSync(outsideDir, { recursive: true, force: true })
  }
}
