import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateVerificationResult } from '../src/validation/validators'
import { classifyVerificationFailure, runVerifications } from '../src/workflow/verifier'

describe('verification status contract', () => {
  it('accepts legacy checks without status', () => {
    expect(validateVerificationResult({
      passed: true,
      checks: [{ name: 'test', passed: true, detail: 'ok' }],
    }).checks[0]).toMatchObject({ name: 'test', passed: true })
  })

  it('accepts blocked and skipped checks', () => {
    expect(validateVerificationResult({
      passed: false,
      checks: [{ name: 'make-check', passed: false, status: 'blocked', detail: 'missing bazel' }],
    }).checks[0]?.status).toBe('blocked')
    expect(validateVerificationResult({
      passed: false,
      checks: [{ name: 'dry-run', passed: false, status: 'skipped', detail: 'not invoked' }],
    }).checks[0]?.status).toBe('skipped')
  })
})

describe('verification failure classification', () => {
  it('blocks a missing direct executable', () => {
    expect(classifyVerificationFailure(['bazel', 'test'], { code: 'ENOENT' })).toBe('blocked')
  })

  it('blocks a known nested missing-tool diagnostic', () => {
    expect(classifyVerificationFailure(['make', 'check'], {
      code: 1,
      stderr: 'bazel not found in PATH (tried bazel, bazelisk)',
    })).toBe('blocked')
  })

  it('keeps a genuine target failure as failed', () => {
    expect(classifyVerificationFailure(['npm', 'test'], {
      code: 1,
      stderr: 'Test Suites: 1 failed, 3 passed',
    })).toBe('failed')
  })
})

describe('default Python verification', () => {
  it('checks Python files beyond the former twenty-file boundary', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-python-coverage-'))
    try {
      await writeFile(join(workdir, 'pyproject.toml'), '[project]\nname = "coverage-target"\nversion = "0.0.0"\n')
      await Promise.all(Array.from({ length: 20 }, (_, index) =>
        writeFile(join(workdir, `a${String(index).padStart(2, '0')}.py`), 'value = 1\n'),
      ))
      await writeFile(join(workdir, 'zz-invalid.py'), 'def broken(:\n')

      const result = await runVerifications({ workdir, sandbox: false })

      expect(result.passed).toBe(false)
      expect(result.checks).toEqual([
        expect.objectContaining({ name: 'python-compile', status: 'failed', passed: false }),
      ])
    } finally {
      await rm(workdir, { recursive: true, force: true })
    }
  })
})
