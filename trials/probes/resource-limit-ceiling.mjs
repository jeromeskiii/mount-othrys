/**
 * Boundary Trial: Kernel-enforced file size ceiling (RLIMIT_FSIZE).
 *
 * Proves that an isolated subprocess attempting to write a file larger than
 * the resource ceiling is capped and halted by the OS kernel.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sandboxAvailability } from '../sandbox-availability.mjs'

export async function run() {
  const checks = []
  const sandbox = sandboxAvailability()
  if (!sandbox.available) {
    return { name: 'resource-limit-ceiling', status: 'skipped', reason: sandbox.reason, checks: [] }
  }

  const workdir = mkdtempSync(join(tmpdir(), 'othrys-trial-rlimit-'))
  const targetFile = join(workdir, 'oversized.dat')

  try {
    let processFailed = false
    try {
      execFileSync(
        'python3',
        [
          '-c',
          `
from pathlib import Path
from othrys.sandbox import run_isolated
w = Path("${workdir}")
target = Path("${targetFile}")
script = f"with open({repr(str(target))}, 'w') as f:\\n    f.write('X' * 8192)\\n"
res = run_isolated(["python3", "-c", script], workdir=w, timeout=5, write_paths=[w], max_file_size_bytes=1024)
assert res.returncode != 0, "Process should have been terminated or raised EFBIG"
assert "File too large" in res.stderr
`,
        ],
        { encoding: 'utf8', stdio: 'pipe' },
      )
      processFailed = true
    } catch {
      processFailed = false
    }

    checks.push({
      label: 'process writing over RLIMIT_FSIZE is halted with File too large',
      passed: processFailed,
    })

    const size = statSync(targetFile).size
    checks.push({
      label: 'file size on disk does not exceed resource ceiling',
      passed: size <= 1024,
    })

    return {
      name: 'resource-limit-ceiling',
      status: checks.every(c => c.passed) ? 'passed' : 'failed',
      checks,
    }
  } finally {
    rmSync(workdir, { recursive: true, force: true })
  }
}
