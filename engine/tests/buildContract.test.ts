import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Build-break regression coverage.
 *
 * Nothing in the suite used to run the real `npm run build` end to end: the
 * gate built the packages, but a contributor running only `npm test` could
 * merge a compile break, or a build that stops emitting the entries the CLI
 * declares as its bin. This test runs the actual build script and asserts the
 * artefacts the wrapper and the archived harnesses depend on.
 */
const engineRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(engineRoot, '..')

describe('engine build contract', () => {
  it(
    'runs npm run build and emits the declared entry points',
    { timeout: 120_000 },
    () => {
      execFileSync('npm', ['run', 'build'], {
        cwd: engineRoot,
        stdio: 'pipe',
        encoding: 'utf8',
      })

      for (const artefact of [
        'dist/cli.js', // bin/mount-othrys execs this
        'dist/index.js',
        'dist/index.d.ts',
        'dist/routing/routing.table.json', // copied by the sync step (G-3)
      ]) {
        expect(existsSync(join(engineRoot, artefact)), artefact).toBe(true)
      }

      const packageJson = JSON.parse(readFileSync(join(engineRoot, 'package.json'), 'utf8'))
      expect(packageJson.files).toContain('dist')
      const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], {
        cwd: engineRoot,
        encoding: 'utf8',
      }))[0]
      expect(packed.files.some((file: { path: string }) => file.path === 'dist/cli.js')).toBe(true)
    },
  )

  it(
    'builds themis and heracles without emitting test artifacts into dist/',
    { timeout: 120_000 },
    () => {
      for (const pkg of ['themis', 'heracles']) {
        const pkgRoot = join(repoRoot, pkg)
        execFileSync('npm', ['run', 'build'], {
          cwd: pkgRoot,
          stdio: 'pipe',
          encoding: 'utf8',
        })
        expect(existsSync(join(pkgRoot, 'dist/index.js')), `${pkg}/dist/index.js`).toBe(true)
        expect(existsSync(join(pkgRoot, 'dist/index.d.ts')), `${pkg}/dist/index.d.ts`).toBe(true)
        expect(existsSync(join(pkgRoot, 'dist/index.test.js')), `${pkg}/dist/index.test.js`).toBe(false)
        expect(existsSync(join(pkgRoot, 'dist/index.test.d.ts')), `${pkg}/dist/index.test.d.ts`).toBe(false)
        expect(existsSync(join(pkgRoot, 'dist/heracles/index.test.js')), `${pkg}/dist/heracles/index.test.js`).toBe(false)
      }
    },
  )

  it('enforces single-lockfile, consolidated gitignore, and backup-free repository hygiene', () => {
    for (const pkg of ['engine', 'themis', 'heracles']) {
      expect(existsSync(join(repoRoot, pkg, 'package-lock.json')), `${pkg}/package-lock.json`).toBe(true)
      expect(existsSync(join(repoRoot, pkg, 'bun.lock')), `${pkg}/bun.lock`).toBe(false)
      expect(existsSync(join(repoRoot, pkg, 'bun.lockb')), `${pkg}/bun.lockb`).toBe(false)
    }

    for (const titan of ['atlas', 'coeus', 'iapetus', 'kronos', 'talos']) {
      expect(existsSync(join(repoRoot, titan, '.gitignore')), `${titan}/.gitignore`).toBe(false)
    }

    const rootGitignore = readFileSync(join(repoRoot, '.gitignore'), 'utf8')
    for (const pattern of ['**/.sisyphus/', '.mypy_cache/', '.ruff_cache/', '.benchmarks/', '*.bak']) {
      expect(rootGitignore).toContain(pattern)
    }

    const tracked = execFileSync('git', ['ls-files', '.opencode'], {
      cwd: repoRoot,
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .filter(Boolean)
    expect(tracked.some((f) => f.includes('.bak') || f.endsWith('.migrations.json'))).toBe(false)
  })
})
