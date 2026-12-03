import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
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

  it('accepts legacy results without provenance and provenance with unavailable Git state', () => {
    expect(validateVerificationResult({ passed: true, checks: [] })).toMatchObject({
      passed: true,
      checks: [],
    })
    expect(validateVerificationResult({
      passed: false,
      checks: [],
      provenance: {
        workdir: '/workspace',
        gitRevision: { status: 'unavailable', reason: 'not a repository' },
        capturedAt: '2026-11-17T12:00:00.000Z',
        commands: [{ name: 'custom-1', requested: 'npm test', effective: ['npm', 'test'] }],
      },
    }).provenance?.gitRevision.status).toBe('unavailable')
  })

  it('accepts blocked and skipped checks', () => {
    expect(validateVerificationResult({
      passed: false,
      checks: [{ name: 'make-check', passed: false, status: 'blocked', detail: 'missing bazel' }],
    }).checks[0]?.status).toBe('blocked')
    expect(validateVerificationResult({
      passed: true,
      checks: [{ name: 'dry-run', passed: true, status: 'skipped', detail: 'not invoked' }],
    }).checks[0]).toMatchObject({ status: 'skipped', passed: true })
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
    expect(classifyVerificationFailure(['make', 'check'], {
      code: 2,
      stderr: 'make: bazel: No such file or directory\nmake: *** [check] Error 1',
    })).toBe('blocked')
  })

  it('blocks a missing Python test or lint module', () => {
    expect(classifyVerificationFailure(['python3', '-m', 'pytest', '-q'], {
      code: 1,
      stderr: "/usr/bin/python3: No module named pytest",
    })).toBe('blocked')
    expect(classifyVerificationFailure(['python3', '-m', 'ruff', 'check', '.'], {
      code: 1,
      stderr: "ModuleNotFoundError: No module named 'ruff'",
    })).toBe('blocked')
    expect(classifyVerificationFailure(['ruff', 'check', '.'], {
      code: 1,
      stderr: "sandbox-exec: execvp() of '/tmp/target/ruff': No such file or directory",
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

  it('runs declared Python tests and fails when a test fails', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-python-pytest-fail-'))
    try {
      await writeFile(join(workdir, 'pyproject.toml'), [
        '[project]',
        'name = "pytest-target"',
        'version = "0.0.0"',
        '[tool.pytest.ini_options]',
        'testpaths = ["tests"]',
        '',
      ].join('\n'))
      await mkdir(join(workdir, 'tests'), { recursive: true })
      await writeFile(join(workdir, 'tests', 'test_fail.py'), 'def test_fail():\n    assert 1 == 2\n')
      // Keep this test independent of whether the host has pytest installed.
      await writeFile(join(workdir, 'pytest.py'), 'raise SystemExit(7)\n')

      const result = await runVerifications({ workdir, sandbox: false })

      expect(result.passed).toBe(false)
      expect(result.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'pytest', status: 'failed', passed: false }),
      ]))
    } finally {
      await rm(workdir, { recursive: true, force: true })
    }
  })

  it('passes declared Python tests when they pass', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-python-pytest-pass-'))
    try {
      await writeFile(join(workdir, 'pyproject.toml'), [
        '[project]',
        'name = "pytest-target"',
        'version = "0.0.0"',
        '[tool.pytest.ini_options]',
        'testpaths = ["tests"]',
        '',
      ].join('\n'))
      await mkdir(join(workdir, 'tests'), { recursive: true })
      await writeFile(join(workdir, 'tests', 'test_pass.py'), 'def test_pass():\n    assert 1 == 1\n')
      await writeFile(join(workdir, 'pytest.py'), 'raise SystemExit(0)\n')

      const result = await runVerifications({ workdir, sandbox: false })

      expect(result.passed).toBe(true)
      expect(result.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'pytest', status: 'passed', passed: true }),
      ]))
    } finally {
      await rm(workdir, { recursive: true, force: true })
    }
  })
})

describe('verification provenance', () => {
  it('records canonical workdir, Git revision, requested command, and effective argv', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-provenance-git-'))
    try {
      execFileSync('git', ['init', '-q', workdir])
      execFileSync('git', ['-C', workdir, 'config', 'user.email', 'test@example.invalid'])
      execFileSync('git', ['-C', workdir, 'config', 'user.name', 'Verifier Test'])
      await writeFile(join(workdir, 'tracked.txt'), 'record\n')
      const lockfileContents = '{"lockfileVersion":3}\n'
      await writeFile(join(workdir, 'package-lock.json'), lockfileContents)
      execFileSync('git', ['-C', workdir, 'add', 'tracked.txt'])
      execFileSync('git', ['-C', workdir, 'add', 'package-lock.json'])
      execFileSync('git', ['-C', workdir, 'commit', '-q', '-m', 'fixture'])
      const revision = execFileSync('git', ['-C', workdir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
      const canonicalWorkdir = await realpath(workdir)
      const requested = 'python3 --version'

      const cleanResult = await runVerifications({
        workdir: canonicalWorkdir,
        sandbox: false,
        commands: [{ name: 'test', command: requested }],
      })

      expect(cleanResult.provenance).toMatchObject({
        workdir: canonicalWorkdir,
        gitRevision: { status: 'available', commit: revision },
        workingTree: { status: 'clean' },
        commands: [{ name: 'test', requested, effective: ['python3', '--version'] }],
        toolchain: [{ tool: 'python3', result: { status: 'available' } }],
        lockfiles: expect.arrayContaining([
          {
            name: 'package-lock.json',
            status: 'captured',
            sha256: createHash('sha256').update(lockfileContents).digest('hex'),
            sizeBytes: Buffer.byteLength(lockfileContents),
          },
          { name: 'yarn.lock', status: 'absent' },
        ]),
      })
      expect(Number.isNaN(Date.parse(cleanResult.provenance?.capturedAt ?? ''))).toBe(false)
      expect(validateVerificationResult(cleanResult).provenance?.workingTree?.status).toBe('clean')

      const modifiedLockfile = '{"lockfileVersion":3,"dirty":true}\n'
      await writeFile(join(workdir, 'package-lock.json'), modifiedLockfile)
      const dirtyResult = await runVerifications({
        workdir: canonicalWorkdir,
        sandbox: false,
        commands: [{ name: 'test', command: requested }],
      })
      expect(dirtyResult.provenance?.workingTree).toEqual({ status: 'dirty' })
      expect(dirtyResult.provenance?.lockfiles).toContainEqual({
        name: 'package-lock.json',
        status: 'captured',
        sha256: createHash('sha256').update(modifiedLockfile).digest('hex'),
        sizeBytes: Buffer.byteLength(modifiedLockfile),
      })
    } finally {
      await rm(workdir, { recursive: true, force: true })
    }
  })

  it('does not execute a repository-controlled fsmonitor hook', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-provenance-fsmonitor-'))
    try {
      execFileSync('git', ['init', '-q', workdir])
      execFileSync('git', ['-C', workdir, 'config', 'user.email', 'test@example.invalid'])
      execFileSync('git', ['-C', workdir, 'config', 'user.name', 'Verifier Test'])
      await writeFile(join(workdir, 'tracked.txt'), 'record\n')
      execFileSync('git', ['-C', workdir, 'add', 'tracked.txt'])
      execFileSync('git', ['-C', workdir, 'commit', '-q', '-m', 'fixture'])

      const marker = join(workdir, 'FSMONITOR_RAN')
      const hook = join(workdir, 'fsmon.sh')
      await writeFile(hook, `#!/bin/sh\ntouch "${marker}"\nexit 0\n`)
      await chmod(hook, 0o755)
      execFileSync('git', ['-C', workdir, 'config', 'core.fsmonitor', hook])

      const result = await runVerifications({
        workdir,
        sandbox: false,
        commands: [{ name: 'noop', command: 'python3 --version' }],
      })

      expect(existsSync(marker)).toBe(false)
      expect(result.provenance?.gitRevision.status).toBe('available')
      expect(result.provenance?.workingTree).toEqual({ status: 'dirty' })
      expect(result.passed).toBe(true)
    } finally {
      await rm(workdir, { recursive: true, force: true })
    }
  })

  it('records unavailable Git revision for a non-repository target', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-provenance-nongit-'))
    try {
      const result = await runVerifications({
        workdir,
        sandbox: false,
        commands: [{ name: 'refused', command: 'npm test && whoami' }],
      })

      expect(result.provenance?.workdir).toBe(await realpath(workdir))
      expect(result.provenance?.gitRevision.status).toBe('unavailable')
      expect(result.provenance?.workingTree?.status).toBe('unavailable')
      expect(result.provenance?.commands).toEqual([{
        name: 'refused',
        requested: 'npm test && whoami',
        effective: null,
        reason: expect.stringContaining('Refused'),
      }])
      expect(result.provenance?.toolchain).toEqual([])
    } finally {
      await rm(workdir, { recursive: true, force: true })
    }
  })

  it('does not hash a lockfile symlink that resolves outside the workdir', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-lockfile-symlink-'))
    const outside = join(tmpdir(), `mount-othrys-outside-lock-${Date.now()}.json`)
    try {
      await writeFile(outside, '{"private":"contents"}\n')
      await symlink(outside, join(workdir, 'package-lock.json'))
      const result = await runVerifications({ workdir, sandbox: false, commands: [] })

      expect(result.provenance?.lockfiles).toContainEqual({
        name: 'package-lock.json',
        status: 'unavailable',
        reason: 'resolved path escapes workdir',
      })
    } finally {
      await rm(workdir, { recursive: true, force: true })
      await rm(outside, { force: true })
    }
  })

  it('hashes workspace lockfiles in nested directories and skips vendored trees', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-lockfile-workspace-'))
    try {
      await mkdir(join(workdir, 'packages', 'app'), { recursive: true })
      await mkdir(join(workdir, 'node_modules', 'vendor'), { recursive: true })
      await mkdir(join(workdir, 'a', 'b', 'c', 'd'), { recursive: true })
      const workspaceLockfile = '{"name":"app"}\n'
      await writeFile(join(workdir, 'packages', 'app', 'pnpm-lock.yaml'), workspaceLockfile)
      await writeFile(join(workdir, 'node_modules', 'vendor', 'package-lock.json'), '{"vendored":true}\n')
      await writeFile(join(workdir, 'a', 'b', 'c', 'd', 'Cargo.lock'), '[[package]]\n')

      const result = await runVerifications({ workdir, sandbox: false, commands: [] })
      const lockfiles = result.provenance?.lockfiles ?? []

      expect(lockfiles).toContainEqual({
        name: 'packages/app/pnpm-lock.yaml',
        status: 'captured',
        sha256: createHash('sha256').update(workspaceLockfile).digest('hex'),
        sizeBytes: Buffer.byteLength(workspaceLockfile),
      })
      expect(lockfiles.map(entry => entry.name)).not.toContain('node_modules/vendor/package-lock.json')
      expect(lockfiles.map(entry => entry.name)).not.toContain('a/b/c/d/Cargo.lock')
    } finally {
      await rm(workdir, { recursive: true, force: true })
    }
  })

  it('skips a workspace directory whose symlink leaves the target root', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-lockfile-linked-dir-'))
    const outside = await mkdtemp(join(tmpdir(), 'mount-othrys-lockfile-outside-dir-'))
    try {
      await writeFile(join(outside, 'package-lock.json'), '{"outside":true}\n')
      await symlink(outside, join(workdir, 'linked'))
      await mkdir(join(workdir, 'real'), { recursive: true })
      await writeFile(join(workdir, 'real', 'poetry.lock'), '[[package]]\n')

      const result = await runVerifications({ workdir, sandbox: false, commands: [] })
      const names = (result.provenance?.lockfiles ?? []).map(entry => entry.name)

      expect(names).toContain('real/poetry.lock')
      expect(names).not.toContain('linked/package-lock.json')
    } finally {
      await rm(workdir, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('records versions for tools the target build configuration names', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-toolchain-config-'))
    try {
      await writeFile(join(workdir, 'Makefile'), [
        'check:',
        '\tpytest -q',
        '\truff check .',
        '',
      ].join('\n'))

      const result = await runVerifications({
        workdir,
        sandbox: false,
        commands: [{ name: 'make-check', command: 'make check' }],
      })
      const toolchain = result.provenance?.toolchain ?? []

      expect(toolchain).toContainEqual(expect.objectContaining({
        tool: 'make',
        source: 'command',
        result: expect.objectContaining({ status: 'available' }),
      }))
      expect(toolchain).toContainEqual(expect.objectContaining({
        tool: 'pytest',
        source: 'target-config',
      }))
      expect(toolchain).toContainEqual(expect.objectContaining({
        tool: 'ruff',
        source: 'target-config',
      }))
    } finally {
      await rm(workdir, { recursive: true, force: true })
    }
  })

  it('pairs a runtime with the command that needs it', async () => {
    const workdir = await mkdtemp(join(tmpdir(), 'mount-othrys-toolchain-runtime-'))
    try {
      const result = await runVerifications({
        workdir,
        sandbox: false,
        commands: [{ name: 'npm-test', command: 'npm test' }],
      })
      const toolchain = result.provenance?.toolchain ?? []

      expect(toolchain).toContainEqual(expect.objectContaining({
        tool: 'npm',
        source: 'command',
      }))
      expect(toolchain).toContainEqual(expect.objectContaining({
        tool: 'node',
        source: 'command',
      }))
    } finally {
      await rm(workdir, { recursive: true, force: true })
    }
  })
})
